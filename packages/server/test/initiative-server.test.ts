import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { setRandomSource } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient, type Reply } from './helpers';

let dir: string, ws: string, campaignId: string, sessionId: string, ariaId: string, bramId: string;
let game: GameServer, server: Server, restoreDice: () => void;
let llm: ReturnType<typeof scriptedLlm>;
const clients: TestClient[] = [];
const replies: Reply[] = [];

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-initiative-'));
    restoreDice = setRandomSource(() => .999999);
    replies.length = 0;
    llm = scriptedLlm(() => replies.shift() ?? { text: 'The battle begins. Your move.' });
    game = createGameServer({ dataDir: dir, llm: llm.binding, npcBrain: null, images: null, locationPictures: false, combatPictures: false, scenePictures: false });
    const app = express(); app.use('/api', game.router);
    server = createServer(app); game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    ws = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
    campaignId = game.db.createCampaign({ name: 'Ready together' }).id;
    const stats = { str: 14, dex: 10, con: 14, int: 12, wis: 10, cha: 10 };
    ariaId = game.db.createCharacter({ name: 'Aria', class: 'Fighter', stats: { ...stats, dex: 18 } }).id;
    bramId = game.db.createCharacter({ name: 'Bram', class: 'Wizard', stats: { ...stats, dex: 14 } }).id;
    const coraId = game.db.createCharacter({ name: 'Cora', class: 'Fighter', stats }).id;
    for (const id of [ariaId, bramId, coraId]) game.db.addCharacterToCampaign(campaignId, id);
    game.db.saveGameState(campaignId, { combat: null, enemies: [{ id: 'g', name: 'Goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: .25 }] });
    sessionId = game.store.createSession(campaignId, 'Ready together');
});

afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    game.close();
    await new Promise(resolve => server.close(resolve));
    restoreDice();
    rmSync(dir, { recursive: true, force: true });
});

async function seat(clientId: string, characterId?: string, session = sessionId) {
    const client = await TestClient.connect(ws); clients.push(client);
    client.send({ type: 'hello', clientId: `initiative-${clientId}` });
    const { playerId } = await client.waitFor('welcome');
    client.send({ type: 'join', sessionId: session, characterId });
    await client.waitFor('table');
    return { client, playerId };
}

it('waits for both players, shares independent engine rolls, restores readiness on reconnect, and isolates tables', async () => {
    const { client: alice, playerId: alicePlayer } = await seat('alice', ariaId);
    const { client: bob } = await seat('bob', bramId);
    const { client: spectator } = await seat('spectator');
    const { client: elsewhere } = await seat('elsewhere', undefined, game.store.createSession(campaignId, 'Elsewhere'));
    replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Goblin'] } }] });
    alice.send({ type: 'say', text: 'We fight.' });
    const prompt = (await alice.waitFor('initiative', m => !!m.prompt)).prompt!;
    expect(prompt.entries.filter(e => !e.result).map(e => e.name)).toEqual(['Aria', 'Bram']);
    expect(prompt.entries.filter(e => e.result).map(e => e.name)).toEqual(['Cora', 'Goblin']);
    expect(game.db.loadGameState(campaignId).combat).toBeNull();
    expect(llm.calls).toHaveLength(1);
    expect(alice.all('tool_end')).toHaveLength(0);
    expect(elsewhere.all('initiative')).toHaveLength(0);

    // The socket identity owns the roll, even if a client forges another player ID or result.
    spectator.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: ariaId, playerId: alicePlayer, roll: 20 });
    expect((await spectator.waitFor('error')).error).toMatch(/own character/);
    bob.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: ariaId });
    expect((await bob.waitFor('error')).error).toMatch(/own character/);
    bob.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: bramId, roll: 1 });
    const partial = (await alice.waitFor('initiative', m => !!m.prompt?.entries.find(e => e.name === 'Bram')?.result)).prompt!;
    expect(partial.entries.find(e => e.name === 'Bram')?.result).toMatchObject({ roll: 20, modifier: 2, total: 22 });
    expect(partial.entries.find(e => e.name === 'Aria')?.result).toBeUndefined();
    // Changing settings while another player is still rolling must not repaint Bram's completed roll.
    game.db.setCharacterDiceAppearance(bramId, { color: 'ruby', background: 'forest' });
    bob.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: bramId });
    expect(game.db.loadGameState(campaignId).combat).toBeNull();
    expect(llm.calls).toHaveLength(1);

    const since = bob.mark(); alice.close();
    await bob.waitFor('players', m => m.players.some(p => p.id === alicePlayer && !p.online), since);
    const { client: reconnected } = await seat('alice', ariaId);
    const restored = (await reconnected.waitFor('table')).initiative!;
    expect(restored.id).toBe(prompt.id);
    expect(restored.entries.find(e => e.name === 'Bram')?.result).toEqual(partial.entries.find(e => e.name === 'Bram')?.result);
    expect(restored.entries.find(e => e.name === 'Aria')?.result).toBeUndefined();
    reconnected.send({ type: 'roll_initiative', initiativeId: 'stale', characterId: ariaId });
    expect((await reconnected.waitFor('error')).error).toMatch(/finished/);
    reconnected.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: ariaId });
    const ready = (await spectator.waitFor('initiative', m => !!m.prompt?.entries.every(e => e.result))).prompt!;
    expect(ready.entries.find(e => e.name === 'Aria')?.result).toMatchObject({ roll: 20, modifier: 4, total: 24 });
    // The final die is allowed to land before tool results and narration continue.
    expect(reconnected.all('tool_end')).toHaveLength(0);
    const ended = await reconnected.waitFor('tool_end', m => m.name === 'start_combat');
    await reconnected.waitFor('dm_done');
    expect(ended.isError).toBe(false);
    const event = ended.events?.find(e => e.type === 'initiative');
    expect(event?.entries).toEqual(expect.arrayContaining(ready.entries.map(e => ({ ...e.result, diceAppearance: e.diceAppearance }))));
    expect(game.db.loadGameState(campaignId).combat?.initiative[0]).toMatchObject({ id: ariaId, initiative: 24 });
    expect(llm.calls).toHaveLength(2);
    expect(elsewhere.all('initiative')).toHaveLength(0);
    const { client: late } = await seat('late');
    expect((await late.waitFor('table')).initiative).toBeNull();
});

