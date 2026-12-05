import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCampaignTemplate, startCampaignFromTemplate } from '@agentic-dungeons/engine';
import { createGameServer } from '../src/app';
import { loadSettings } from '../src/settings';
import { createOpenAiStt } from '../src/stt';
import { transcriptionPrompt } from '../src/stt/prompt';
import { createWhisperGpuStt, whisperCommand, type WhisperGpuOptions } from '../src/stt/whisper-gpu';

const FAKE = fileURLToPath(new URL('./fake-stt-gpu.mjs', import.meta.url));
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });
const fakeCommand: NonNullable<WhisperGpuOptions['command']> = (port, model) => ({ cmd: process.execPath, args: [FAKE, String(port), model, '--exit-with-stdin'], cwd: dirname(FAKE) });
const missingCommand = () => ({ cmd: 'no-such-whisper-command', args: [], cwd: dirname(FAKE) });

async function listen(server: Server) {
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    return (server.address() as { port: number }).port;
}
async function freePort() {
    const server = createServer();
    const port = await listen(server);
    await new Promise<void>(r => server.close(() => r()));
    return port;
}
async function up(port: number) {
    try { return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) })).ok; }
    catch { return false; }
}
async function until(check: () => Promise<boolean>) {
    for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
    throw new Error('Timed out waiting for fake STT');
}
function make(opts: WhisperGpuOptions) {
    const stt = createWhisperGpuStt({ command: fakeCommand, log: () => {}, ...opts });
    cleanup.push(() => stt.close());
    return stt;
}
const request = (audio = 'recording') => ({ audio: Buffer.from(audio), mimeType: 'audio/webm', prompt: 'Eilistraee, Shillelagh.' });

