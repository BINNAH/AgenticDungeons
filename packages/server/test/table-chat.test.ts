import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient } from './helpers';

let dir: string, ws: string, campaignId: string, sessionId: string, ariaId: string;
let game: GameServer, server: Server;
let llm: ReturnType<typeof scriptedLlm>;
const clients: TestClient[] = [];
const synthesize = vi.fn(async () => ({ data: Buffer.from('audio'), extension: 'wav' as const }));

async function start(withModel = true) {
    game = createGameServer({ dataDir: dir, llm: withModel ? llm.binding : null, npcBrain: null, images: null,
        tts: { name: 'test', defaultVoice: 'narrator', listVoices: async () => [], synthesize } });
    const app = express(); app.use('/api', game.router);
    server = createServer(app); game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    ws = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
}

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-table-chat-'));
    synthesize.mockClear();
    llm = scriptedLlm(() => ({ text: 'You see a quiet room.' }));
    await start();
    campaignId = game.db.createCampaign({ name: 'Table chat' }).id;
    ariaId = game.db.createCharacter({ name: 'Aria', class: 'Fighter' }).id;
    game.store.upsertPortrait({ character_id: ariaId, variant_key: 'main', description: 'Aria', file_path: 'aria.png' });
    game.db.addCharacterToCampaign(campaignId, ariaId);
    sessionId = game.store.createSession(campaignId, 'Table chat');
});

afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    game.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
});

async function seat(id: string, characterId?: string, session = sessionId) {
    const client = await TestClient.connect(ws); clients.push(client);
    client.send({ type: 'hello', clientId: `table-chat-${id}`, name: id });
    const { playerId } = await client.waitFor('welcome');
    client.send({ type: 'join', sessionId: session, characterId });
    const snapshot = await client.waitFor('table');
    return { client, playerId, snapshot };
}

it('broadcasts human-only chat with trusted identity, without any game, model, voice, or turn effects', async () => {
    const { client: aria, playerId } = await seat('aria', ariaId);
    const { client: bram } = await seat('Bram');
    const { client: elsewhere } = await seat('Elsewhere', undefined, game.store.createSession(campaignId, 'Elsewhere'));
    const before = { state: game.db.loadGameState(campaignId), campaign: game.db.getCampaign(campaignId), party: game.db.getCampaignCharacters(campaignId) };
    aria.send({ type: 'table_chat', text: '  Should we sneak?  ', playerId: 'forged', speaker: 'DM', portraitUrl: 'forged' });
    const message = await bram.waitFor('table_chat');
    expect(message).toMatchObject({ playerId, speaker: 'Aria', text: 'Should we sneak?', portraitUrl: expect.stringContaining('/portraits/aria.png') });
    expect(message.id).toBeTruthy();
    expect(message.timestamp).toBeGreaterThan(0);
    expect(await aria.waitFor('table_chat')).toEqual(message);
    aria.send({ type: 'say', text: '// Let’s ask Bram first.' });
    await bram.waitFor('table_chat', m => m.text === 'Let’s ask Bram first.');
    expect(game.store.listTableChat(sessionId)).toHaveLength(2);
    expect(game.store.getSession(sessionId)?.messages).toEqual([]);
    expect(game.store.listCheckpoints(sessionId)).toEqual([]);
    expect(game.store.listPlayerSpeech(sessionId)).toEqual([]);
    expect({ state: game.db.loadGameState(campaignId), campaign: game.db.getCampaign(campaignId), party: game.db.getCampaignCharacters(campaignId) }).toEqual(before);
    expect(llm.calls).toEqual([]);
    expect(synthesize).not.toHaveBeenCalled();
    expect(game.busy).toBe(false);
    expect(aria.received.filter(m => ['busy', 'dm_start', 'player_message', 'player_speech', 'tts', 'game_state'].includes(m.type))).toEqual([]);
    expect(elsewhere.all('table_chat')).toEqual([]);
    const { snapshot } = await seat('refresh');
    expect(snapshot.tableChat).toEqual(game.store.listTableChat(sessionId));
});

it('delivers table chat immediately while the DM is busy and retains it across undo', async () => {
    let ready!: () => void;
    llm.binding.ensureReady = () => new Promise(resolve => { ready = () => resolve(llm.binding.getModel()); });
    const { client: aria } = await seat('aria', ariaId);
    const { client: bram } = await seat('Bram');
    aria.send({ type: 'say', text: 'I look around.' });
    await aria.waitFor('busy', m => m.busy);
    const state = game.db.loadGameState(campaignId);
    bram.send({ type: 'table_chat', text: 'Secret human strategy.' });
    await aria.waitFor('table_chat');
    expect(game.busy).toBe(true);
    expect(game.db.loadGameState(campaignId)).toEqual(state);
    expect(llm.calls).toEqual([]);
    ready();
    await aria.waitFor('busy', m => !m.busy);
    expect(llm.calls).toHaveLength(1);
    expect(JSON.stringify(llm.calls)).not.toContain('Secret human strategy');
    expect(JSON.stringify(game.store.getSession(sessionId)?.messages)).not.toContain('Secret human strategy');
    expect(game.store.listCheckpoints(sessionId)).toHaveLength(1);
    aria.send({ type: 'undo_turn' });
    await aria.waitFor('restored');
    expect(game.store.listTableChat(sessionId).map(m => m.text)).toEqual(['Secret human strategy.']);
});

