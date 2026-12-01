import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient } from './helpers';

let dir: string, base: string, ws: string;
let game: GameServer, server: Server;
const clients: TestClient[] = [];

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-membership-'));
    game = createGameServer({ dataDir: dir, llm: scriptedLlm(() => ({ text: 'The adventure begins.' })).binding,
        npcBrain: null, tts: null, images: null, locationPictures: false, combatPictures: false, scenePictures: false });
    const app = express();
    app.use('/api', game.router);
    server = createServer(app);
    game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}/api`;
    ws = `ws://127.0.0.1:${port}/ws`;
});

afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    game.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
});

async function api(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
}

function woundedWizard(name = 'Wizard') {
    const c = game.db.createCharacter({ name, class: 'Wizard' });
    game.db.setHpCurrent(c.id, 1);
    game.db.useSpellSlot(c.id, 1);
    return c;
}

async function seat(sessionId: string, characterId: string, clientId = 'membership-client') {
    const client = await TestClient.connect(ws);
    clients.push(client);
    client.send({ type: 'hello', clientId });
    const { playerId } = await client.waitFor('welcome');
    client.send({ type: 'join', sessionId, characterId });
    const table = await client.waitFor('table');
    return { client, playerId, table };
}

it('recovers characters through REST and creates their campaign atomically', async () => {
    for (const [path, input] of [
        ['/campaigns', { name: 'Freeform' }],
        ['/campaigns/from-template', { templateId: 'goblin_cave' }],
    ] as const) {
        const c = woundedWizard();
        const made = await api('POST', path, { ...input, characterId: c.id });
        expect(made.status).toBe(201);
        expect(game.db.getHpCurrent(c.id)).toBe(c.hp_max);
        expect(game.db.getSpellState(c.id)!.slots[1].used).toBe(0);
        expect(game.db.getCampaignCharacters(made.body.campaign.id).map(m => m.id)).toEqual([c.id]);
        game.db.setHpCurrent(c.id, 1);
        const before = game.db.listCampaigns();
        const rejected = await api('POST', path, { ...input, characterId: c.id });
        expect(rejected.status).toBe(409);
        expect(rejected.body.error).toMatch(/already in.*Leave/);
        expect(game.db.listCampaigns()).toEqual(before);
        expect(game.db.getHpCurrent(c.id)).toBe(1);
    }
});

it('reports REST conflicts, permits leaving, and never heals a repeated membership', async () => {
    const c = woundedWizard();
    const a = game.db.createCampaign({ name: 'Original campaign' });
    const b = game.db.createCampaign({ name: 'Next campaign' });
    const added = await api('POST', `/campaigns/${a.id}/characters`, { characterId: c.id });
    expect(added.status).toBe(200);
    expect(added.body.characters).toEqual([expect.objectContaining({ id: c.id, auto_combat: true, player: null })]);
    expect(game.db.getHpCurrent(c.id)).toBe(c.hp_max);
    // A repeated Add must preserve a manually changed control setting.
    await api('PUT', `/campaigns/${a.id}/characters/${c.id}/ally`, { enabled: false });
    const repeated = await api('POST', `/campaigns/${a.id}/characters`, { characterId: c.id });
    expect(repeated.body.characters[0].auto_combat).toBe(false);
    game.db.setHpCurrent(c.id, 1);
    const rejected = await api('POST', `/campaigns/${b.id}/characters`, { characterId: c.id });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error).toContain('Original campaign');
    expect(game.db.getHpCurrent(c.id)).toBe(1);
    expect((await api('DELETE', `/campaigns/${a.id}/characters/${c.id}`)).body.characters).toEqual([]);
    const readded = await api('POST', `/campaigns/${a.id}/characters`, { characterId: c.id });
    expect(readded.body.characters[0].auto_combat).toBe(true);
    expect(game.db.getHpCurrent(c.id)).toBe(1);
    await api('DELETE', `/campaigns/${a.id}`);
    expect((await api('POST', `/campaigns/${b.id}/characters`, { characterId: c.id })).status).toBe(200);
    expect(game.db.getHpCurrent(c.id)).toBe(c.hp_max);
});

it('recovers WebSocket joins before play and preserves resources across turns, reconnects, and later sessions', async () => {
    const c = woundedWizard();
    const campaign = game.db.createCampaign({ name: 'Socket adventure' });
    const sessionId = game.store.createSession(campaign.id, 'Opening');
    const { client } = await seat(sessionId, c.id);
    expect(game.db.getHpCurrent(c.id)).toBe(c.hp_max);
    expect(game.db.getSpellState(c.id)!.slots[1].used).toBe(0);
    expect(client.all('character_updated').some(m => m.character.id === c.id && m.character.hp_current === c.hp_max)).toBe(true);
    client.send({ type: 'say', text: 'We enter the tavern.' });
    await client.waitFor('busy', m => !m.busy);
    game.db.setHpCurrent(c.id, 1);
    game.db.useSpellSlot(c.id, 1);
    await seat(sessionId, c.id);
    const next = (await api('POST', `/campaigns/${campaign.id}/sessions`)).body.session.id;
    await seat(next, c.id, 'membership-next-session');
    expect(game.db.getHpCurrent(c.id)).toBe(1);
    expect(game.db.getSpellState(c.id)!.slots[1].used).toBe(1);

    const late = woundedWizard('Late arrival');
    await seat(next, late.id, 'membership-late-client');
    expect(game.db.getHpCurrent(late.id)).toBe(1);
    expect(game.db.getSpellState(late.id)!.slots[1].used).toBe(1);
});

it('rejects cross-campaign WebSocket joins and drops stale claims after a party move', async () => {
    const c = woundedWizard();
    const a = game.db.createCampaign({ name: 'Original party' });
    const b = game.db.createCampaign({ name: 'Other party' });
    const sessionA = game.store.createSession(a.id, 'Original table');
    const sessionB = game.store.createSession(b.id, 'Other table');
    const original = await seat(sessionA, c.id);
    game.db.setHpCurrent(c.id, 1);
    const refused = await seat(sessionB, c.id, 'membership-other-client');
    expect((await refused.client.waitFor('error')).error).toMatch(/already in "Original party".*Leave/);
    expect(refused.table.players.find(p => p.id === refused.playerId)?.characterIds).toEqual([]);
    expect(game.db.getCampaignCharacters(b.id)).toEqual([]);
    expect(game.db.getHpCurrent(c.id)).toBe(1);

    await api('DELETE', `/campaigns/${a.id}/characters/${c.id}`);
    await api('POST', `/campaigns/${b.id}/characters`, { characterId: c.id });
    const since = original.client.mark();
    original.client.send({ type: 'join', sessionId: sessionA });
    const table = await original.client.waitFor('table', () => true, since);
    expect(table.players.find(p => p.id === original.playerId)?.characterIds).toEqual([]);
    original.client.send({ type: 'claim', characterId: c.id });
    expect((await original.client.waitFor('error', () => true, since)).error).toContain('not in this campaign');

    // A former seat must not reclaim the character when they later return.
    await api('DELETE', `/campaigns/${b.id}/characters/${c.id}`);
    await api('POST', `/campaigns/${a.id}/characters`, { characterId: c.id });
    const returning = await seat(sessionA, c.id, 'membership-new-player');
    expect(returning.table.players.find(p => p.id === returning.playerId)?.characterIds).toEqual([c.id]);
    expect(returning.table.players.find(p => p.id === original.playerId)?.characterIds).toEqual([]);
});