it.each([false, true])('resolves a declared Magic Missile after initiative without another chat message (separate start_combat: %s)', async separateStart => {
    game.db.updateCharacter(bramId, { stats: { str: 14, dex: 20, con: 14, int: 12, wis: 10, cha: 10 } });
    game.db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'goblin_cave', currentLocationId: 'millhaven' });
    const { client: alice } = await seat('alice', ariaId);
    const { client: bob } = await seat('bob', bramId);
    if (separateStart) replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Elder Maren'] } }] });
    replies.push({ toolCalls: [{ name: 'unit_action', args: {
        character_name: 'Bram', action_type: 'cast', detail: 'Magic Missile', spell_level: 1, target: 'Elder Maren',
    } }] }, { text: 'The missiles strike Elder Maren.' });

    bob.send({ type: 'say', text: 'I cast Magic Missile at Elder Maren!' });
    const prompt = (await bob.waitFor('initiative', m => !!m.prompt)).prompt!;
    alice.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: ariaId });
    bob.send({ type: 'roll_initiative', initiativeId: prompt.id, characterId: bramId });

    // Initiative must resume the already-declared spell and request its damage dice.
    const damage = (await bob.waitFor('player_roll', m => !!m.prompt)).prompt!;
    expect(damage.characterId).toBe(bramId);
    expect(game.db.loadGameState(campaignId).combat?.initiative[0].id).toBe(bramId);
    expect(game.db.loadGameState(campaignId).combat?.enemies[0].hp).toBe(6);
    expect(bob.all('dm_done')).toHaveLength(0);
    bob.send({ type: 'roll', rollId: damage.id });

    const ended = await bob.waitFor('tool_end', m => m.name === 'unit_action');
    await bob.waitFor('dm_done');
    expect(ended.isError).toBe(false);
    expect(ended.events?.filter(e => e.type === 'damage')).toEqual([
        expect.objectContaining({ attacker: 'Bram', target: 'Elder Maren', spell: 'Magic Missile', amount: 15 }),
    ]);
    expect(game.db.getSpellState(bramId)?.slots[1].used).toBe(1);
    expect(game.db.loadGameState(campaignId).npcs?.elder_maren?.status).toBe('dead');
    expect(bob.all('dm_done')).toHaveLength(1);
    expect(llm.calls).toHaveLength(separateStart ? 3 : 2);
});

it('cancels a pending roll without starting combat or leaving the DM busy', async () => {
    const { client } = await seat('alice', ariaId);
    replies.push({ toolCalls: [{ name: 'start_combat', args: { enemy_names: ['Goblin'] } }] });
    client.send({ type: 'say', text: 'We fight.' });
    await client.waitFor('initiative', m => !!m.prompt);
    client.send({ type: 'abort' });
    await client.waitFor('initiative', m => m.prompt === null);
    const ended = await client.waitFor('tool_end', m => m.name === 'start_combat');
    expect(ended.isError).toBe(true);
    expect(ended.result).toMatch(/canceled/);
    await client.waitFor('busy', m => !m.busy);
    expect(game.db.loadGameState(campaignId).combat).toBeNull();
    expect(ended.events).toBeUndefined();
});
