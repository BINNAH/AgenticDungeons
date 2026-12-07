import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setRandomSource } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import type { ImageProvider } from '../src/images/comfyui';
import type { ArenaBackground, CombatPicture } from '../src/protocol';
import type { TranscriptEntry } from '../src/prompt';
import { scriptedLlm, TestClient, TINY_PNG, type Reply } from './helpers';

let dir: string;
let game: GameServer;
let server: Server;
let base: string;
let ws: string;
let restoreDice: () => void;
const clients: TestClient[] = [];
const replies: Reply[] = [];

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-combat-server-'));
    restoreDice = setRandomSource(() => 0.999999);
    replies.length = 0;
});
afterEach(async () => {
    await stop();
    restoreDice();
    rmSync(dir, { recursive: true, force: true });
});

async function start(images: ImageProvider | null, combatPictures = true): Promise<void> {
    const llm = scriptedLlm(ctx => ctx.systemPrompt?.includes('empty environment')
        ? { text: 'An empty forest trail with mossy roots and tall trees.' }
        : replies.shift() ?? { text: 'Your move.' });
    game = createGameServer({ dataDir: dir, llm: llm.binding, npcBrain: null, images, combatPictures, locationPictures: false, mountPath: '/game-api' });
    const app = express();
    app.use('/game-api', game.router);
    server = createServer(app);
    game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    ws = `ws://127.0.0.1:${port}/ws`;
}

async function stop(): Promise<void> {
    for (const client of clients.splice(0)) client.close();
    if (server?.listening) {
        game.close();
        await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
}

function setup() {
    const campaign = game.db.createCampaign({ name: 'Illustrated fight', dm_notes: 'SECRET hidden ambush' });
    const pc = game.db.createCharacter({ name: 'Aria', class: 'Fighter', appearance: 'copper braid, green eyes', stats: { str: 20, dex: 20, con: 16, int: 10, wis: 10, cha: 10 } });
    game.db.addCharacterToCampaign(campaign.id, pc.id);
    game.db.saveGameState(campaign.id, { combat: null, enemies: [{ id: 'goblin', name: 'Goblin', hp: 1, hp_max: 1, ac: 10, attack_bonus: 0, damage: '1d4', cr: 0.25 }] });
    return { campaignId: campaign.id, characterId: pc.id, sessionId: game.store.createSession(campaign.id, 'The fight') };
}

async function joinTable(sessionId: string, characterId?: string): Promise<TestClient> {
    const client = await TestClient.connect(ws);
    clients.push(client);
    client.send({ type: 'hello', clientId: `combat-viewer-${clients.length}` });
    await client.waitFor('welcome');
    client.send({ type: 'join', sessionId, characterId });
    await client.waitFor('table');
    return client;
}

it('paints without holding the turn, broadcasts only to its table, and keeps the art through reload and restart', async () => {
    let finish!: (png: Buffer) => void;
    let delayed = true;
    const images = { name: 'fake', generate: vi.fn(async () => delayed ? await new Promise<Buffer>(resolve => { finish = resolve; }) : TINY_PNG) };
    await start(images);
    const { campaignId, sessionId, characterId } = setup();
    const player = await joinTable(sessionId, characterId);
    const observer = await joinTable(sessionId);
    const elsewhere = await joinTable(game.store.createSession(campaignId, 'Another table'));

    replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Goblin'] } }] });
    player.send({ type: 'say', text: 'We fight!' });
    const ready = (await player.waitFor('initiative', m => !!m.prompt)).prompt!;
    player.send({ type: 'roll_initiative', initiativeId: ready.id, characterId });
    const started = await player.waitFor('tool_end', m => m.name === 'start_combat');
    await player.waitFor('dm_done');
    await player.waitFor('busy', m => !m.busy);
    expect((await player.waitFor('combat_picture')).picture).toMatchObject({ toolCallId: started.id, kind: 'opening', status: 'pending' });
    expect(player.all('combat_picture').some(m => m.picture.status === 'ready')).toBe(false);
    await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
    delayed = false;
    finish(TINY_PNG);
    const painted = await observer.waitFor('combat_picture', m => m.picture.status === 'ready');
    expect(painted.sessionId).toBe(sessionId);
    expect(elsewhere.all('combat_picture')).toHaveLength(0);
    const png = await fetch(`${base}${painted.picture.url}`);
    expect(png.headers.get('content-type')).toMatch(/image\/png/);
    expect(png.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await png.arrayBuffer())).toEqual(TINY_PNG);

    const since = player.mark();
    replies.push({ toolCalls: [{ name: 'unit_action', args: { character_name: 'Aria', action_type: 'attack', target: 'Goblin' } }] });
    player.send({ type: 'say', text: 'I strike the goblin.' });
    const roll = (await player.waitFor('player_roll', m => !!m.prompt, since)).prompt!;
    player.send({ type: 'roll', rollId: roll.id });
    const damage = (await player.waitFor('player_roll', m => !!m.prompt?.label.startsWith('Damage'), since)).prompt!;
    player.send({ type: 'roll', rollId: damage.id });
    const hit = await player.waitFor('tool_end', m => m.name === 'unit_action', since);
    const highlight = await player.waitFor('combat_picture', m => m.picture.kind === 'finisher' && m.picture.status === 'ready', since);
    await player.waitFor('dm_done', () => true, since);
    expect(highlight.picture.toolCallId).toBe(hit.id);
    expect(game.db.loadGameState(campaignId).combat?.active).toBe(false);
    expect(images.generate).toHaveBeenCalledTimes(2);

    const history = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as { combatPictures: CombatPicture[]; transcript: TranscriptEntry[] };
    expect(history.combatPictures).toEqual([painted.picture, highlight.picture]);
    expect(history.transcript.filter(e => e.kind === 'tool').map(e => e.toolCallId)).toEqual([started.id, hit.id]);
    const reconnected = await joinTable(sessionId);
    expect((await reconnected.waitFor('table')).combatPictures).toEqual(history.combatPictures);
    expect(images.generate).toHaveBeenCalledTimes(2);
    expect((await fetch(`${base}/game-api/combat-pictures/..%2Fgame.db`)).status).toBe(404);

    // Existing pictures still work when generation is disabled after a restart.
    await stop();
    await start(null);
    const restored = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as typeof history;
    expect(restored.combatPictures).toEqual(history.combatPictures);
    expect((await fetch(`${base}${highlight.picture.url}`)).status).toBe(200);
});

