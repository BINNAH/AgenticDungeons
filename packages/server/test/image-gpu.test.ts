import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalGpuImages, type LocalGpuImageOptions } from '../src/images/local-gpu';
import { loadSettings } from '../src/settings';

const FAKE = fileURLToPath(new URL('./fake-image-gpu.mjs', import.meta.url));
const fakeCommand: NonNullable<LocalGpuImageOptions['command']> = ({ port, model }) => ({
    cmd: process.execPath,
    args: [FAKE, String(port), '--model', model, '--exit-with-stdin'],
    cwd: process.cwd(),
});
const missingCommand: NonNullable<LocalGpuImageOptions['command']> = () => ({
    cmd: 'no-such-image-gpu-cmd-for-agentic-dungeons',
    args: [],
    cwd: process.cwd(),
});

const cleanup: (() => void)[] = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = createNetServer().listen(0, '127.0.0.1', () => {
            const { port } = srv.address() as { port: number };
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function getHealth(port: number): Promise<Record<string, unknown> | null> {
    try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
        return res.ok ? (await res.json() as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

async function waitFor(check: () => Promise<boolean>, ms = 5000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error('timed out');
        await new Promise(r => setTimeout(r, 50));
    }
}

async function startExternal(port: number, model = 'z-image-turbo') {
    const proc = spawn(process.execPath, [FAKE, String(port), '--model', model], { stdio: 'ignore', windowsHide: true });
    cleanup.push(() => { try { proc.kill(); } catch { /* gone */ } });
    await waitFor(async () => Boolean(await getHealth(port)));
    return proc;
}

function make(opts: LocalGpuImageOptions) {
    const logs: string[] = [];
    const images = createLocalGpuImages({ log: line => logs.push(line), startupTimeoutMs: 10_000, ...opts });
    cleanup.push(() => images.close());
    return { images, logs };
}

describe('IMAGE_PROVIDER settings', () => {
    it('loads local-gpu settings with defaults and overrides', () => {
        expect(loadSettings({ IMAGE_PROVIDER: 'local-gpu' }).images).toEqual({
            provider: 'local-gpu',
            port: 3503,
            model: undefined,
            quant: undefined,
            offload: 'auto',
            freeAfter: false,
        });
        expect(loadSettings({
            IMAGE_PROVIDER: 'local-gpu',
            IMAGE_MODEL: 'flux2-klein-4b',
            IMAGE_GPU_PORT: '3603',
            IMAGE_QUANT: 'int8',
            IMAGE_OFFLOAD: 'model',
            IMAGE_FREE_AFTER: 'true',
        }).images).toEqual({
            provider: 'local-gpu',
            port: 3603,
            model: 'flux2-klein-4b',
            quant: 'int8',
            offload: 'model',
            freeAfter: true,
        });
    });

    it('keeps COMFYUI_URL backwards compatible and validates errors', () => {
        expect(loadSettings({ COMFYUI_URL: 'http://127.0.0.1:8188' }).images).toMatchObject({ provider: 'comfyui', url: 'http://127.0.0.1:8188' });
        expect(loadSettings({ IMAGE_PROVIDER: 'none', COMFYUI_URL: 'http://127.0.0.1:8188' }).images).toEqual({ provider: 'none' });
        expect(() => loadSettings({ IMAGE_PROVIDER: 'comfyui' })).toThrow(/COMFYUI_URL/);
        expect(() => loadSettings({ IMAGE_PROVIDER: 'local-gpu', IMAGE_OFFLOAD: 'weird' })).toThrow(/IMAGE_OFFLOAD/);
        expect(() => loadSettings({ IMAGE_PROVIDER: 'bogus' })).toThrow(/local-gpu, comfyui, or none/);
    });
});

describe('Local GPU image server', () => {
    it('starts the server, generates & edits PNGs, frees VRAM, and stops on close', async () => {
        const port = await freePort();
        const { images, logs } = make({ port, model: 'flux2-klein-4b', freeAfter: true, command: fakeCommand });

        expect(await images.ready()).toBe('gpu');
        expect(images.supportsEdit).toBe(true);
        expect(logs).toContain('[image-gpu] ready on Fake GPU (flux2-klein-4b)');

        const png = await images.generate({
            prompt: 'A fierce paladin in rain',
            width: 512,
            height: 512,
            images: [Buffer.from('fake-portrait-bytes')],
            strength: 0.7,
        });
        expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

        await images.release?.();
        const health = await getHealth(port);
        expect(health?.freed_count).toBe(1);
        expect(health?.last_request).toEqual({
            prompt: 'A fierce paladin in rain',
            width: 512,
            height: 512,
            refCount: 1,
            strength: 0.7,
            stream: false,
        });

        images.close();
        await waitFor(async () => !(await getHealth(port)));
    });

    it('reuses an already-running server on the port and leaves it running on close', async () => {
        const port = await freePort();
        await startExternal(port, 'z-image-turbo');
        const { images, logs } = make({ port, command: missingCommand });

        expect(await images.ready()).toBe('gpu');
        expect(images.supportsEdit).toBe(false);
        expect(logs.join('\n')).toMatch(/already running/);

        images.close();
        expect(await getHealth(port)).toBeTruthy();
    });

    it('restarts the server if it goes away mid-session', async () => {
        const port = await freePort();
        const external = await startExternal(port);
        const { images, logs } = make({ port, command: fakeCommand });

        await images.generate({ prompt: 'One.', width: 256, height: 256 });
        external.kill();
        await waitFor(async () => !(await getHealth(port)));

        const second = await images.generate({ prompt: 'Two.', width: 256, height: 256 });
        expect(second.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        expect(logs.join('\n')).toMatch(/restarting/);
    });

    it('reports early startup exits and allows retrying later', async () => {
        const port = await freePort();
        let attempt = 0;
        const { images } = make({
            port,
            command: opts => {
                attempt += 1;
                if (attempt === 1) {
                    return { cmd: process.execPath, args: ['-e', 'console.error("CUDA OOM"); process.exit(3)'], cwd: process.cwd() };
                }
                return fakeCommand(opts);
            },
        });

        await expect(images.ready()).rejects.toThrow(/exited \(code 3\)[\s\S]*CUDA OOM/);
        expect(await images.ready()).toBe('gpu');
    });

    it('points at IMAGE_GPU_PORT when another program holds the port', async () => {
        const other = createServer((_req, res) => res.writeHead(404).end('nope'));
        const port = await new Promise<number>(r => other.listen(0, '127.0.0.1', () => r((other.address() as { port: number }).port)));
        cleanup.push(() => other.close());

        const { images } = make({ port, command: fakeCommand });
        await expect(images.ready()).rejects.toThrow(/IMAGE_GPU_PORT/);
    });

    it('streams live startup and diffusion step progress via onProgress', async () => {
        const port = await freePort();
        const { images } = make({ port, model: 'flux2-klein-9b', command: fakeCommand });
        const events: Array<{ status: string; step?: number; totalSteps?: number }> = [];

        const png = await images.generate({
            prompt: 'A tavern lantern',
            width: 512,
            height: 512,
            onProgress: p => events.push(p),
        });
        expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(events[0]?.status).toMatch(/Starting flux2-klein-9b/);
        expect(events).toContainEqual({ status: 'Encoding prompt…', step: undefined, totalSteps: undefined });
        expect(events).toContainEqual({ status: 'Step 1/4', step: 1, totalSteps: 4 });
        expect(events).toContainEqual({ status: 'Step 4/4', step: 4, totalSteps: 4 });
        expect(events).toContainEqual({ status: 'Decoding image…', step: 4, totalSteps: 4 });
    });

    it('explains how to fix a missing uv binary', async () => {
        const { images } = make({ port: await freePort(), command: missingCommand });
        await expect(images.ready()).rejects.toThrow(/isn't installed.*uv/);
    });
});