describe('STT settings and sidecar', () => {
    it('defaults to browser recognition and validates provider configuration', () => {
        expect(loadSettings({}).stt).toEqual({ provider: 'none' });
        expect(loadSettings({ STT_PROVIDER: 'whisper-gpu' }).stt).toEqual({ provider: 'whisper-gpu', model: 'distil-large-v3', port: 3504 });
        expect(loadSettings({ STT_PROVIDER: 'whisper-gpu', STT_MODEL: 'small.en', STT_GPU_PORT: '9876' }).stt).toMatchObject({ model: 'small.en', port: 9876 });
        expect(loadSettings({ STT_PROVIDER: 'openai-compatible', STT_BASE_URL: 'http://localhost/v1' }).stt).toMatchObject({ model: 'whisper-1' });
        expect(() => loadSettings({ STT_PROVIDER: 'bad' })).toThrow('STT_PROVIDER');
        expect(() => loadSettings({ STT_PROVIDER: 'openai-compatible' })).toThrow('STT_BASE_URL');
        expect(() => loadSettings({ STT_PROVIDER: 'whisper-gpu', STT_GPU_PORT: 'NaN' })).toThrow('STT_GPU_PORT');
        expect(whisperCommand(3504, 'small.en').args).toContain('--exit-with-stdin');
    });

    it('launches, transcribes, sends a glossary, and closes its own child', async () => {
        const port = await freePort();
        const stt = make({ port });
        await Promise.all([stt.ready(), stt.ready()]);
        expect(await stt.transcribe(request())).toContain('Shillelagh');
        const last = await (await fetch(`http://127.0.0.1:${port}/last`)).json();
        expect(last).toMatchObject({ prompt: request().prompt, model: 'distil-large-v3', name: 'speech.webm', audio: 'recording' });
        expect(await stt.transcribe(request('silence'))).toBe('');
        await expect(stt.transcribe(request('fail'))).rejects.toThrow('HTTP 500');
        await expect(stt.transcribe(request('invalid'))).rejects.toThrow('no text');
        stt.close();
        await until(async () => !await up(port));
        await expect(stt.ready()).rejects.toThrow('closed');
    });

    it('reuses matching external services, restarts after a lost connection, and preserves external ownership', async () => {
        const port = await freePort();
        const proc = spawn(process.execPath, [FAKE, String(port)], { stdio: 'ignore', windowsHide: true });
        cleanup.push(() => { proc.kill(); });
        await until(() => up(port));
        const reused = make({ port, command: missingCommand });
        await reused.ready(); reused.close();
        expect(await up(port)).toBe(true);
        const stt = make({ port });
        await stt.ready();
        proc.kill(); await until(async () => !await up(port));
        expect(await stt.transcribe(request())).toContain('Eilistraee');
    });

    it('reports wrong models, missing uv, startup exits and timeouts', async () => {
        const port = await freePort();
        const stt = make({ port }); await stt.ready();
        await expect(make({ port, model: 'small.en' }).ready()).rejects.toThrow('STT_GPU_PORT');
        await expect(make({ port: await freePort(), command: missingCommand }).ready()).rejects.toThrow('Install uv');
        await expect(make({ port: await freePort(), command: () => ({ cmd: process.execPath, args: ['-e', 'process.exit(3)'], cwd: dirname(FAKE) }) }).ready()).rejects.toThrow('code 3');
        await expect(make({ port: await freePort(), startupTimeoutMs: 100, command: () => ({ cmd: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: dirname(FAKE) }) }).ready()).rejects.toThrow('timed out');
    });

    it('honors stdin EOF and close during a pending launch', async () => {
        const port = await freePort();
        const proc = spawn(process.execPath, [FAKE, String(port), 'distil-large-v3', '--exit-with-stdin'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
        cleanup.push(() => { proc.kill(); });
        await until(() => up(port)); proc.stdin.end();
        await until(async () => !await up(port));
        const command = vi.fn(fakeCommand);
        const stt = make({ port, command });
        const ready = stt.ready(); stt.close();
        await expect(ready).rejects.toThrow('closed');
        expect(command).not.toHaveBeenCalled();
    });
});

describe('session transcription API', () => {
    async function setup(enabled = true) {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-stt-'));
        const port = await freePort();
        const gpu = make({ port });
        if (enabled) await gpu.ready();
        const stt = createOpenAiStt({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'test-key', model: 'distil-large-v3' });
        const game = createGameServer({ dataDir: dir, llm: null, stt: enabled ? stt : null });
        const app = express(); app.use('/api', game.router);
        const server = createServer(app);
        const base = `http://127.0.0.1:${await listen(server)}/api`;
        cleanup.push(async () => { game.close(); await new Promise<void>(r => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); });
        const campaign = startCampaignFromTemplate(game.db, 'goblin_cave')!;
        const character = game.db.createCharacter({ name: 'Eilistraee', class: 'Druid' });
        game.db.addCharacterToCampaign(campaign.id, character.id);
        game.db.setPreparedSpells(character.id, ['cure-wounds', 'shillelagh']);
        const session = game.store.createSession(campaign.id, 'Voice');
        const post = (audio: string | Buffer, mime = 'audio/webm;codecs=opus', id = session) => fetch(`${base}/sessions/${id}/transcribe`, {
            method: 'POST', headers: { 'Content-Type': mime }, body: new Uint8Array(Buffer.isBuffer(audio) ? audio : Buffer.from(audio)),
        });
        return { game, campaign, character, session, post, base, port };
    }

    it('posts audio plus current party, NPC, location and spell names without changing the session', async () => {
        const { game, campaign, character, session, post, base, port } = await setup();
        expect(await (await fetch(`${base}/status`)).json()).toHaveProperty('stt.enabled', true);
        const before = game.store.getSession(session);
        expect(await (await post('recording')).json()).toEqual({ text: 'I cast Shillelagh beside Eilistraee.' });
        const last = await (await fetch(`http://127.0.0.1:${port}/last`)).json() as { prompt: string; authorization: string };
        expect(last.authorization).toBe('Bearer test-key');
        const template = getCampaignTemplate('goblin_cave')!;
        for (const name of ['Eilistraee', 'Cure Wounds', 'shillelagh', template.npcs[0].name, template.locations[0].name]) expect(last.prompt).toContain(name);
        expect(game.store.getSession(session)).toEqual(before);
        game.db.updateCharacter(character.id, { name: 'Zyrrath' });
        expect(transcriptionPrompt(game.db, campaign.id)).toContain('Zyrrath');
        expect(transcriptionPrompt(game.db, campaign.id)).not.toContain('Eilistraee');
        expect(last.prompt.length).toBeLessThanOrEqual(900);
        expect((await post('recording', 'audio/wav')).status).toBe(200);
    });

    it('rejects missing sessions, empty/unsupported/oversized audio and reports provider errors', async () => {
        const { post } = await setup();
        expect((await post('recording', 'audio/webm', 'missing')).status).toBe(404);
        expect((await post('')).status).toBe(400);
        expect((await post('recording', 'text/plain')).status).toBe(415);
        expect((await post(Buffer.alloc(16 * 1024 * 1024 + 1))).status).toBe(413);
        expect((await post('fail')).status).toBe(502);
        expect(await (await post('silence')).json()).toEqual({ text: '' });
    });

    it('advertises browser fallback when server STT is disabled', async () => {
        const { post, base } = await setup(false);
        expect(await (await fetch(`${base}/status`)).json()).toHaveProperty('stt.enabled', false);
        const response = await post('recording');
        expect(response.status).toBe(503);
        expect(await response.json()).toHaveProperty('error', expect.stringContaining('STT_PROVIDER'));
    });
});
