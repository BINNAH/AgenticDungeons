import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setRandomSource } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient, type Reply } from './helpers';

let dir: string, ws: string, campaignId: string, sessionId: string, ariaId: string, bramId: string;
let game: GameServer, server: Server, restoreDice: () => void;
let llm: ReturnType<typeof scriptedLlm>;
const dice = vi.fn(() => .999999);
const clients: TestClient[] = [];
const replies: Reply[] = [];

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-player-roll-'));
    dice.mockReset().mockReturnValue(.999999); restoreDice = setRandomSource(dice);
    replies.length = 0;
    llm = scriptedLlm(() => replies.shift() ?? { text: 'You spot tracks in the mud.' });
    game = createGameServer({ dataDir: dir, llm: llm.binding, npcBrain: null, images: null, locationPictures: false, combatPictures: false, scenePictures: false });
    const app = express(); app.use('/api', game.router);
    server = createServer(app); game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    ws = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
    campaignId = game.db.createCampaign({ name: 'Player rolls' }).id;
    const stats = { str: 14, dex: 10, con: 14, int: 12, wis: 14, cha: 10 };
    ariaId = game.db.createCharacter({ name: 'Aria', class: 'Fighter', stats }).id;
    bramId = game.db.createCharacter({ name: 'Bram', class: 'Wizard', stats }).id;
    for (const id of [ariaId, bramId]) game.db.addCharacterToCampaign(campaignId, id);
    sessionId = game.store.createSession(campaignId, 'Player rolls');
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
    client.send({ type: 'hello', clientId: `roll-${clientId}` });
    const { playerId } = await client.waitFor('welcome');
    client.send({ type: 'join', sessionId: session, characterId });
    await client.waitFor('table');
    return { client, playerId };
}

it.each([true, false])('publishes an attack immediately and requests damage only on a hit (hit %s)', async hit => {
    const enemy = { id: 'g', name: 'Goblin', hp: 50, hp_max: 50, ac: 10, attack_bonus: 2, damage: '1d4', cr: .25 };
    game.db.saveGameState(campaignId, { enemies: [enemy], combat: {
        active: true, round: 1, currentTurn: 0, log: [], enemies: [enemy],
        initiative: [{ id: ariaId, name: 'Aria', type: 'pc', initiative: 20 }],
    } });
    dice.mockReturnValue(hit ? .999999 : 0);
    const { client: alice } = await seat('alice', ariaId);
    const { client: spectator } = await seat('spectator');
    replies.push({ toolCalls: [{ name: 'unit_action', args: { character_name: 'Aria', action_type: 'attack', target: 'Goblin' } }] });
    alice.send({ type: 'say', text: 'I attack the goblin.' });
    const attack = (await alice.waitFor('player_roll', m => !!m.prompt)).prompt!;
    expect(attack.dice).toBe('1d20 +4');
    expect(dice).not.toHaveBeenCalled();
    alice.send({ type: 'roll', rollId: attack.id, throw: { seed: 123 } });
    const rolled = await alice.waitFor('player_roll_result');
    expect(rolled).toMatchObject({ prompt: attack, event: { type: 'attack', hit, playerRollId: attack.id }, diceThrow: { seed: 123 } });
    expect(await spectator.waitFor('player_roll_result')).toEqual(rolled);
    if (hit) {
        const damage = (await alice.waitFor('player_roll', m => !!m.prompt?.label.startsWith('Damage'))).prompt!;
        expect(damage.id).not.toBe(attack.id);
        expect(damage.toolCallId).toBe(attack.toolCallId);
        expect(damage.dice).not.toContain('d20');
        expect(dice).toHaveBeenCalledOnce();
        expect(alice.all('tool_end')).toHaveLength(0);
        expect(game.db.loadGameState(campaignId).combat?.enemies[0].hp).toBe(50);
        spectator.send({ type: 'roll', rollId: damage.id });
        expect((await spectator.waitFor('error')).error).toContain('own character');
        alice.close();
        const { client: reconnected } = await seat('alice', ariaId);
        expect(reconnected.all('table')[0].playerRoll).toEqual(damage);
        reconnected.send({ type: 'roll', rollId: attack.id });
        expect((await reconnected.waitFor('error')).error).toContain('finished');
        reconnected.send({ type: 'roll', rollId: damage.id, throw: { seed: 456 } });
        const damaged = await reconnected.waitFor('player_roll_result', m => m.event.type === 'damage');
        expect(damaged).toMatchObject({ prompt: damage, event: { type: 'damage', playerRollId: damage.id }, diceThrow: { seed: 456 } });
        const ended = await reconnected.waitFor('tool_end');
        expect(ended.isError).toBe(false);
        expect(ended.events?.filter(e => e.playerRollId).map(e => e.playerRollId)).toEqual([attack.id, damage.id]);
        await reconnected.waitFor('dm_done');
        expect(dice).toHaveBeenCalledTimes(2);
    } else {
        const ended = await alice.waitFor('tool_end');
        expect(ended.events?.some(e => e.type === 'damage')).toBe(false);
        await alice.waitFor('dm_done');
        expect(alice.all('player_roll').filter(m => m.prompt)).toHaveLength(1);
        expect(dice).toHaveBeenCalledOnce();
    }
});

