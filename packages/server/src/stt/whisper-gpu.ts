/** Same uv + stdin-EOF ownership as the voice/image sidecars. */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createOpenAiStt, type SttProvider } from './index';

export const STT_GPU_DIR = fileURLToPath(new URL('../../stt-gpu', import.meta.url));
export const DEFAULT_STT_MODEL = 'distil-large-v3';
const SERVICE = 'agentic-dungeons-whisper';

export interface WhisperGpuOptions {
    port?: number;
    model?: string;
    command?: (port: number, model: string) => { cmd: string; args: string[]; cwd: string };
    startupTimeoutMs?: number;
    log?: (line: string) => void;
}

export interface WhisperGpuStt extends SttProvider {
    ready(): Promise<void>;
    close(): void;
}

export function whisperCommand(port: number, model: string) {
    return { cmd: 'uv', args: ['run', '--project', STT_GPU_DIR, 'server.py', '--port', String(port), '--model', model, '--exit-with-stdin'], cwd: STT_GPU_DIR };
}

export function createWhisperGpuStt(opts: WhisperGpuOptions = {}): WhisperGpuStt {
    const port = opts.port ?? 3504;
    const model = opts.model ?? DEFAULT_STT_MODEL;
    const baseUrl = `http://127.0.0.1:${port}`;
    const client = createOpenAiStt({ baseUrl: `${baseUrl}/v1`, model });
    const log = opts.log ?? console.log;
    let child: ChildProcess | null = null;
    let starting: Promise<void> | null = null;
    let closed = false;

    async function probe(): Promise<'ready' | 'other' | null> {
        try {
            const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
            const health = await res.json().catch(() => null) as { service?: string; model?: string } | null;
            return res.ok && health?.service === SERVICE && health.model === model ? 'ready' : 'other';
        } catch (error) {
            return (error as Error).name === 'TimeoutError' ? 'other' : null;
        }
    }

    function stopChild() {
        child?.stdin?.end();
        child?.kill();
        child = null;
    }

    async function launch(): Promise<void> {
        if (closed) throw new Error('Whisper server is closed.');
        const existing = await probe();
        if (closed) throw new Error('Whisper server is closed.');
        if (existing === 'other') throw new Error(`Port ${port} is occupied by another service or Whisper model. Set STT_GPU_PORT to a free port.`);
        if (existing) { log(`[whisper-gpu] using the server already running on port ${port}`); return; }
        const { cmd, args, cwd } = (opts.command ?? whisperCommand)(port, model);
        log(`[whisper-gpu] starting ${model}; first run installs dependencies and downloads the model`);
        const proc = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
            env: { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1', PYTHONUNBUFFERED: '1' } });
        child = proc;
        const tail: string[] = [];
        const forward = (chunk: Buffer) => {
            for (const line of chunk.toString().split(/\r?\n|\r/).filter(Boolean)) {
                tail.push(line);
                if (tail.length > 12) tail.shift();
                log(`[whisper-gpu] ${line}`);
            }
        };
        proc.stdout?.on('data', forward);
        proc.stderr?.on('data', forward);
        const exited = new Promise<never>((_, reject) => {
            proc.once('error', err => reject((err as NodeJS.ErrnoException).code === 'ENOENT'
                ? new Error(`"${cmd}" isn't installed. Install uv (https://docs.astral.sh/uv/), or set STT_PROVIDER=none for browser dictation.`) : err));
            proc.once('exit', code => {
                if (child === proc) child = null;
                reject(new Error(`Whisper exited (code ${code}): ${tail.join('\n')}`));
            });
        });
        void exited.catch(() => {});
        try {
            const deadline = Date.now() + (opts.startupTimeoutMs ?? 20 * 60_000);
            while (Date.now() < deadline) {
                await Promise.race([exited, new Promise(r => setTimeout(r, 250))]);
                if (closed) throw new Error('Whisper server is closed.');
                const health = await probe();
                if (closed) throw new Error('Whisper server is closed.');
                if (health === 'ready') return;
                if (health === 'other') throw new Error('Whisper port is occupied. Check STT_GPU_PORT and STT_MODEL.');
            }
            throw new Error('Whisper startup timed out. Check the server log, CUDA libraries, and STT_MODEL.');
        } catch (error) { stopChild(); throw error; }
    }

    function ready(): Promise<void> {
        if (closed) return Promise.reject(new Error('Whisper server is closed.'));
        starting ??= launch().catch(error => { starting = null; throw error; });
        return starting;
    }

    return {
        name: 'whisper-gpu', ready,
        async transcribe(request) {
            request.signal?.throwIfAborted();
            await ready();
            request.signal?.throwIfAborted();
            try { return await client.transcribe(request); }
            catch (error) {
                if (!(error instanceof TypeError) || closed || request.signal?.aborted) throw error;
                log('[whisper-gpu] lost the speech server; restarting it');
                starting = null;
                await ready();
                return client.transcribe(request);
            }
        },
        close() { closed = true; stopChild(); },
    };
}
