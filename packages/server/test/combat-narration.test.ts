import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { setRandomSource } from '@agentic-dungeons/engine';
import { combatOutcomes, combatOutcomeText } from '@agentic-dungeons/engine/combat-outcomes';
import { createGameServer } from '../src/app';
import { scriptedLlm, TestClient, type Reply } from './helpers';

it.each(['buffered', 'streaming'] as const)('narrates outcomes between DM segments with %s speech and preserves full tool details', async mode => {
    const dir = mkdtempSync(join(tmpdir(), 'agentic-combat-voice-'));
    const restoreDice = setRandomSource(() => 0.999999);
    const replies: Reply[] = [
        { text: 'Steel flashes.', toolCalls: [{ name: 'unit_action', args: { character_name: 'Aria', action_type: 'attack', target: 'Wolf' } }] },
        { text: 'Silence returns.' },
    ];
    const llm = scriptedLlm(ctx => ctx.systemPrompt?.startsWith("You interpret a player's")
        ? { text: '{"outOfCharacter":false,"dialogue":[]}' } : replies.shift() ?? { text: 'Done.' });
    const synthesize = vi.fn(async (text: string, _voice: string) => ({ data: Buffer.from(text), extension: 'wav' as const }));
    const synthesizeStream = vi.fn(async (_text: string, _voice: string) => ({
        sampleRate: 24000, channels: 1, chunks: (async function* () { yield Buffer.alloc(8); })(),
    }));
    const game = createGameServer({ dataDir: dir, llm: llm.binding, npcBrain: null, locationPictures: false, combatPictures: false, scenePictures: false,
        tts: { name: 'test', defaultVoice: 'dm', synthesize, ...(mode === 'streaming' ? { synthesizeStream } : {}),
            listVoices: async () => [{ id: 'dm', name: 'DM' }] } });
    const app = express(); app.use('/api', game.router);
    const server = createServer(app); game.attachWebSocket(server);
    let client: TestClient | undefined;
    try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const campaign = game.db.createCampaign({ name: 'Spoken battle' });
        const pc = game.db.createCharacter({ name: 'Aria', class: 'Fighter', stats: { str: 20, dex: 16, con: 16, int: 10, wis: 10, cha: 10 } });
        game.db.addCharacterToCampaign(campaign.id, pc.id);
        game.db.saveGameState(campaign.id, { combat: null, enemies: [{ id: 'wolf', name: 'Wolf', hp: 1, hp_max: 1, ac: 10, attack_bonus: 0, damage: '1d4', cr: 0.25 }] });
        const sessionId = game.store.createSession(campaign.id, 'The fight');
        client = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
        client.send({ type: 'hello', clientId: 'combat-voice' }); await client.waitFor('welcome');
        client.send({ type: 'join', sessionId, characterId: pc.id }); await client.waitFor('table');
        client.send({ type: 'say', text: 'I strike the wolf.' });
        const initiative = (await client.waitFor('initiative', m => !!m.prompt)).prompt!;
        client.send({ type: 'roll_initiative', initiativeId: initiative.id, characterId: pc.id });
        const roll = (await client.waitFor('player_roll', m => !!m.prompt)).prompt!;
        client.send({ type: 'roll', rollId: roll.id });
        const result = await client.waitFor('tool_end');
        await client.waitFor('tts', clip => clip.text === 'Silence returns.');
        const clips = client.all('tts');
        expect(clips[0]).toMatchObject({ index: 0, segment: 0, text: 'Steel flashes.' });
        expect(clips.at(-1)).toMatchObject({ segment: 1, text: 'Silence returns.' });
        expect(clips.at(-1)?.toolCallId).toBeUndefined();
        const outcomes = clips.filter(clip => clip.toolCallId === result.id);
        expect(outcomes.length).toBeGreaterThan(0);
        expect(outcomes.map(clip => clip.text).join(' ').replace(/\s+/g, ' '))
            .toBe(combatOutcomeText(combatOutcomes(result.events!)).replace(/\s+/g, ' '));
        expect(outcomes.every(clip => clip.segment === 1 && !clip.speaker)).toBe(true);
        expect(clips.map(clip => clip.index)).toEqual(clips.map((_, index) => index));
        const synthesis = mode === 'streaming' ? synthesizeStream : synthesize;
        expect(synthesis.mock.calls.length).toBeGreaterThan(0);
        expect(synthesis.mock.calls.every(([, voice]) => voice === 'dm')).toBe(true);
        expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'attack', roll: 20, ac: 10 })]));
        expect(result.result).toContain('<!--COMBAT_EVENTS-->');
        const replay = await fetch(`${base}/api/campaigns/${campaign.id}/narration`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: combatOutcomeText(combatOutcomes(result.events!)) }),
        });
        expect(replay.ok).toBe(true);
        expect(await replay.text()).toContain('Aria hits Wolf');
    } finally {
        client?.close(); game.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
        restoreDice(); rmSync(dir, { recursive: true, force: true });
    }
});
