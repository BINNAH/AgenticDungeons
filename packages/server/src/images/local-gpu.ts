/**
 * Local GPU image generation (and multi-reference editing) via the small Python
 * server in packages/server/image-gpu, started with `uv run` (which installs
 * PyTorch + CUDA + diffusers + sdnq into that folder's .venv on the first run
 * and downloads the quantized model from Hugging Face).
 *
 * A matching image-gpu server already answering on the port is reused (one
 * started by hand, or by another AgenticDungeons). The child gets a pipe on
 * stdin and exits when it closes, so it never outlives this process.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ImageProgress, ImageProvider, ImageRequest } from './comfyui';

/** The Python project: server.py, pyproject.toml, uv.lock. */
export const IMAGE_GPU_DIR = fileURLToPath(new URL('../../image-gpu', import.meta.url));
export const DEFAULT_IMAGE_GPU_MODEL = 'z-image-turbo';
export const DEFAULT_IMAGE_GPU_PORT = 3503;
const SERVICE = 'agentic-dungeons-image-gpu';
/** Harmless startup chatter from torch / SDNQ / HF Hub on Windows. */
const NOISE = /Redirects are currently not supported|Xet Storage is enabled|SDNQ: (?:Torch Compile|OpenVINO MM|Triton (?:Scaled )?MM)/;

export type ImageOffloadMode = 'auto' | 'none' | 'model';

export interface LocalGpuImageOptions {
    /** Local port for the Python server (default 3503). */
    port?: number;
    /** Model preset (z-image-turbo, flux2-klein-4b, flux2-klein-9b) or HF repo id. */
    model?: string;
    /** Quantization mode for unquantized HF repos (auto, 4bit, uint4, int8, fp8, none). */
    quant?: string;
    /** VRAM offload strategy (auto, none, model). */
    offload?: ImageOffloadMode;
    /** Offload VRAM after each batch via POST /free. */
    freeAfter?: boolean;
    /** Override the command that starts the server; tests swap in a fake. */
    command?: (opts: { port: number; model: string; quant: string; offload: ImageOffloadMode }) => { cmd: string; args: string[]; cwd: string };
    /** Give up on a launch that isn't answering after this long (default 20 min: first run installs PyTorch + model). */
    startupTimeoutMs?: number;
    /** Per-image HTTP timeout (default 5 min). */
    timeoutMs?: number;
    log?: (line: string) => void;
}

export interface LocalGpuImageProvider extends ImageProvider {
    /** Resolves once the local GPU image server is loaded and answering. */
    ready(onProgress?: (progress: ImageProgress) => void): Promise<'gpu'>;
    /** Stop the server if this process started it. */
    close(): void;
}

interface HealthResponse {
    service?: string;
    device?: string;
    gpu?: string;
    model?: string;
    supports_edit?: boolean;
    offload?: string;
}

function defaultCommand(opts: { port: number; model: string; quant: string; offload: ImageOffloadMode }) {
    return {
        cmd: 'uv',
        args: [
            'run',
            '--project', IMAGE_GPU_DIR,
            'server.py',
            '--port', String(opts.port),
            '--model', opts.model,
            '--quant', opts.quant,
            '--offload', opts.offload,
            '--exit-with-stdin',
        ],
        cwd: IMAGE_GPU_DIR,
    };
}

/** Our server's health, 'other' if something else holds the port, null if nothing answers. */
async function probe(baseUrl: string): Promise<HealthResponse | 'other' | null> {
    try {
        const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
        const body = await res.json().catch(() => null) as HealthResponse | null;
        return res.ok && body?.service === SERVICE ? body : 'other';
    } catch (err) {
        return (err as Error).name === 'TimeoutError' ? 'other' : null;
    }
}

