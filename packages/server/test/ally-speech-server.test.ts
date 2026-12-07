import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllyChatInput, AllyChatReply, AllyChattiness, AllyProactiveInput, NpcBrain } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import { createLlmNpcBrain } from '../src/npc-brain';
import { mergeConsecutiveUsers } from '../src/table';
import type { NarrationClip } from '../src/protocol';
import type { TranscriptEntry } from '../src/prompt';
import { scriptedLlm, TestClient } from './helpers';

let dir: string, base: string, sessionId: string, campaignId: string, heroId: string, allyId: string;
let game: GameServer, server: Server, player: TestClient;
let llm: ReturnType<typeof scriptedLlm>;
let nextDmText: string | null = null;
let respondImpl: (input: AllyChatInput) => Promise<AllyChatReply | null>;
let proactiveImpl: (input: AllyProactiveInput) => Promise<AllyChatReply | null>;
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
    nextDmText = null;
    llm = scriptedLlm(() => {
        const text = nextDmText ?? 'The DM resolves the scene.';
        nextDmText = null;
        return { text };
    });
    respondImpl = async () => null;
    proactiveImpl = async () => null;
    const brain: NpcBrain = {
        decideEnemyAction: async () => null,
        decideAllyAction: async () => ({ action: 'attack', speech: 'I swing at the goblin!', tone: 'eager' }),
        respondAsAlly: input => respondImpl(input),
        respondProactivelyAsAlly: input => proactiveImpl(input),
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

async function setChattiness(chattiness: AllyChattiness): Promise<Response> {
    return fetch(`${base}/api/campaigns/${campaignId}/ally-chattiness`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chattiness }),
    });
}

