import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { TtsProvider, TtsSynthesizeOptions } from '../src/tts';
import { createQwenTtsGpu, type QwenTtsGpuOptions } from '../src/tts/qwen-gpu';

const FAKE = fileURLToPath(new URL('./fake-qwen-tts-gpu.mjs', import.meta.url));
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

async function startExternal(port: number) {
    const proc = spawn(process.execPath, [FAKE, String(port)], { stdio: 'ignore' });
    cleanup.push(() => proc.kill());
    await waitFor(() => isUp(port));
    return proc;
}

function cpuFallback(): TtsProvider & { calls: Array<{ text: string; options?: TtsSynthesizeOptions }> } {
    const calls: Array<{ text: string; options?: TtsSynthesizeOptions }> = [];
    return {
        name: 'kokoro',
        defaultVoice: 'af_heart',
        calls,
        async listVoices() { return [{ id: 'af_heart', name: 'Heart' }]; },
        async synthesize(text, _voice, options) {
            calls.push({ text, options });
            return { data: Buffer.from('cpu'), extension: 'wav' };
        },
    };
}

function make(opts: QwenTtsGpuOptions) {
    const logs: string[] = [];
    const tts = createQwenTtsGpu({ log: line => logs.push(line), ...opts });
    cleanup.push(() => tts.close());
    return { tts, logs };
}

describe('Qwen3-TTS GPU voice', () => {
    it('starts the server, forwards instructions, speaks WAV, lists voices, and stops on close', async () => {
        const port = await freePort();
        const { tts, logs } = make({ port, command: fakeCommand });
        expect(await tts.ready()).toBe('gpu');
        expect(logs).toContain('[qwen3-tts] ready on Fake GPU');

        const audio = await tts.synthesize('The door creaks open.', 'Ryan', { instructions: 'hushed, ominous' });
        expect(audio.extension).toBe('wav');
        expect(audio.data.subarray(0, 4).toString()).toBe('RIFF');
        expect(audio.data.subarray(16).toString('utf8')).toBe('hushed, ominous');
        expect(await tts.listVoices()).toContainEqual({
            id: 'Vivian',
            name: 'Vivian',
            gender: 'Female',
            accent: 'Chinese',
        });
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

    it('restarts the server when it goes away', async () => {
        const port = await freePort();
        const external = await startExternal(port);
        const { tts, logs } = make({ port, command: fakeCommand });
        await tts.synthesize('One.', 'Ryan');

        external.kill();
        await waitFor(async () => !(await isUp(port)));
        const audio = await tts.synthesize('Two.', 'Ryan', { instructions: 'urgent' });
        expect(audio.extension).toBe('wav');
        expect(audio.data.subarray(16).toString('utf8')).toBe('urgent');
        expect(logs.join('\n')).toMatch(/restarting/);
    });

    it('falls back when the server cannot start', async () => {
        const fallback = cpuFallback();
        const { tts, logs } = make({ port: await freePort(), command: missingCommand, fallback });
        expect(await tts.ready()).toBe('fallback');
        expect(logs.join('\n')).toMatch(/fallback voice instead: .*isn't installed.*uv/);
        await tts.synthesize('Hello.', 'Ryan', { instructions: 'warm' });
        expect(fallback.calls).toEqual([{ text: 'Hello.', options: { instructions: 'warm' } }]);
        expect(await tts.listVoices()).toEqual([{ id: 'af_heart', name: 'Heart' }]);
    });

    it('points at TTS_GPU_PORT when another program holds the port', async () => {
        const other = createServer((_req, res) => res.writeHead(404).end('nope'));
        const port = await new Promise<number>(r => other.listen(0, '127.0.0.1', () => r((other.address() as { port: number }).port)));
        cleanup.push(() => other.close());
        const { tts, logs } = make({ port, command: fakeCommand, fallback: cpuFallback() });
        expect(await tts.ready()).toBe('fallback');
        expect(logs.join('\n')).toMatch(/TTS_GPU_PORT/);
    });

    it('uses narrator_british as default voice for VoiceDesign checkpoints', () => {
        const { tts } = make({ port: 3599, model: 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign' });
        expect(tts.defaultVoice).toBe('narrator_british');
    });

    it('streams PCM chunks with instructions and returns null when falling back to a non-streaming provider', async () => {
        const port = await freePort();
        const { tts } = make({ port, command: fakeCommand });
        expect(await tts.ready()).toBe('gpu');

        const stream = await tts.synthesizeStream!('The door creaks open.', 'Ryan', { instructions: 'hushed' });
        expect(stream).not.toBeNull();
        expect(stream!.sampleRate).toBe(24000);
        expect(stream!.channels).toBe(1);
        const chunks: Buffer[] = [];
        for await (const c of stream!.chunks) chunks.push(c);
        expect(chunks.length).toBeGreaterThanOrEqual(2);
        const all = Buffer.concat(chunks);
        expect(all.subarray(0, 6).toString('utf8')).toBe('hushed');
        expect(all.subarray(-4)).toEqual(Buffer.from([0x01, 0x00, 0x02, 0x00]));

        const fallback = cpuFallback();
        const { tts: fbTts } = make({ port: await freePort(), command: missingCommand, fallback });
        expect(await fbTts.ready()).toBe('fallback');
        expect(await fbTts.synthesizeStream!('Hello.', 'Ryan')).toBeNull();
    });
});
