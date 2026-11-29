/**
 * Qwen3-TTS on an NVIDIA GPU: the small Python server in packages/server/qwen-tts-gpu,
 * started by this process with `uv run` (which installs PyTorch + CUDA + qwen-tts into
 * that folder's .venv on the first run). It speaks the OpenAI audio API plus
 * natural-language `instructions` for emotional acting and VoiceDesign personas.
 *
 * A Qwen3-TTS server already answering on the port is reused (one started by hand,
 * or by another AgenticDungeons). The child gets a pipe on stdin and exits when it
 * closes, so it never outlives this process, even after a crash.
 * If the server can't start (no uv, no install), narration uses `fallback`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { TtsProvider, TtsVoice } from './index';
import { createOpenAiTts } from './openai';

/** The Python project: server.py, pyproject.toml, uv.lock. */
export const QWEN_TTS_GPU_DIR = fileURLToPath(new URL('../../qwen-tts-gpu', import.meta.url));
export const DEFAULT_QWEN_TTS_MODEL = 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice';
const SERVICE = 'agentic-dungeons-qwen3-tts';
/** Harmless startup chatter from torch/sox/flash-attn on Windows. */
const NOISE = /Redirects are currently not supported|flash-attn is not installed|^\*{4,}$|'sox' is not recognized|operable program or batch file|SoX could not be found|If you do not have SoX|http:\/\/sox\.sourceforge\.net|double-check your|path variables\.|Xet Storage is enabled/;

export interface QwenTtsGpuOptions {
    /** Local port for the Python server (default 3502). */
    port?: number;
    /** Narrator voice (default Ryan for CustomVoice, narrator_british for VoiceDesign). */
    voice?: string;
    /** Hugging Face model repo id (default Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice). */
    model?: string;
    /** Used when the GPU server can't start. */
    fallback?: TtsProvider | null;
    /** The command that starts the server; tests swap in a fake. */
    command?: (port: number, model: string) => { cmd: string; args: string[]; cwd: string };
    /** Give up on a launch that isn't answering after this long (default 20 min: first run downloads PyTorch + model). */
    startupTimeoutMs?: number;
    log?: (line: string) => void;
}

export interface QwenTtsGpu extends TtsProvider {
    /** Resolves to where narration goes once startup settles. */
    ready(): Promise<'gpu' | 'fallback'>;
    /** Stop the server if this process started it. */
    close(): void;
}

function defaultVoiceFor(model: string): string {
    return /voicedesign/i.test(model) ? 'narrator_british' : 'Ryan';
}

function defaultCommand(port: number, model: string) {
    return {
        cmd: 'uv',
        args: ['run', '--project', QWEN_TTS_GPU_DIR, 'server.py', '--port', String(port), '--model', model, '--exit-with-stdin'],
        cwd: QWEN_TTS_GPU_DIR,
    };
}

/** Our server's health, 'other' if something else holds the port, null if nothing answers. */
async function probe(baseUrl: string): Promise<{ device?: string; gpu?: string; mode?: string } | 'other' | null> {
    try {
        const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
        const body = await res.json().catch(() => null) as { service?: string; device?: string; gpu?: string; mode?: string } | null;
        return res.ok && body?.service === SERVICE ? body : 'other';
    } catch (err) {
        return (err as Error).name === 'TimeoutError' ? 'other' : null;
    }
}

export function createQwenTtsGpu(opts: QwenTtsGpuOptions = {}): QwenTtsGpu {
    const port = opts.port ?? 3502;
    const model = opts.model ?? DEFAULT_QWEN_TTS_MODEL;
    const baseUrl = `http://127.0.0.1:${port}`;
    const log = opts.log ?? (line => console.log(line));
    const defaultVoice = opts.voice ?? defaultVoiceFor(model);
    const client = createOpenAiTts({ baseUrl: `${baseUrl}/v1`, model, voice: defaultVoice, format: 'wav', streaming: true });
    let child: ChildProcess | null = null;
    let starting: Promise<'gpu' | 'fallback'> | null = null;
    let closed = false;

    async function launch(): Promise<void> {
        const existing = await probe(baseUrl);
        if (existing === 'other') {
            throw new Error(`port ${port} is taken by another program. Set TTS_GPU_PORT to a free port.`);
        }
        if (existing) {
            log(`[qwen3-tts] using the server already running on port ${port} (${existing.gpu ?? existing.device})`);
            return;
        }

        const { cmd, args, cwd } = (opts.command ?? defaultCommand)(port, model);
        log(`[qwen3-tts] starting the Qwen3-TTS GPU voice server (first run installs PyTorch + qwen-tts and downloads the model)`);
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
                log(line.startsWith('[qwen3-tts]') ? line : `[qwen3-tts] ${line}`);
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
                    log(`[qwen3-tts] voice is off: ${why}`);
                    throw err;
                }
                log(`[qwen3-tts] using the fallback voice instead: ${why}`);
                return 'fallback' as const;
            },
        );
        return starting;
    }

    /** The server went away (killed, crashed): start it again on the next call. */
    function isConnectionError(err: unknown): boolean {
        return err instanceof TypeError;
    }

    return {
        name: 'qwen3-tts',
        defaultVoice,
        supportsInstructions: true,

        ready: ensure,

        async listVoices(): Promise<TtsVoice[]> {
            const mode = await ensure().catch(() => null);
            if (mode === 'gpu') return client.listVoices();
            if (mode === 'fallback') return opts.fallback!.listVoices();
            return [];
        },

        async synthesize(text, voice, options) {
            if (await ensure() === 'fallback') return opts.fallback!.synthesize(text, voice, options);
            try {
                return await client.synthesize(text, voice, options);
            } catch (err) {
                if (!isConnectionError(err) || closed) throw err;
                log('[qwen3-tts] lost the voice server; restarting it');
                starting = null;
                if (await ensure() === 'fallback') return opts.fallback!.synthesize(text, voice, options);
                return client.synthesize(text, voice, options);
            }
        },

        async synthesizeStream(text, voice, options) {
            if (await ensure() === 'fallback') return opts.fallback?.synthesizeStream?.(text, voice, options) ?? null;
            try {
                return await client.synthesizeStream!(text, voice, options);
            } catch (err) {
                if (!isConnectionError(err) || closed) throw err;
                log('[qwen3-tts] lost the voice server; restarting it');
                starting = null;
                if (await ensure() === 'fallback') return opts.fallback?.synthesizeStream?.(text, voice, options) ?? null;
                return client.synthesizeStream!(text, voice, options);
            }
        },

        close() {
            closed = true;
            if (!child) return;
            child.stdin?.end();
            child.kill();
            child = null;
        },
    };
}
