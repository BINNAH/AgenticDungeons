import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import type { NarrationClip } from '../src/protocol';
import type { TranscriptEntry } from '../src/prompt';
import { scriptedLlm, TestClient } from './helpers';

let dir: string, base: string, sessionId: string, campaignId: string, characterId: string;
let game: GameServer, server: Server, player: TestClient, listener: TestClient;
let llm: ReturnType<typeof scriptedLlm>;
const synthesize = vi.fn(async (text: string, _voice: string, _options?: unknown) => ({ data: Buffer.from(text), extension: 'wav' as const }));

async function start() {
    llm = scriptedLlm(ctx => {
        if (!ctx.systemPrompt?.startsWith("You interpret a player's")) return { text: 'The guard nods.' };
        const { message } = JSON.parse(ctx.messages[0].content as string) as { message: string };
        if (message === 'What is my armor class?') return { text: '{"outOfCharacter":true,"dialogue":[]}' };
        const text = message.includes('whisper') ? 'Keep your voice down.' : message.includes('Hello!') ? 'Hello!' : message;
        return { text: JSON.stringify({ outOfCharacter: false, dialogue: [{ text }] }) };
    });
    game = createGameServer({ dataDir: dir, llm: llm.binding, npcBrain: null, locationPictures: false, combatPictures: false, scenePictures: false,
        tts: { name: 'player-test', defaultVoice: 'dm', supportsInstructions: true, synthesize,
            listVoices: async () => [{ id: 'dm', name: 'DM' }, { id: 'hero', name: 'Hero' }] } });
    const app = express(); app.use('/api', game.router);
    server = createServer(app); game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stop() {
    player?.close(); listener?.close(); game.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
}

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-player-voice-'));
    synthesize.mockClear();
    await start();
    const campaign = game.db.createCampaign({ name: 'Voices' }); campaignId = campaign.id;
    const character = game.db.createCharacter({ name: 'Aria', class: 'Fighter' }); characterId = character.id;
    game.db.setCharacterVoice(characterId, 'hero');
    sessionId = game.store.createSession(campaignId, 'Voices');
    player = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
    player.send({ type: 'hello', clientId: 'speaker-client' }); await player.waitFor('welcome');
    player.send({ type: 'join', sessionId, characterId }); await player.waitFor('table');
    listener = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
    listener.send({ type: 'hello', clientId: 'listener-client' }); await listener.waitFor('welcome');
    listener.send({ type: 'join', sessionId }); await listener.waitFor('table');
});
afterEach(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });

async function turn(text: string) {
    const since = listener.mark();
    player.send({ type: 'say', text, characterId: 'forged-character', speaker: 'Forged NPC' });
    const { speech } = await listener.waitFor('player_speech', () => true, since);
    await listener.waitFor('busy', m => !m.busy, since);
    return speech;
}

async function replay(id: string, mode = 'dialogue', campaign = campaignId) {
    const res = await fetch(`${base}/api/campaigns/${campaign}/narration`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerSpeechId: id, mode }),
    });
    const text = await res.text();
    const clips = res.ok ? text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as NarrationClip) : [];
    return { status: res.status, clips };
}

it('uses the seated character, preserves the original input, and speaks only the extracted dialogue', async () => {
    const text = 'I walk over to the NPC and say Hello!';
    const speech = await turn(text);
    expect(speech).toMatchObject({ characterId, dialogue: [{ text: 'Hello!' }] });
    const events = listener.received;
    expect(events.findIndex(e => e.type === 'player_speech')).toBeLessThan(events.findIndex(e => e.type === 'dm_start'));
    expect(events.find(e => e.type === 'dm_start')).toMatchObject({ turnId: speech.id });
    const dmCall = llm.calls.find(c => !c.systemPrompt?.startsWith("You interpret a player's"));
    expect(JSON.stringify(dmCall?.messages)).toContain(`[Aria]: ${text}`);
    expect(JSON.stringify(dmCall?.messages)).toContain('voiced separately');
    const spoken = await replay(speech.id);
    expect(spoken.status).toBe(200);
    expect(spoken.clips.map(c => c.text)).toEqual(['Hello!']);
    expect(synthesize.mock.calls.find(c => c[0] === 'Hello!')?.[1]).toBe('hero');
    expect((await replay(speech.id, 'whole')).clips.map(c => c.text).join(' ')).toBe(text);
    const before = synthesize.mock.calls.length;
    await replay(speech.id);
    expect(synthesize.mock.calls).toHaveLength(before);
});

it('persists dialogue for replay after restart and follows character identity through a rename', async () => {
    const speech = await turn('I whisper, "Keep your voice down."');
    const saved = game.store.getPlayerSpeech(speech.id)!;
    expect(saved.dialogue).toEqual([{ text: 'Keep your voice down.', direction: 'whispering' }]);
    await stop(); await start();
    expect(game.store.getPlayerSpeech(speech.id)).toEqual(saved);
    game.db.updateCharacter(characterId, { name: 'Aria Renamed' });
    const history = await (await fetch(`${base}/api/sessions/${sessionId}`)).json() as { transcript: TranscriptEntry[] };
    expect(history.transcript[0]).toMatchObject({ text: saved.text, speech });
    const { clips } = await replay(speech.id);
    expect(clips[0]).toMatchObject({ speaker: 'Aria Renamed', text: 'Keep your voice down.' });
    expect(synthesize.mock.calls.find(c => c[0] === 'Keep your voice down.')).toEqual([
        'Keep your voice down.', 'hero', { instructions: expect.stringContaining('whispering') },
    ]);
});

it('interprets plain speech and OOC automatically, keeps OOC silent in whole-message mode, and scopes replay to its campaign', async () => {
    const said = await turn('Welcome, traveler.');
    expect(said.dialogue).toEqual([{ text: 'Welcome, traveler.' }]);
    const ooc = await turn('What is my armor class?');
    expect(ooc.inputMode).toBe('ooc');
    expect(ooc.dialogue).toEqual([]);
    expect((await replay(ooc.id, 'whole')).clips).toEqual([]);
    expect(JSON.stringify(llm.calls.at(-1)?.messages)).toContain('out of character');
    const interpretation = llm.calls.filter(c => c.systemPrompt?.startsWith("You interpret a player's")).at(-1)!;
    expect(JSON.parse(interpretation.messages[0].content as string).recentConversation).toEqual([
        { speaker: 'Aria', text: 'Welcome, traveler.' }, { speaker: 'Dungeon Master', text: 'The guard nods.' },
    ]);
    const other = game.db.createCampaign({ name: 'Other table' });
    expect((await replay(said.id, 'dialogue', other.id)).status).toBe(404);
    expect((await replay(said.id, 'invalid')).status).toBe(400);
    game.store.deleteSession(sessionId);
    expect(game.store.getPlayerSpeech(said.id)).toBeNull();
});

it('does not assign an unseated spectator a character voice', async () => {
    const since = listener.mark();
    listener.send({ type: 'say', text: 'Hello!', characterId });
    await listener.waitFor('busy', m => !m.busy, since);
    expect(listener.received.slice(since).some(e => e.type === 'player_speech')).toBe(false);
});
