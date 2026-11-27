import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { TtsProvider } from '../src/tts';
import { createKokoroGpuTts, type KokoroGpuOptions } from '../src/tts/kokoro-gpu';

const FAKE = fileURLToPath(new URL('./fake-kokoro-gpu.mjs', import.meta.url));
const fakeCommand = (port: number) => ({ cmd: process.execPath, args: [FAKE, String(port), '--exit-with-stdin'], cwd: process.cwd() });
const missingCommand = () => ({ cmd: 'no-such-command-for-agentic-dungeons', args: [], cwd: process.cwd() });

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

async function isUp(port: number): Promise<boolean> {
    try {
        return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
        return false;
    }
}

async function waitFor(check: () => Promise<boolean>, ms = 5000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error('timed out');
        await new Promise(r => setTimeout(r, 50));
    }
}

/** A fake GPU server not started by the provider (by hand, or another AgenticDungeons). */
async function startExternal(port: number) {
    const proc = spawn(process.execPath, [FAKE, String(port)], { stdio: 'ignore' });
    cleanup.push(() => proc.kill());
    await waitFor(() => isUp(port));
    return proc;
}

function cpuFallback(): TtsProvider & { calls: string[] } {
    const calls: string[] = [];
    return {
        name: 'kokoro',
        defaultVoice: 'af_heart',
        calls,
        async listVoices() { return [{ id: 'af_heart', name: 'Heart' }]; },
        async synthesize(text) { calls.push(text); return { data: Buffer.from('cpu'), extension: 'wav' }; },
    };
}

function make(opts: KokoroGpuOptions) {
    const logs: string[] = [];
    const tts = createKokoroGpuTts({ log: line => logs.push(line), ...opts });
    cleanup.push(() => tts.close());
    return { tts, logs };
}

describe('Kokoro GPU voice', () => {
    it('starts the server, speaks as WAV, lists voices, and stops it on close', async () => {
        const port = await freePort();
        const { tts, logs } = make({ port, command: fakeCommand });
        expect(await tts.ready()).toBe('gpu');
        expect(logs).toContain('[kokoro-gpu] ready on Fake GPU');

        const audio = await tts.synthesize('The door creaks open.', 'bm_fable');
        expect(audio.extension).toBe('wav');
        expect(audio.data.subarray(0, 4).toString()).toBe('RIFF');
        expect(await tts.listVoices()).toContainEqual({ id: 'bm_fable', name: 'Fable', gender: 'Male', accent: 'British' });
        await expect(tts.synthesize('Hi.', 'zz_nobody')).rejects.toThrow(/Unknown voice/);

        tts.close();
        await waitFor(async () => !(await isUp(port)));
    });

    it('reuses a server already running on the port and leaves it running', async () => {
        const port = await freePort();
        await startExternal(port);
        const { tts, logs } = make({ port, command: missingCommand });
        expect(await tts.ready()).toBe('gpu');
        expect(logs.join('\n')).toMatch(/already running/);
        tts.close();
        expect(await isUp(port)).toBe(true);
    });

    it('starts the server again when it goes away', async () => {
        const port = await freePort();
        const external = await startExternal(port);
        const { tts, logs } = make({ port, command: fakeCommand });
        await tts.synthesize('One.', 'af_heart');

        external.kill();
        await waitFor(async () => !(await isUp(port)));
        const audio = await tts.synthesize('Two.', 'af_heart');
        expect(audio.extension).toBe('wav');
        expect(logs.join('\n')).toMatch(/restarting/);
    });

    it('falls back to the CPU voice when the server cannot start', async () => {
        const fallback = cpuFallback();
        const { tts, logs } = make({ port: await freePort(), command: missingCommand, fallback });
        expect(await tts.ready()).toBe('fallback');
        expect(logs.join('\n')).toMatch(/CPU voice instead: .*isn't installed.*uv/);
        await tts.synthesize('Hello.', 'af_heart');
        expect(fallback.calls).toEqual(['Hello.']);
        expect(await tts.listVoices()).toEqual([{ id: 'af_heart', name: 'Heart' }]);
    });

    it('without a fallback, says why the voice is off', async () => {
        const { tts } = make({ port: await freePort(), command: missingCommand });
        await expect(tts.synthesize('Hello.', 'af_heart')).rejects.toThrow(/isn't installed/);
        expect(await tts.listVoices()).toEqual([]);
    });

    it('reports a server that exits during startup', async () => {
        const fallback = cpuFallback();
        const { tts, logs } = make({
            port: await freePort(),
            command: () => ({ cmd: process.execPath, args: ['-e', 'console.error("CUDA error: no kernel image"); process.exit(3)'], cwd: process.cwd() }),
            fallback,
        });
        expect(await tts.ready()).toBe('fallback');
        expect(logs.join('\n')).toMatch(/exited \(code 3\)[\s\S]*no kernel image/);
    });

    it('points at TTS_GPU_PORT when another program holds the port', async () => {
        const other = createServer((_req, res) => res.writeHead(404).end('nope'));
        const port = await new Promise<number>(r => other.listen(0, '127.0.0.1', () => r((other.address() as { port: number }).port)));
        cleanup.push(() => other.close());
        const { tts, logs } = make({ port, command: fakeCommand, fallback: cpuFallback() });
        expect(await tts.ready()).toBe('fallback');
        expect(logs.join('\n')).toMatch(/TTS_GPU_PORT/);
    });
});
