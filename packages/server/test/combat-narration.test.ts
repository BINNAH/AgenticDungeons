import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { setRandomSource } from '@agentic-dungeons/engine';
import { createGameServer } from '../src/app';
import { scriptedLlm, TestClient, type Reply } from './helpers';

it.each(['buffered', 'streaming', 'failed'] as const)('finishes %s narration around combat and preserves full tool details', async mode => {
    const dir = mkdtempSync(join(tmpdir(), 'agentic-combat-voice-'));
    const restoreDice = setRandomSource(() => 0.999999);
    const replies: Reply[] = [
        { text: 'Steel flashes.', toolCalls: [{ name: 'unit_action', args: { character_name: 'Aria', action_type: 'attack', target: 'Wolf' } }] },
        { text: 'Silence returns.' },
    ];
    const llm = scriptedLlm(ctx => ctx.systemPrompt?.startsWith("You interpret a player's")
        ? { text: '{"outOfCharacter":false,"dialogue":[]}' } : replies.shift() ?? { text: 'Done.' });
    const synthesize = vi.fn(async (text: string, _voice: string) => ({ data: Buffer.from(text), extension: 'wav' as const }));
    if (mode === 'failed') synthesize.mockRejectedValue(new Error('Voice unavailable'));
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
        // Delivery must finish while the tool is waiting for the player, even if voice fails.
        const pause = await client.waitFor('tts_pause');
        expect(pause).toMatchObject({ turnId: client.all('dm_start')[0].turnId, toolCallId: initiative.toolCallId });
        expect(client.all('tool_start')[0].narration).toBe(true);
        expect(client.all('tts')).toHaveLength(mode === 'failed' ? 0 : 1);
        expect(client.all('tool_end')).toHaveLength(0);
        client.send({ type: 'roll_initiative', initiativeId: initiative.id, characterId: pc.id });
        const roll = (await client.waitFor('player_roll', m => !!m.prompt)).prompt!;
        client.send({ type: 'roll', rollId: roll.id });
        const damage = (await client.waitFor('player_roll', m => !!m.prompt?.label.startsWith('Damage'))).prompt!;
        client.send({ type: 'roll', rollId: damage.id });
        const result = await client.waitFor('tool_end');
        const done = await client.waitFor('tts_done');
        const clips = client.all('tts');
        expect(done.turnId).toBe(client.all('dm_start')[0].turnId);
        expect(client.all('dm_start')[0].narration).toBe(true);
        expect(clips).toHaveLength(mode === 'failed' ? 0 : 2);
        if (mode !== 'failed') {
            expect(clips[0]).toMatchObject({ index: 0, segment: 0, text: 'Steel flashes.' });
            expect(clips[1]).toMatchObject({ index: 1, segment: 1, text: 'Silence returns.' });
        }
        const synthesis = mode === 'streaming' ? synthesizeStream : synthesize;
        expect(synthesis.mock.calls.map(([text]) => text)).toEqual(['Steel flashes.', 'Silence returns.']);
        expect(synthesis.mock.calls.every(([, voice]) => voice === 'dm')).toBe(true);
        expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'attack', roll: 20, ac: 10 })]));
        expect(result.result).toContain('<!--COMBAT_EVENTS-->');
    } finally {
        client?.close(); game.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
        restoreDice(); rmSync(dir, { recursive: true, force: true });
    }
});