describe('AI ally chattiness and direct replies', () => {
    it('persists campaign chattiness via REST, validates input, and broadcasts game_state', async () => {
        const bad = await fetch(`${base}/api/campaigns/${campaignId}/ally-chattiness`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chattiness: 'hyperactive' }),
        });
        expect(bad.status).toBe(400);

        const mark = player.mark();
        const ok = await setChattiness('lively');
        expect(ok.status).toBe(200);
        const body = await ok.json() as { chattiness: AllyChattiness; gameState: { allyChattiness?: AllyChattiness } };
        expect(body.chattiness).toBe('lively');
        expect(body.gameState.allyChattiness).toBe('lively');
        expect(game.db.loadGameState(campaignId).allyChattiness).toBe('lively');

        const gs = await player.waitFor('game_state', m => m.state.allyChattiness === 'lively', mark);
        expect(gs.state.allyChattiness).toBe('lively');
    });

    it('respects off, combat_only, and addressed chattiness modes', async () => {
        const addressedSpy = vi.fn(async (): Promise<AllyChatReply> => ({ mode: 'reply_to_party', text: 'Right behind you!' }));
        const proactiveSpy = vi.fn(async (): Promise<AllyChatReply> => ({ mode: 'reply_to_party', text: 'Whoa, creepy place!' }));
        respondImpl = addressedSpy;
        proactiveImpl = proactiveSpy;

        // off: neither addressed nor proactive fires.
        await setChattiness('off');
        let since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, check the door.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(addressedSpy).not.toHaveBeenCalled();
        expect(proactiveSpy).not.toHaveBeenCalled();

        // combat_only: neither addressed nor proactive fires out of combat.
        await setChattiness('combat_only');
        since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, what do you see?' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(addressedSpy).not.toHaveBeenCalled();
        expect(proactiveSpy).not.toHaveBeenCalled();

        // addressed: replies to the player only when directly addressed.
        await setChattiness('addressed');
        since = player.mark();
        player.send({ type: 'say', text: 'I walk into the misty crypt.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(proactiveSpy).not.toHaveBeenCalled();

        since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, ready?' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(addressedSpy).toHaveBeenCalledOnce();
        expect(proactiveSpy).not.toHaveBeenCalled();
    });

    it.each([undefined, 'off', 'combat_only', 'addressed', 'balanced', 'lively'] as const)(
        'never replies to DM narration with %s chattiness',
        async chattiness => {
            if (chattiness) expect((await setChattiness(chattiness)).status).toBe(200);
            const addressedSpy = vi.fn(async (): Promise<AllyChatReply> => ({ mode: 'reply_to_party', text: 'I am ready!' }));
            const proactiveSpy = vi.fn(async (): Promise<AllyChatReply> => ({
                mode: 'reply_and_act', text: 'DM, can I check the door?',
            }));
            respondImpl = addressedSpy;
            proactiveImpl = proactiveSpy;

            const since = player.mark();
            // Include direct DM questions to the ally and enough turns to pass old cooldowns.
            const dmMessages = [
                'Mira, what do you think of the door?',
                'The floor collapses into a spike pit!',
                'Aria, what do you do?',
                'The room goes quiet.',
            ];
            for (const dmMessage of dmMessages) {
                nextDmText = dmMessage;
                const turnMark = player.mark();
                player.send({ type: 'say', text: 'I inspect the room.' });
                await player.waitFor('busy', m => !m.busy, turnMark);
            }

            expect(addressedSpy).not.toHaveBeenCalled();
            expect(proactiveSpy).not.toHaveBeenCalled();
            expect(llm.calls).toHaveLength(dmMessages.length);
            const events = player.received.slice(since);
            expect(events.filter(e => e.type === 'dm_start')).toHaveLength(dmMessages.length);
            expect(events.some(e => e.type === 'player_message' && e.speaker === 'Mira')).toBe(false);
            expect(events.some(e => e.type === 'player_speech' && e.speech.characterId === allyId)).toBe(false);

            const history = await (await fetch(`${base}/api/sessions/${sessionId}`)).json() as { transcript: TranscriptEntry[] };
            expect(history.transcript).toHaveLength(dmMessages.length * 2);
            expect(history.transcript.filter(e => e.kind === 'player').every(e => e.speaker === 'Aria')).toBe(true);
            expect(history.transcript.filter(e => e.kind === 'dm').map(e => e.text)).toEqual(dmMessages);
        },
    );

    it.each(['addressed', 'balanced', 'lively'] as const)(
        'keeps player-addressed replies and DM handoffs with %s chattiness',
        async chattiness => {
            await setChattiness(chattiness);
            const addressedSpy = vi.fn(async (): Promise<AllyChatReply> => ({
                mode: 'reply_to_party', text: 'Right behind you!',
            }));
            const proactiveSpy = vi.fn(async (): Promise<AllyChatReply> => ({
                mode: 'reply_and_act', text: 'DM, can I check the runes?',
            }));
            respondImpl = addressedSpy;
            proactiveImpl = proactiveSpy;

            let since = player.mark();
            player.send({ type: 'say', text: 'Hey Mira, ready?' });
            await player.waitFor('busy', m => !m.busy, since);
            expect(addressedSpy).toHaveBeenCalledOnce();
            expect(player.received.slice(since)).toContainEqual(expect.objectContaining({
                type: 'player_message', speaker: 'Mira', text: 'Right behind you!',
            }));
            expect(llm.calls).toHaveLength(0);

            addressedSpy.mockResolvedValue({
                mode: 'reply_and_act', text: 'DM, can I roll Insight on the bartender?',
            });
            nextDmText = 'Mira, the bartender seems nervous. What do you say?';
            since = player.mark();
            player.send({ type: 'say', text: 'Hey Mira, does the bartender look honest?' });
            await player.waitFor('busy', m => !m.busy, since);
            expect(addressedSpy).toHaveBeenCalledTimes(2);
            expect(llm.calls).toHaveLength(1);
            expect(player.received.slice(since).filter(e => e.type === 'player_message' && e.speaker === 'Mira')).toHaveLength(1);
            expect(proactiveSpy).not.toHaveBeenCalled();
        },
    );

    it('parses respondProactivelyAsAlly tool calls through createLlmNpcBrain', async () => {
        const replies = [
            { toolCalls: [{ name: 'reply_to_party', args: { text: 'Whoa, watch your step!', tone: 'alarmed' } }] },
            { toolCalls: [{ name: 'stay_quiet', args: {} }] },
        ];
        let idx = 0;
        const fake = scriptedLlm(() => replies[idx++]);
        const brain = createLlmNpcBrain(fake.binding);
        const ally = game.db.getCampaignCharacters(campaignId).find(c => c.id === allyId)!;

        const first = await brain.respondProactivelyAsAlly!({
            character: ally,
            dmMessage: 'The floor collapses into a spike pit!',
            recentTranscript: [],
            chattiness: 'balanced',
        });
        expect(first).toEqual({ mode: 'reply_to_party', text: 'Whoa, watch your step!', tone: 'alarmed' });

        const second = await brain.respondProactivelyAsAlly!({
            character: ally,
            dmMessage: 'You walk down a quiet hallway.',
            recentTranscript: [],
            chattiness: 'balanced',
        });
        expect(second).toBeNull();
    });

    it('passes full sheet & player-visible table state (gold, party HP, active quests, loot, summary) to respondAsAlly without DM secrets', async () => {
        game.db.updateCharacter(allyId, {
            appearance: 'Bright red hair and chain mail.',
            inventory: {
                equipped: { weapon: 'mace', shield: true },
                items: [{ index: 'mace', name: 'Mace', type: 'weapon', quantity: 1 }],
                gold: 10,
            },
        });
        game.db.updateCharacter(heroId, {
            appearance: 'A three-foot frog knight in gleaming tin armor.',
            appearance_expanded: '8k studio render frog portrait prompt',
        });
        game.db.setHpCurrent(heroId, 5);
        const state = game.db.loadGameState(campaignId);
        state.quests = [{
            id: 'clear_cave',
            name: 'Clear the Goblin Cave',
            description: 'Clear out the goblins.',
            status: 'active',
            objectives: [{ id: 'o1', description: 'Find the cave', done: false }],
            rewards: { gold: 50 },
            acceptedAt: Date.now(),
            updatedAt: Date.now(),
        }];
        state.groundItems = {
            here: [{ index: 'dagger', name: 'Dented Dagger', type: 'weapon', quantity: 1, where: 'by the well' }],
        };
        game.db.saveGameState(campaignId, state);
        game.store.saveSummary(sessionId, { text: 'The party met at the town square.', messagesCovered: 2, createdAt: Date.now() });

        let captured: AllyChatInput | null = null;
        respondImpl = async input => {
            captured = input;
            return { mode: 'reply_to_party', text: 'I have 10 gold on me!' };
        };

        const since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, how much gold do you have?' });
        await player.waitFor('busy', m => !m.busy, since);

        expect(captured).not.toBeNull();
        expect(captured!.character.inventory?.gold).toBe(10);
        expect(captured!.character.appearance).toBe('Bright red hair and chain mail.');
        expect(captured!.activeQuests).toEqual(['Clear the Goblin Cave (Find the cave)']);
        expect(captured!.lootHere).toContain('Dented Dagger (by the well)');
        expect(captured!.sessionSummary).toBe('The party met at the town square.');
        expect(captured!.partyMembers?.some(m => m.includes('Aria') && m.includes('5/') && m.includes('three-foot frog knight'))).toBe(true);
        expect(captured!.partyMembers?.some(m => m.includes('8k studio render'))).toBe(false);
        expect(captured!.partyMembers?.find(m => m.startsWith('Mira '))).not.toContain('Bright red hair');
    });
});