it('requires a seat and validates chat text and presence state', async () => {
    const client = await TestClient.connect(ws); clients.push(client);
    client.send({ type: 'table_chat', text: 'hello' });
    expect((await client.waitFor('error')).error).toContain('hello first');
    client.send({ type: 'hello', clientId: 'unseated-client' });
    await client.waitFor('welcome');
    for (const message of [{ type: 'table_chat', text: 'hello' }, { type: 'typing', state: 'speaking' }]) {
        const since = client.mark(); client.send(message);
        expect((await client.waitFor('error', () => true, since)).error).toContain('Join a session');
    }
    client.send({ type: 'join', sessionId });
    await client.waitFor('table');
    for (const message of [
        { type: 'table_chat', text: '' }, { type: 'table_chat', text: 42 },
        { type: 'say', text: '//   ' }, { type: 'table_chat', text: 'x'.repeat(4001) },
        { type: 'typing', state: 'invalid' },
    ]) {
        const since = client.mark(); client.send(message);
        await client.waitFor('error', () => true, since);
    }
    expect(game.store.listTableChat(sessionId)).toEqual([]);
    expect(llm.calls).toEqual([]);
    client.send({ type: 'typing', state: 'typing' });
    await client.waitFor('presence', p => p.state === 'typing');
    const since = client.mark();
    client.send({ type: 'hello', clientId: 'different-identity' });
    await client.waitFor('welcome', () => true, since);
    client.send({ type: 'table_chat', text: 'I must rejoin first.' });
    expect((await client.waitFor('error', () => true, since)).error).toContain('Join a session');
});

it('persists bounded history across a server restart with no model, and deletes it with the session', async () => {
    const { client } = await seat('aria', ariaId);
    client.send({ type: 'table_chat', text: 'Persist me.' });
    const first = await client.waitFor('table_chat');
    for (let i = 0; i < 205; i++) game.store.saveTableChat(sessionId, { ...first, id: `saved-${i}`, text: `Message ${i}` });
    game.close();
    await new Promise(resolve => server.close(resolve));
    await start(false);
    const { client: reconnected, snapshot } = await seat('aria', ariaId);
    expect(snapshot.tableChat).toHaveLength(200);
    expect(snapshot.tableChat?.[0].text).toBe('Message 5');
    expect(snapshot.tableChat?.at(-1)?.text).toBe('Message 204');
    expect(snapshot.presence).toEqual([]);
    reconnected.send({ type: 'table_chat', text: 'Still chatting without a DM.' });
    await reconnected.waitFor('table_chat');
    expect(reconnected.all('dm_error')).toEqual([]);
    expect(game.store.getSession(sessionId)?.messages).toEqual([]);
    game.store.deleteSession(sessionId);
    expect(game.store.listTableChat(sessionId)).toEqual([]);
});

it('shares presence and snapshots per table, preserving activity in another tab on disconnect', async () => {
    const { client: aria, playerId } = await seat('aria', ariaId);
    const { client: secondTab } = await seat('aria', ariaId);
    const { client: bram } = await seat('Bram');
    const { client: elsewhere } = await seat('Elsewhere', undefined, game.store.createSession(campaignId, 'Elsewhere'));
    aria.send({ type: 'typing', state: 'speaking', speaker: 'Forged', playerId: 'fake' });
    const presence = await bram.waitFor('presence');
    expect(presence).toMatchObject({ playerId, speaker: 'Aria', state: 'speaking' });
    expect(presence.expiresAt - Date.now()).toBeGreaterThan(5000);
    secondTab.send({ type: 'typing', state: 'typing' });
    const { snapshot } = await seat('late');
    expect(snapshot.presence).toMatchObject([{ playerId, state: 'speaking' }]);
    const since = bram.mark(); aria.close();
    await bram.waitFor('presence', p => p.state === 'typing', since);
    secondTab.send({ type: 'table_chat', text: 'Done drafting.' });
    await bram.waitFor('presence', p => p.state === 'idle', since);
    const leaveMark = bram.mark();
    secondTab.send({ type: 'typing', state: 'typing' });
    await bram.waitFor('presence', p => p.state === 'typing', leaveMark);
    secondTab.send({ type: 'leave' });
    await bram.waitFor('presence', p => p.state === 'idle', leaveMark);
    expect(elsewhere.all('presence')).toEqual([]);
    expect(llm.calls).toEqual([]);
});

it('expires inactive presence after six seconds without persisting it', async () => {
    const { client: aria } = await seat('aria', ariaId);
    const { client: bram } = await seat('Bram');
    aria.send({ type: 'typing', state: 'typing' });
    await bram.waitFor('presence', p => p.state === 'typing');
    await bram.waitFor('presence', p => p.state === 'idle', 0, 8000);
    const { snapshot } = await seat('late');
    expect(snapshot.presence).toEqual([]);
    expect(snapshot.tableChat).toEqual([]);
    expect(llm.calls).toEqual([]);
}, 10_000);
