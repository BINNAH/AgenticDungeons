import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllyChatInput, AllyChatReply, NpcBrain } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import { mergeConsecutiveUsers } from '../src/table';
import type { NarrationClip } from '../src/protocol';
import type { TranscriptEntry } from '../src/prompt';
import { scriptedLlm, TestClient } from './helpers';

let dir: string, base: string, sessionId: string, campaignId: string, heroId: string, allyId: string;
let game: GameServer, server: Server, player: TestClient;
let llm: ReturnType<typeof scriptedLlm>;
let respondImpl: (input: AllyChatInput) => Promise<AllyChatReply | null>;
const synthesize = vi.fn(async (text: string, _voice: string, _options?: unknown) => ({ data: Buffer.from(text), extension: 'wav' as const }));

async function start(brain: NpcBrain) {
    game = createGameServer({
        dataDir: dir,
        llm: llm.binding,
        npcBrain: brain,
        locationPictures: false,
        combatPictures: false,
        scenePictures: false,
        tts: {
            name: 'ally-test',
            defaultVoice: 'dm',
            supportsInstructions: true,
            synthesize,
            listVoices: async () => [{ id: 'dm', name: 'DM' }, { id: 'hero', name: 'Hero' }, { id: 'mira', name: 'MiraVoice' }],
        },
    });
    const app = express();
    app.use('/api', game.router);
    server = createServer(app);
    game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stop() {
    player?.close();
    game?.close();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
}

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-ally-speech-'));
    synthesize.mockClear();
    llm = scriptedLlm(() => ({ text: 'The DM resolves the scene.' }));
    respondImpl = async () => null;
    const brain: NpcBrain = {
        decideEnemyAction: async () => null,
        decideAllyAction: async () => ({ action: 'attack', speech: 'I swing at the goblin!', tone: 'eager' }),
        respondAsAlly: input => respondImpl(input),
    };
    await start(brain);
    const campaign = game.db.createCampaign({ name: 'Tabletop Friends' });
    campaignId = campaign.id;
    const hero = game.db.createCharacter({ name: 'Aria', class: 'Fighter' });
    heroId = hero.id;
    const ally = game.db.createCharacter({ name: 'Mira', class: 'Cleric', backstory: 'Suspicious of shady merchants.' });
    allyId = ally.id;
    game.db.setCharacterVoice(heroId, 'hero');
    game.db.setCharacterVoice(allyId, 'mira');
    game.db.addCharacterToCampaign(campaignId, heroId);
    game.db.addCharacterToCampaign(campaignId, allyId);
    game.db.setAutoCombat(campaignId, allyId, true);
    sessionId = game.store.createSession(campaignId, 'Tabletop Friends');

    player = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
    player.send({ type: 'hello', clientId: 'aria-client' });
    await player.waitFor('welcome');
    player.send({ type: 'join', sessionId, characterId: heroId });
    await player.waitFor('table');
});

afterEach(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
});