it('pins an empty arena to its opening, streams it after the turn, and restores it without generation', async () => {
    let finish!: (png: Buffer) => void;
    const images = { name: 'fake', generate: vi.fn(() => new Promise<Buffer>(resolve => { finish = resolve; })) };
    await start(images, false);
    const { campaignId, sessionId, characterId } = setup();
    game.db.saveGameState(campaignId, { ...game.db.loadGameState(campaignId), templateId: 'goblin_cave', currentLocationId: 'forest_trail' });
    const player = await joinTable(sessionId, characterId);
    const observer = await joinTable(sessionId);
    const elsewhere = await joinTable(game.store.createSession(campaignId, 'Elsewhere'));
    replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Goblin'] } }] });
    player.send({ type: 'say', text: 'We fight!' });
    const ready = (await player.waitFor('initiative', m => !!m.prompt)).prompt!;
    player.send({ type: 'roll_initiative', initiativeId: ready.id, characterId });
    const started = await player.waitFor('tool_end', m => m.name === 'start_combat');
    await player.waitFor('dm_done');
    expect((await player.waitFor('arena_background')).background).toMatchObject({ toolCallId: started.id, status: 'pending' });
    await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
    finish(TINY_PNG);
    const painted = (await observer.waitFor('arena_background', m => m.background.status === 'ready')).background;
    expect(painted.location).toBe('Forest Trail');
    expect(elsewhere.all('arena_background')).toHaveLength(0);
    const png = await fetch(`${base}${painted.url}`);
    expect(png.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await png.arrayBuffer())).toEqual(TINY_PNG);
    expect((await fetch(`${base}/game-api/arena-backgrounds/..%2Fgame.db`)).status).toBe(404);
    const reconnected = await joinTable(sessionId);
    expect((await reconnected.waitFor('table')).arenaBackgrounds).toEqual([painted]);
    await stop();
    await start(null);
    const restored = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as { arenaBackgrounds: ArenaBackground[] };
    expect(restored.arenaBackgrounds).toEqual([painted]);
    expect((await fetch(`${base}${painted.url}`)).status).toBe(200);
});

it('adds a backdrop to an existing active encounter after enabling generation and reconnecting', async () => {
    await start(null, false);
    const { campaignId, sessionId, characterId } = setup();
    game.db.saveGameState(campaignId, { ...game.db.loadGameState(campaignId), templateId: 'goblin_cave', currentLocationId: 'forest_trail' });
    const player = await joinTable(sessionId, characterId);
    replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Goblin'] } }] });
    player.send({ type: 'say', text: 'We fight!' });
    const ready = (await player.waitFor('initiative', m => !!m.prompt)).prompt!;
    player.send({ type: 'roll_initiative', initiativeId: ready.id, characterId });
    const started = await player.waitFor('tool_end', m => m.name === 'start_combat');
    await player.waitFor('dm_done');
    const state = game.db.loadGameState(campaignId);
    await stop();
    const images = { name: 'fake', generate: vi.fn(async () => TINY_PNG) };
    await start(images, false);
    const reconnected = await joinTable(sessionId, characterId);
    expect((await reconnected.waitFor('arena_background', m => m.background.status === 'ready')).background)
        .toMatchObject({ toolCallId: started.id, location: 'Forest Trail' });
    expect(game.db.loadGameState(campaignId)).toEqual(state);
    expect(images.generate).toHaveBeenCalledOnce();
});

it('keeps combat working with images disabled', async () => {
    const images = { name: 'fake', generate: vi.fn(async () => TINY_PNG) };
    await start(images, false);
    const { sessionId, characterId } = setup();
    const player = await joinTable(sessionId, characterId);
    replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Goblin'] } }] });
    player.send({ type: 'say', text: 'We fight!' });
    const ready = (await player.waitFor('initiative', m => !!m.prompt)).prompt!;
    player.send({ type: 'roll_initiative', initiativeId: ready.id, characterId });
    expect((await player.waitFor('tool_end')).events).toContainEqual({ type: 'combat_start', round: 1 });
    await player.waitFor('dm_done');
    expect(images.generate).not.toHaveBeenCalled();
    expect(player.all('combat_picture')).toHaveLength(0);
});