export function createLocalGpuImages(opts: LocalGpuImageOptions = {}): LocalGpuImageProvider {
    const port = opts.port ?? DEFAULT_IMAGE_GPU_PORT;
    const model = opts.model?.trim() || DEFAULT_IMAGE_GPU_MODEL;
    const quant = opts.quant?.trim() || 'auto';
    const offload: ImageOffloadMode = opts.offload ?? 'auto';
    const freeAfter = opts.freeAfter ?? false;
    const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
    const baseUrl = `http://127.0.0.1:${port}`;
    const log = opts.log ?? (line => console.log(line));

    let child: ChildProcess | null = null;
    let starting: Promise<'gpu'> | null = null;
    let readyDone = false;
    let closed = false;
    let editCapable = /klein|flux\.?2/i.test(model);
    let startupStatus = `Starting ${model}…`;
    const startupListeners = new Set<(progress: ImageProgress) => void>();

    function updateStartupStatus(status: string): void {
        if (status === startupStatus) return;
        startupStatus = status;
        for (const listener of startupListeners) listener({ status });
    }

    function parseStartupStatus(line: string): string | null {
        const dlProgress = /(\d+\.\d+\s*\/\s*\d+\.\d+\s*GB\s*\(\d+%\))/i.exec(line);
        if (dlProgress) return `Downloading ${model} (${dlProgress[1]})…`;
        if (/\[image-gpu\]\s+downloading\b/i.test(line)) return `Downloading ${model}…`;
        if (/\[image-gpu\]\s+download complete\b/i.test(line)) return `Loading ${model} weights…`;
        if (/\[image-gpu\]\s+loading\b/i.test(line)) return `Loading ${model}…`;
        const loadWeights = /Loading weights:\s*(\d+)%/i.exec(line);
        if (loadWeights) return `Loading ${model} weights (${loadWeights[1]}%)…`;
        const loadPipe = /Loading pipeline components.*?:\s*(\d+)%/i.exec(line);
        if (loadPipe) return `Loading ${model} (${loadPipe[1]}%)…`;
        return null;
    }

    async function launch(): Promise<'gpu'> {
        if (closed) throw new Error('local image server was closed while starting.');
        updateStartupStatus(`Starting ${model}…`);
        const existing = await probe(baseUrl);
        if (existing === 'other') {
            throw new Error(`port ${port} is taken by another program. Set IMAGE_GPU_PORT to a free port.`);
        }
        if (existing) {
            if (typeof existing.supports_edit === 'boolean') editCapable = existing.supports_edit;
            log(`[image-gpu] using the server already running on port ${port} (${existing.gpu ?? existing.device ?? 'ready'}, ${existing.model ?? model})`);
            return 'gpu';
        }
        if (closed) throw new Error('local image server was closed while starting.');

        const { cmd, args, cwd } = (opts.command ?? defaultCommand)({ port, model, quant, offload });
        log(`[image-gpu] starting local GPU image server (${model}; first run installs PyTorch + diffusers and downloads the quantized model)`);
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
                const parsed = parseStartupStatus(line);
                if (parsed && !readyDone) updateStartupStatus(parsed);
                log(line.startsWith('[image-gpu]') ? line : `[image-gpu] ${line}`);
            }
        };
        proc.stdout?.on('data', forward);
        proc.stderr?.on('data', forward);

        const exited = new Promise<never>((_, reject) => {
            proc.once('error', err => reject((err as NodeJS.ErrnoException).code === 'ENOENT'
                ? new Error(`"${cmd}" isn't installed. Install uv (https://docs.astral.sh/uv/), or set IMAGE_PROVIDER=comfyui or none.`)
                : err));
            proc.once('exit', code => reject(new Error(`the image server exited (code ${code}) before it was ready:\n  ${tail.join('\n  ')}`)));
        });
        exited.catch(() => {});
        proc.once('exit', () => { if (child === proc) child = null; });

        const startupTimeoutMs = opts.startupTimeoutMs ?? 20 * 60_000;
        const deadline = Date.now() + startupTimeoutMs;
        while (Date.now() < deadline) {
            await Promise.race([exited, new Promise(r => setTimeout(r, 500))]);
            if (closed) {
                proc.stdin?.end();
                proc.kill();
                throw new Error('local image server was closed while starting.');
            }
            const health = await probe(baseUrl);
            if (health && health !== 'other') {
                if (typeof health.supports_edit === 'boolean') editCapable = health.supports_edit;
                return 'gpu';
            }
        }
        proc.stdin?.end();
        proc.kill();
        throw new Error(`the image server didn't answer on port ${port} within ${Math.round(startupTimeoutMs / 1000)}s.`);
    }

    function ensure(): Promise<'gpu'> {
        if (!starting) {
            readyDone = false;
            starting = launch().then(
                res => {
                    readyDone = true;
                    return res;
                },
                err => {
                    starting = null;
                    readyDone = false;
                    throw err;
                },
            );
        }
        return starting;
    }

    async function readStreamedImage(res: Response, onProgress: (p: ImageProgress) => void): Promise<Buffer> {
        const reader = res.body?.getReader();
        if (!reader) throw new Error('Local GPU image stream had no body.');
        const decoder = new TextDecoder();
        let buffer = '';
        let imageBase64: string | null = null;

        const handleLine = (raw: string) => {
            const line = raw.trim();
            if (!line) return;
            const event = JSON.parse(line) as { type?: string; status?: string; step?: number; total?: number; image?: string; error?: string };
            if (event.type === 'error') {
                throw new Error(`Local GPU image generation failed: ${event.error ?? 'unknown error'}`);
            }
            if (event.type === 'done' && typeof event.image === 'string') {
                imageBase64 = event.image;
                return;
            }
            if ((event.type === 'step' || event.type === 'status') && event.status) {
                onProgress({ status: event.status, step: event.step, totalSteps: event.total });
            }
        };

        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let nl: number;
                while ((nl = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, nl);
                    buffer = buffer.slice(nl + 1);
                    handleLine(line);
                }
            }
            buffer += decoder.decode();
            if (buffer.trim()) handleLine(buffer);
        } finally {
            reader.releaseLock();
        }
        if (!imageBase64) throw new Error('Local GPU image stream ended without an image.');
        return Buffer.from(imageBase64, 'base64');
    }

    async function requestImage(req: ImageRequest): Promise<Buffer> {
        const wantStream = Boolean(req.onProgress);
        const res = await fetch(`${baseUrl}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt: req.prompt,
                negative: req.negative,
                width: req.width,
                height: req.height,
                seed: req.seed,
                images: req.images?.map(buf => buf.toString('base64')),
                strength: req.strength,
                stream: wantStream,
            }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
            const errBody = await res.json().catch(() => null) as { error?: string } | null;
            throw new Error(`Local GPU image generation failed: ${errBody?.error ?? `HTTP ${res.status}`}`);
        }
        const contentType = res.headers.get('content-type') ?? '';
        if (wantStream && contentType.includes('ndjson')) {
            return readStreamedImage(res, req.onProgress!);
        }
        return Buffer.from(await res.arrayBuffer());
    }

    async function waitUntilReady(onProgress?: (p: ImageProgress) => void): Promise<void> {
        if (readyDone) {
            await ensure();
            return;
        }
        log(`[image-gpu] waiting for ${model} server to finish starting...`);
        if (!onProgress) {
            await ensure();
            return;
        }
        onProgress({ status: startupStatus });
        startupListeners.add(onProgress);
        try {
            await ensure();
        } finally {
            startupListeners.delete(onProgress);
        }
    }

    function isConnectionError(err: unknown): boolean {
        return err instanceof TypeError;
    }

    return {
        name: `local-gpu:${model}`,
        get supportsEdit() {
            return editCapable;
        },

        async ready(onProgress) {
            await waitUntilReady(onProgress);
            return 'gpu';
        },

        async generate(req) {
            await waitUntilReady(req.onProgress);
            try {
                return await requestImage(req);
            } catch (err) {
                if (!isConnectionError(err) || closed) throw err;
                log('[image-gpu] lost the image server; restarting it');
                starting = null;
                readyDone = false;
                await waitUntilReady(req.onProgress);
                return requestImage(req);
            }
        },

        async release() {
            if (!freeAfter) return;
            await fetch(`${baseUrl}/free`, { method: 'POST', signal: AbortSignal.timeout(10_000) }).catch(() => {});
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
