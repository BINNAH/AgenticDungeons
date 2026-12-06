import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { expect, it } from 'vitest';
import { createGameServer } from '../src/app';
import { scriptedLlm, TestClient } from './helpers';

it.each([
    { text: '<think>Do not speak these plans. Keep them secret.</think>The gate opens. <think>Another secret.</think>Come inside.', thinking: undefined },
    { text: 'The gate opens. Come inside.', thinking: 'Do not speak these plans. Keep them secret.' },
])('separates live thinking, saved history and speech', async reply => {
    const dir = mkdtempSync(join(tmpdir(), 'ad-thinking-'));
    const spoken: string[] = [];
    const llm = scriptedLlm(() => reply);
    const game = createGameServer({ dataDir: dir, llm: llm.binding, npcBrain: null,
        locationPictures: false, combatPictures: false, scenePictures: false, arenaBackgrounds: false,
        tts: { name: 'thinking-test', defaultVoice: 'dm', listVoices: async () => [{ id: 'dm', name: 'DM' }],
            synthesize: async text => { spoken.push(text); return { data: Buffer.from(text), extension: 'wav' }; } },
    });
    const app = express(); app.use('/api', game.router);
    const server = createServer(app); game.attachWebSocket(server, '/ws');
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const player = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
    try {
        const campaign = game.db.createCampaign({ name: 'Reasoning test' });
        const hero = game.db.createCharacter({ name: 'Aria', class: 'Fighter' });
        const sessionId = game.store.createSession(campaign.id, 'Reasoning test');
        player.send({ type: 'hello', clientId: 'thinking-test-client' }); await player.waitFor('welcome');
        player.send({ type: 'join', sessionId, characterId: hero.id }); await player.waitFor('table');
        const start = player.mark();
        player.send({ type: 'say', text: 'I look at the gate.' });
        await player.waitFor('busy', m => !m.busy, start);
        await player.waitFor('tts_done', () => true, start);
        const events = player.received.slice(start);
        const visible = events.filter(e => e.type === 'text_delta').map(e => e.delta).join('');
        const thinking = events.filter(e => e.type === 'thinking_delta').map(e => e.delta).join('');
        expect(visible).toBe('The gate opens. Come inside.');
        expect(thinking).toContain('Do not speak these plans.');
        expect(spoken.join(' ')).toBe('The gate opens. Come inside.');
        const history = await (await fetch(`${base}/api/sessions/${sessionId}`)).json() as { transcript: { kind: string; text?: string; thinking?: string }[] };
        expect(history.transcript.find((entry: { kind: string }) => entry.kind === 'dm')).toMatchObject({
            text: 'The gate opens. Come inside.', thinking: expect.stringContaining('Do not speak these plans.'),
        });
        const replay = await fetch(`${base}/api/campaigns/${campaign.id}/narration`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: reply.text }),
        });
        expect(replay.ok).toBe(true);
        expect(await replay.text()).not.toMatch(/secret|plans|think>/);
        expect(spoken.join(' ')).not.toMatch(/secret|plans|think>/);
    } finally {
        player.close(); game.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
    }
});