it('pauses perception for its owner, ignores forged dice, reconnects, and resumes the DM exactly once', async () => {
    const { client: alice, playerId: aliceId } = await seat('alice', ariaId);
    const { client: bob } = await seat('bob', bramId);
    const { client: spectator } = await seat('spectator');
    const { client: elsewhere } = await seat('elsewhere', undefined, game.store.createSession(campaignId, 'Elsewhere'));
    const reason = 'Look for tracks in the mud near the well.';
    replies.push({ toolCalls: [{ name: 'skill_check', args: { character_name: 'Aria', skill: 'perception', dc: 15, reason } }] });
    // The character being checked, not the sender of the DM turn, owns the dice.
    bob.send({ type: 'say', text: 'Does Aria see any tracks?' });
    const prompt = (await alice.waitFor('player_roll', m => !!m.prompt)).prompt!;
    expect(prompt).toMatchObject({ characterId: ariaId, playerId: aliceId, label: 'perception check', dice: '1d20 +4', check: { dc: 15, modifier: 4 }, reason });
    expect((await spectator.waitFor('player_roll', m => !!m.prompt)).prompt?.reason).toBe(reason);
    expect(dice).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(1);
    expect(alice.all('tool_end')).toHaveLength(0);
    expect(elsewhere.all('player_roll')).toHaveLength(0);
    spectator.send({ type: 'roll', rollId: prompt.id, playerId: aliceId, result: 20 });
    expect((await spectator.waitFor('error')).error).toMatch(/own character/);
    bob.send({ type: 'roll', rollId: prompt.id });
    expect((await bob.waitFor('error')).error).toMatch(/own character/);
    alice.close();
    await bob.waitFor('players', m => m.players.some(p => p.id === aliceId && !p.online));
    const { client: reconnected } = await seat('alice', ariaId);
    expect((await reconnected.waitFor('table')).playerRoll).toEqual(prompt);
    reconnected.send({ type: 'roll', rollId: 'stale' });
    expect((await reconnected.waitFor('error')).error).toMatch(/finished/);
    reconnected.send({ type: 'roll', rollId: prompt.id, result: 1 });
    reconnected.send({ type: 'roll', rollId: prompt.id });
    const ended = await reconnected.waitFor('tool_end', m => m.name === 'skill_check');
    expect(ended.result).toContain('d20: 20 +4 = **24**');
    expect(ended.result).toContain(`Attempt: ${reason}`);
    expect(ended.isError).toBe(false);
    await reconnected.waitFor('dm_done');
    expect(dice).toHaveBeenCalledOnce();
    expect(llm.calls).toHaveLength(2);
    const base = ws.replace('ws://', 'http://').replace('/ws', '/api');
    const history = await (await fetch(`${base}/sessions/${sessionId}`)).json() as { transcript: { kind: string; result?: string }[] };
    expect(history.transcript.find(entry => entry.kind === 'tool')?.result).toContain(`Attempt: ${reason}`);
    expect((await seat('late')).client.all('table')[0].playerRoll).toBeNull();
    expect(elsewhere.all('player_roll')).toHaveLength(0);
});

it('cancels a check without rolling and releases the busy turn', async () => {
    const { client } = await seat('alice', ariaId);
    replies.push({ toolCalls: [{ name: 'skill_check', args: { character_name: 'Aria', skill: 'perception', dc: 15 } }] });
    client.send({ type: 'say', text: 'I look around.' });
    await client.waitFor('player_roll', m => !!m.prompt);
    client.send({ type: 'abort' });
    await client.waitFor('player_roll', m => m.prompt === null);
    expect((await client.waitFor('tool_end')).isError).toBe(true);
    await client.waitFor('busy', m => !m.busy);
    expect(dice).not.toHaveBeenCalled();
});