describe('Addressed AI ally table-talk and character narration', () => {
    it('replies as a player bubble with autoPlay speech and skips the DM on reply_to_party', async () => {
        respondImpl = async input => {
            expect(input.character.id).toBe(allyId);
            expect(input.speaker).toBe('Aria');
            return { mode: 'reply_to_party', text: 'Honestly he seems kinda shady to me.', tone: 'skeptical' };
        };

        const since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, what do you think of this guy?' });
        await player.waitFor('busy', m => !m.busy, since);

        const events = player.received.slice(since);
        const allyMsg = events.find(e => e.type === 'player_message' && e.speaker === 'Mira');
        expect(allyMsg).toMatchObject({
            type: 'player_message',
            playerId: `ally:${allyId}`,
            speaker: 'Mira',
            text: 'Honestly he seems kinda shady to me.',
        });
        const allySpeech = events.find(e => e.type === 'player_speech' && e.speech.characterId === allyId);
        expect(allySpeech).toMatchObject({ type: 'player_speech', autoPlay: true });
        expect(events.some(e => e.type === 'dm_start')).toBe(false);
        expect(llm.calls).toHaveLength(0);

        // Reloading the session preserves both Aria's and Mira's messages with replayable speech.
        const history = await (await fetch(`${base}/api/sessions/${sessionId}`)).json() as { transcript: TranscriptEntry[] };
        expect(history.transcript).toHaveLength(2);
        expect(history.transcript[0]).toMatchObject({ kind: 'player', speaker: 'Aria', text: 'Hey Mira, what do you think of this guy?' });
        expect(history.transcript[1]).toMatchObject({ kind: 'player', speaker: 'Mira', text: 'Honestly he seems kinda shady to me.' });
        expect(history.transcript[1].kind === 'player' && history.transcript[1].speech?.characterId).toBe(allyId);

        // Next human message merges prior user messages for strict providers while calling the DM cleanly.
        const nextSince = player.mark();
        player.send({ type: 'say', text: 'Okay, I walk over to the bar.' });
        await player.waitFor('busy', m => !m.busy, nextSince);
        expect(llm.calls).toHaveLength(1);
        const dmMessages = llm.calls[0].messages;
        expect(dmMessages).toHaveLength(1);
        const promptText = JSON.stringify(dmMessages[0]);
        expect(promptText).toContain('[Aria]: Hey Mira, what do you think of this guy?');
        expect(promptText).toContain('[Mira]: Honestly he seems kinda shady to me.');
        expect(promptText).toContain('[Aria]: Okay, I walk over to the bar.');
    });

    it('hands off to the DM on reply_and_act with both messages visible and Mira as the active voice turn', async () => {
        respondImpl = async () => ({
            mode: 'reply_and_act',
            text: 'He looks nervous — DM, can I roll Insight on him?',
            tone: 'suspicious',
        });

        const since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, do you think he is telling the truth?' });
        await player.waitFor('busy', m => !m.busy, since);

        const events = player.received.slice(since);
        const allyMsg = events.find(e => e.type === 'player_message' && e.speaker === 'Mira');
        expect(allyMsg?.type === 'player_message' && allyMsg.messageId).toBeTruthy();
        const dmStart = events.find(e => e.type === 'dm_start');
        expect(dmStart).toMatchObject({ type: 'dm_start', turnId: allyMsg?.type === 'player_message' ? allyMsg.messageId : undefined });
        expect(llm.calls).toHaveLength(1);
        const merged = JSON.stringify(llm.calls[0].messages[0]);
        expect(merged).toContain('[Aria]: Hey Mira, do you think he is telling the truth?');
        expect(merged).toContain('[Mira]: He looks nervous — DM, can I roll Insight on him?');
    });

    it('stays quiet when respondAsAlly returns null and runs the normal DM turn', async () => {
        const spy = vi.fn(async () => null);
        respondImpl = spy;

        const since = player.mark();
        player.send({ type: 'say', text: 'I step in front of Mira and inspect the chest.' });
        await player.waitFor('busy', m => !m.busy, since);

        expect(spy).toHaveBeenCalledOnce();
        expect(player.received.slice(since).some(e => e.type === 'player_message' && e.speaker === 'Mira')).toBe(false);
        expect(llm.calls).toHaveLength(1);
    });

    it('voices a character line via POST /campaigns/:id/narration with speaker and direction', async () => {
        const res = await fetch(`${base}/api/campaigns/${campaignId}/narration`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                characterId: allyId,
                speaker: 'Mira',
                text: 'I cast Magic Missile at the wolf!',
                direction: 'eager',
            }),
        });
        expect(res.status).toBe(200);
        const clips = (await res.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as NarrationClip);
        expect(clips).toHaveLength(1);
        expect(clips[0]).toMatchObject({ speaker: 'Mira', text: 'I cast Magic Missile at the wolf!' });
        expect(synthesize).toHaveBeenCalledWith(
            'I cast Magic Missile at the wolf!',
            'mira',
            expect.objectContaining({ instructions: expect.stringContaining('eager') }),
        );
    });
});

describe('mergeConsecutiveUsers', () => {
    it('merges adjacent user messages while keeping non-user messages intact', () => {
        const merged = mergeConsecutiveUsers([
            { role: 'user', content: [{ type: 'text', text: '[Aria]: Hi Mira' }], timestamp: 1 },
            { role: 'user', content: [{ type: 'text', text: '[Mira]: Hey Aria!' }], timestamp: 2 },
            { role: 'assistant', content: [{ type: 'text', text: 'The room is quiet.' }], api: 'openai-completions', provider: 'test', model: 'test', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: 3 },
            { role: 'user', content: [{ type: 'text', text: '[Aria]: Next turn' }], timestamp: 4 },
        ]);
        expect(merged).toHaveLength(3);
        expect((merged[0] as { content: { text: string }[] }).content[0].text).toBe('[Aria]: Hi Mira\n\n[Mira]: Hey Aria!');
    });
});
