/**
 * Kokoro on an NVIDIA GPU: the small Python server in packages/server/kokoro-gpu,
 * started by this process with `uv run` (which installs PyTorch + CUDA into
 * that folder's .venv on the first run, a few GB). It speaks the OpenAI audio
 * API, so requests go through the openai-compatible client. About 100x faster
 * than real time on a recent GPU, against roughly 1.5x for kokoro-js on a CPU.
 *
 * A Kokoro GPU server already answering on the port is reused (one started by
 * hand, or by another AgenticDungeons). The child gets a pipe on stdin and exits
 * when it closes, so it never outlives this process, even after a crash.
 * If the server can't start (no uv, no install), narration uses `fallback`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { TtsProvider, TtsVoice } from './index';
import { createOpenAiTts } from './openai';

/** The Python project: server.py, pyproject.toml, uv.lock. */
export const KOKORO_GPU_DIR = fileURLToPath(new URL('../../kokoro-gpu', import.meta.url));
const SERVICE = 'agentic-dungeons-kokoro';
/** Harmless startup chatter from torch on Windows. */
const NOISE = /Redirects are currently not supported/;

export interface KokoroGpuOptions {
    /** Local port for the Python server (default 3501). */
    port?: number;
    /** Narrator voice (default af_heart). */
    voice?: string;
    /** Used when the GPU server can't start. */
    fallback?: TtsProvider | null;
    /** The command that starts the server; tests swap in a fake. */
    command?: (port: number) => { cmd: string; args: string[]; cwd: string };
    /** Give up on a launch that isn't answering after this long (default 20 min: the first run downloads PyTorch). */
    startupTimeoutMs?: number;
    log?: (line: string) => void;
}

export interface KokoroGpuTts extends TtsProvider {
    /** Resolves to where narration goes once startup settles. */
    ready(): Promise<'gpu' | 'fallback'>;
    /** Stop the server if this process started it. */
    close(): void;
}

function defaultCommand(port: number) {
    return {
        cmd: 'uv',
        args: ['run', '--project', KOKORO_GPU_DIR, 'server.py', '--port', String(port), '--exit-with-stdin'],
        cwd: KOKORO_GPU_DIR,
    };
}

/** Our server's health, 'other' if something else holds the port, null if nothing answers. */
async function probe(baseUrl: string): Promise<{ device?: string; gpu?: string } | 'other' | null> {
    try {
        const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
        const body = await res.json().catch(() => null) as { service?: string; device?: string; gpu?: string } | null;
        return res.ok && body?.service === SERVICE ? body : 'other';
    } catch (err) {
        return (err as Error).name === 'TimeoutError' ? 'other' : null;
    }
}

export function createKokoroGpuTts(opts: KokoroGpuOptions = {}): KokoroGpuTts {
    const port = opts.port ?? 3501;
    const baseUrl = `http://127.0.0.1:${port}`;
    const log = opts.log ?? (line => console.log(line));
    const defaultVoice = opts.voice ?? 'af_heart';
    const client = createOpenAiTts({ baseUrl: `${baseUrl}/v1`, model: 'kokoro', voice: defaultVoice, format: 'wav' });
    let child: ChildProcess | null = null;
    let starting: Promise<'gpu' | 'fallback'> | null = null;
    let closed = false;

    async function launch(): Promise<void> {
        const existing = await probe(baseUrl);
        if (existing === 'other') {
            throw new Error(`port ${port} is taken by another program. Set TTS_GPU_PORT to a free port.`);
        }
        if (existing) {
            log(`[kokoro-gpu] using the server already running on port ${port} (${existing.gpu ?? existing.device})`);
            return;
        }

        const { cmd, args, cwd } = (opts.command ?? defaultCommand)(port);
        log(`[kokoro-gpu] starting the GPU voice server (the first run installs PyTorch with CUDA, a few GB)`);
        const proc = spawn(cmd, args, {
            cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1', PYTHONUNBUFFERED: '1' },
            windowsHide: true,
        });
        child = proc;
        const tail: string[] = [];
        const forward = (chunk: Buffer) => {
            for (const line of chunk.toString().split(/\r?\n|\r/)) {
                if (!line.trim() || NOISE.test(line)) continue;
                tail.push(line);
                if (tail.length > 12) tail.shift();
                log(line.startsWith('[kokoro-gpu]') ? line : `[kokoro-gpu] ${line}`);
            }
        };
        proc.stdout?.on('data', forward);
        proc.stderr?.on('data', forward);

        const exited = new Promise<never>((_, reject) => {
            proc.once('error', err => reject((err as NodeJS.ErrnoException).code === 'ENOENT'
                ? new Error(`"${cmd}" isn't installed. Install uv (https://docs.astral.sh/uv/), or set TTS_PROVIDER=kokoro for the CPU voice.`)
                : err));
            proc.once('exit', code => reject(new Error(`the server exited (code ${code}) before it was ready:\n  ${tail.join('\n  ')}`)));
        });
        exited.catch(() => {});
        proc.once('exit', () => { if (child === proc) child = null; });

        const timeoutMs = opts.startupTimeoutMs ?? 20 * 60_000;
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            await Promise.race([exited, new Promise(r => setTimeout(r, 500))]);
            if (closed) throw new Error('closed while starting');
            const health = await probe(baseUrl);
            if (health && health !== 'other') return;
        }
        proc.stdin?.end();
        proc.kill();
        throw new Error(`the server didn't answer on port ${port} within ${Math.round(timeoutMs / 1000)}s.`);
    }

    function ensure(): Promise<'gpu' | 'fallback'> {
        starting ??= launch().then(
            () => 'gpu' as const,
            err => {
                const why = (err as Error).message;
                if (!opts.fallback) {
                    log(`[kokoro-gpu] voice is off: ${why}`);
                    throw err;
                }
                log(`[kokoro-gpu] using the CPU voice instead: ${why}`);
                return 'fallback' as const;
            },
        );
        return starting;
    }

    /** The server went away (killed, crashed): start it again on the next call. */
    function isConnectionError(err: unknown): boolean {
        return err instanceof TypeError; // fetch() failed to connect; HTTP errors are plain Errors
    }

    return {
        name: 'kokoro-gpu',
        defaultVoice,

        ready: ensure,

        async listVoices(): Promise<TtsVoice[]> {
            const mode = await ensure().catch(() => null);
            if (mode === 'gpu') return client.listVoices();
            if (mode === 'fallback') return opts.fallback!.listVoices();
            return [];
        },

        async synthesize(text, voice) {
            if (await ensure() === 'fallback') return opts.fallback!.synthesize(text, voice);
            try {
                return await client.synthesize(text, voice);
            } catch (err) {
                if (!isConnectionError(err) || closed) throw err;
                log('[kokoro-gpu] lost the voice server; restarting it');
                starting = null;
                if (await ensure() === 'fallback') return opts.fallback!.synthesize(text, voice);
                return client.synthesize(text, voice);
            }
        },

        close() {
            closed = true;
            if (!child) return;
            child.stdin?.end(); // the server exits on EOF (and takes uv's wrapper with it)
            child.kill();
            child = null;
        },
    };
}