it('rolls for an absent character without blocking the table', async () => {
    const { client } = await seat('bob', bramId);
    replies.push({ toolCalls: [{ name: 'skill_check', args: { character_name: 'Aria', skill: 'perception', dc: 15 } }] });
    client.send({ type: 'say', text: 'Can Aria spot the trail?' });
    expect((await client.waitFor('tool_end')).result).toContain('**PASS**');
    await client.waitFor('dm_done');
    expect(client.all('player_roll')).toHaveLength(0);
    expect(dice).toHaveBeenCalledOnce();
});

it('saves styles through REST and broadcasts the same roll appearance to players, spectators, and history', async () => {
    const { client: alice } = await seat('alice', ariaId);
    const { client: spectator } = await seat('spectator');
    const base = ws.replace('ws://', 'http://').replace('/ws', '/api');
    const appearance = { color: 'amethyst', background: 'arcane' };
    const save = (body: unknown) => fetch(`${base}/characters/${ariaId}/dice-appearance`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await save({ color: 'invalid', background: 'arcane' })).status).toBe(400);
    expect(game.db.getCharacter(ariaId)?.dice_appearance).toBeNull();
    const response = await save(appearance);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ character: { dice_appearance: appearance } });
    expect((await spectator.waitFor('character_updated', m => m.character.id === ariaId)).character.dice_appearance).toEqual(appearance);
    replies.push({ toolCalls: [{ name: 'skill_check', args: { character_name: 'Aria', skill: 'perception', dc: 15 } }] });
    alice.send({ type: 'say', text: 'I look around.' });
    const prompt = (await alice.waitFor('player_roll', m => !!m.prompt)).prompt!;
    alice.send({ type: 'roll', rollId: prompt.id });
    const ownerRoll = await alice.waitFor('tool_end');
    const viewerRoll = await spectator.waitFor('tool_end');
    expect(ownerRoll.diceAppearance).toEqual(appearance);
    expect(viewerRoll).toEqual(ownerRoll);
    await alice.waitFor('dm_done');
    await save({ color: 'ruby', background: 'forest' });
    const history = await (await fetch(`${base}/sessions/${sessionId}`)).json() as { transcript: { kind: string }[] };
    expect(history.transcript.find(entry => entry.kind === 'tool')).toMatchObject({ details: { diceAppearance: appearance } });
    const character = await (await fetch(`${base}/characters/${ariaId}`)).json();
    expect(character).toMatchObject({ character: { dice_appearance: { color: 'ruby', background: 'forest' } } });
});

it('records the player throw angle, power, and seed on tool_end and saved history, and generates one for absent rolls', async () => {
    const { client: alice } = await seat('alice', ariaId);
    const { client: spectator } = await seat('spectator');
    const base = ws.replace('ws://', 'http://').replace('/ws', '/api');
    const playerThrow = {
        seed: 987654321,
        gesture: { origin: { x: 0.2, y: 0.85 }, direction: { x: 0.6, y: -0.8 }, power: 0.88, spin: 0.42 },
    };
    replies.push({ toolCalls: [{ name: 'skill_check', args: { character_name: 'Aria', skill: 'persuasion', dc: 17 } }] });
    alice.send({ type: 'say', text: 'I haggle with Elder Maren.' });
    const prompt = (await alice.waitFor('player_roll', m => !!m.prompt)).prompt!;
    alice.send({ type: 'roll', rollId: prompt.id, throw: { ...playerThrow, forged: 20 } });
    const ownerRoll = await alice.waitFor('tool_end');
    const viewerRoll = await spectator.waitFor('tool_end');
    expect(ownerRoll.diceThrow).toEqual(playerThrow);
    expect(viewerRoll.diceThrow).toEqual(playerThrow);
    await alice.waitFor('dm_done');

    const history = await (await fetch(`${base}/sessions/${sessionId}`)).json() as { transcript: { kind: string; details?: { diceThrow?: unknown } }[] };
    expect(history.transcript.find(entry => entry.kind === 'tool')?.details?.diceThrow).toEqual(playerThrow);
});
