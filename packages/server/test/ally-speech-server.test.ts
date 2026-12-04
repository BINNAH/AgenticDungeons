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

describe('Proactive AI ally chime-ins & chattiness levers (Milestone 3)', () => {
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

    it('respects off, combat_only, and addressed chattiness modes for Milestone 2 & 3', async () => {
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

        // addressed: Milestone 2 fires when addressed, Milestone 3 stays off on normal DM turns.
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

    it('chimes in after a DM turn with reply_to_party, persists transcript/speech, and queues audio after DM clips', async () => {
        const proactiveSpy = vi.fn(async (input: AllyProactiveInput): Promise<AllyChatReply> => {
            expect(input.character.id).toBe(allyId);
            expect(input.chattiness).toBe('balanced');
            expect(input.dmMessage).toContain('The DM resolves the scene.');
            return { mode: 'reply_to_party', text: 'That place gives me the chills.', tone: 'nervous' };
        });
        proactiveImpl = proactiveSpy;

        const since = player.mark();
        player.send({ type: 'say', text: 'I push open the ancient stone door.' });
        await player.waitFor('busy', m => !m.busy, since);

        expect(proactiveSpy).toHaveBeenCalledOnce();
        expect(llm.calls).toHaveLength(1); // No extra DM turn!

        const events = player.received.slice(since);
        const dmStart = events.find(e => e.type === 'dm_start');
        const dmDoneIdx = events.findIndex(e => e.type === 'dm_done');
        const allyMsgIdx = events.findIndex(e => e.type === 'player_message' && e.speaker === 'Mira');
        expect(dmDoneIdx).toBeGreaterThan(-1);
        expect(allyMsgIdx).toBeGreaterThan(dmDoneIdx);
        const allySpeech = events.find(e => e.type === 'player_speech' && e.speech.characterId === allyId);
        expect(allySpeech).toMatchObject({
            type: 'player_speech',
            autoPlay: true,
            afterTurnId: dmStart?.type === 'dm_start' ? dmStart.turnId : undefined,
        });
        if (allySpeech?.type === 'player_speech') {
            expect(allySpeech.afterClips).toBeGreaterThan(0);
        }

        // Reloading the session preserves human, DM, and proactive ally bubbles with replayable speech.
        const history = await (await fetch(`${base}/api/sessions/${sessionId}`)).json() as { transcript: TranscriptEntry[] };
        expect(history.transcript).toHaveLength(3);
        expect(history.transcript[0]).toMatchObject({ kind: 'player', speaker: 'Aria' });
        expect(history.transcript[1]).toMatchObject({ kind: 'dm', text: 'The DM resolves the scene.' });
        expect(history.transcript[2]).toMatchObject({ kind: 'player', speaker: 'Mira', text: 'That place gives me the chills.' });
        expect(history.transcript[2].kind === 'player' && history.transcript[2].speech?.characterId).toBe(allyId);

        // Next human message merges cleanly with the preceding ally bubble for strict LLM role alternation.
        const nextSince = player.mark();
        player.send({ type: 'say', text: 'I light a torch and step inside.' });
        await player.waitFor('busy', m => !m.busy, nextSince);
        expect(llm.calls).toHaveLength(2);
        const roles = llm.calls[1].messages.map(m => m.role);
        expect(roles).toEqual(['user', 'assistant', 'user']);
        expect(JSON.stringify(llm.calls[1].messages[2])).toContain('[Mira]: That place gives me the chills.');
        expect(JSON.stringify(llm.calls[1].messages[2])).toContain('[Aria]: I light a torch and step inside.');
    });

    it('enforces per-table cooldown in balanced (3 turns) and lively (2 turns) modes and does not reset on stay_quiet', async () => {
        let shouldSpeak = true;
        const proactiveSpy = vi.fn(async (): Promise<AllyChatReply | null> => (
            shouldSpeak ? { mode: 'reply_to_party', text: 'Whoa!' } : null
        ));
        proactiveImpl = proactiveSpy;

        const sayTurn = async (text: string) => {
            const since = player.mark();
            player.send({ type: 'say', text });
            await player.waitFor('busy', m => !m.busy, since);
        };

        // Balanced mode (default, cooldown = 3):
        // Turn 1: chimes in (resets cooldown to 0).
        await sayTurn('Turn 1');
        expect(proactiveSpy).toHaveBeenCalledTimes(1);
        // Turn 2 (1 < 3) & Turn 3 (2 < 3): skipped by cooldown.
        await sayTurn('Turn 2');
        await sayTurn('Turn 3');
        expect(proactiveSpy).toHaveBeenCalledTimes(1);
        // Turn 4 (3 >= 3): eligible! Ally chooses stay_quiet -> does NOT reset cooldown.
        shouldSpeak = false;
        await sayTurn('Turn 4');
        expect(proactiveSpy).toHaveBeenCalledTimes(2);
        // Turn 5 (4 >= 3): still eligible immediately because Turn 4 stayed quiet!
        shouldSpeak = true;
        await sayTurn('Turn 5');
        expect(proactiveSpy).toHaveBeenCalledTimes(3);

        // Switch to lively (cooldown = 2):
        await setChattiness('lively');
        // Turn 6 (1 < 2): skipped.
        await sayTurn('Turn 6');
        expect(proactiveSpy).toHaveBeenCalledTimes(3);
        // Turn 7 (2 >= 2): chimes in!
        await sayTurn('Turn 7');
        expect(proactiveSpy).toHaveBeenCalledTimes(4);
    });

    it('prevents infinite loops: proactive reply_and_act and Milestone 2 reply_and_act never trigger another chime-in', async () => {
        await setChattiness('lively');
        const proactiveSpy = vi.fn(async (): Promise<AllyChatReply> => ({
            mode: 'reply_and_act',
            text: 'Hold on, DM, can I check the runes for traps?',
            tone: 'cautious',
        }));
        proactiveImpl = proactiveSpy;

        // Proactive reply_and_act runs ONE follow-up DM turn and NEVER loops back into proactive chime-in.
        let since = player.mark();
        player.send({ type: 'say', text: 'I walk into the rune chamber.' });
        await player.waitFor('busy', m => !m.busy, since);

        expect(proactiveSpy).toHaveBeenCalledTimes(1);
        expect(llm.calls).toHaveLength(2); // 1 human DM turn + 1 ally follow-up DM turn (never 3+)
        const events = player.received.slice(since);
        expect(events.filter(e => e.type === 'dm_start')).toHaveLength(2);
        expect(events.filter(e => e.type === 'player_message' && e.speaker === 'Mira')).toHaveLength(1);

        // Milestone 2 addressed reply_and_act also marks fromAlly=true so Milestone 3 never piles on.
        proactiveSpy.mockClear();
        respondImpl = async () => ({
            mode: 'reply_and_act',
            text: 'DM, can I roll Insight on the bartender?',
        });
        since = player.mark();
        player.send({ type: 'say', text: 'Hey Mira, does the bartender look honest?' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(proactiveSpy).not.toHaveBeenCalled();
    });

    it('skips proactive chime-in when DM prompts a specific human PC, when combat is active, and rotates across allies', async () => {
        await setChattiness('lively');
        const bram = game.db.createCharacter({ name: 'Bram', class: 'Wizard' });
        game.db.addCharacterToCampaign(campaignId, bram.id);
        game.db.setAutoCombat(campaignId, bram.id, true);

        const spokenBy: string[] = [];
        proactiveImpl = async input => {
            spokenBy.push(input.character.name);
            return { mode: 'reply_to_party', text: `${input.character.name} nods.` };
        };

        // 1. DM ends with a direct question to Aria -> skipped.
        nextDmText = 'The guard steps forward. Aria, what do you tell him?';
        let since = player.mark();
        player.send({ type: 'say', text: 'I approach the gate.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(spokenBy).toEqual([]);

        // 2. Normal DM turn -> picks first ally (Mira).
        since = player.mark();
        player.send({ type: 'say', text: 'We enter the courtyard.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(spokenBy).toEqual(['Mira']);

        // 3. Cooldown turn (skip) + next eligible turn -> rotates to Bram!
        since = player.mark();
        player.send({ type: 'say', text: 'I check the fountain.' });
        await player.waitFor('busy', m => !m.busy, since);
        since = player.mark();
        player.send({ type: 'say', text: 'I open the cellar hatch.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(spokenBy).toEqual(['Mira', 'Bram']);

        // 4. Active combat -> skipped.
        const state = game.db.loadGameState(campaignId);
        state.combat = { active: true, round: 1, initiative: [], currentTurn: 0, enemies: [], log: [] };
        game.db.saveGameState(campaignId, state);
        since = player.mark();
        player.send({ type: 'say', text: 'I ready my blade.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(spokenBy).toEqual(['Mira', 'Bram']);

        // 5. AFK human PC (auto_combat = false) is never picked when no auto_combat allies remain.
        state.combat = null;
        game.db.saveGameState(campaignId, state);
        game.db.setAutoCombat(campaignId, allyId, false);
        game.db.setAutoCombat(campaignId, bram.id, false);
        const afkHuman = game.db.createCharacter({ name: 'Corin', class: 'Rogue' });
        game.db.addCharacterToCampaign(campaignId, afkHuman.id);
        game.db.setCharacterPlayer(campaignId, afkHuman.id, 'Corin');
        since = player.mark();
        player.send({ type: 'say', text: 'I scan the quiet courtyard.' });
        await player.waitFor('busy', m => !m.busy, since);
        since = player.mark();
        player.send({ type: 'say', text: 'I peer down the well.' });
        await player.waitFor('busy', m => !m.busy, since);
        expect(spokenBy).toEqual(['Mira', 'Bram']);
    });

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
        expect(captured!.partyMembers?.some(m => m.includes('Aria') && m.includes('5/'))).toBe(true);
    });
});
