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

it('recovers WebSocket joins before play and resumes the same conversation without healing', async () => {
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
    expect(next).toBe(sessionId);
    expect(game.store.listSessions(campaign.id)).toHaveLength(1);
    await seat(next, c.id);
    const history = await api('GET', `/sessions/${next}`);
    expect(history.body.transcript.length).toBeGreaterThan(0);
    expect(game.db.getHpCurrent(c.id)).toBe(1);
    expect(game.db.getSpellState(c.id)!.slots[1].used).toBe(1);

    const late = woundedWizard('Late arrival');
    await seat(next, late.id, 'membership-late-client');
    expect(game.db.getHpCurrent(late.id)).toBe(1);
    expect(game.db.getSpellState(late.id)!.slots[1].used).toBe(1);
});

it('opens one campaign conversation even for simultaneous requests, preserving its history', async () => {
    const campaign = game.db.createCampaign({ name: 'Continuous adventure' });
    const opened = await Promise.all(Array.from({ length: 4 }, () => api('POST', `/campaigns/${campaign.id}/sessions`)));
    expect(opened.map(r => r.status).sort()).toEqual([200, 200, 200, 201]);
    const id = opened[0].body.session.id;
    expect(opened.every(r => r.body.session.id === id)).toBe(true);
    const messages = [{ role: 'user' as const, content: 'Remember the silver key.', timestamp: 1 }];
    game.store.saveMessages(id, messages);
    game.store.saveSummary(id, { text: 'We found a silver key.', messagesCovered: 1, createdAt: 1 });
    const resumed = await api('POST', `/campaigns/${campaign.id}/sessions`, { title: 'Attempted new session' });
    expect(resumed.body.session).toMatchObject({ id, title: campaign.name, message_count: 1 });
    expect(game.store.getSession(id)?.messages).toEqual(messages);
    expect(game.store.loadSummary(id)?.text).toBe('We found a silver key.');
    const detail = await api('GET', `/campaigns/${campaign.id}`);
    expect(detail.body.conversation.id).toBe(id);
    expect(detail.body.sessions).toHaveLength(1);
});

it('explicitly starts another campaign while preserving the original story and other party members', async () => {
    for (const [path, input] of [
        ['/campaigns', { name: 'Next adventure' }],
        ['/campaigns/from-template', { templateId: 'goblin_cave' }],
    ] as const) {
        const c = woundedWizard();
        const companion = woundedWizard('Companion');
        const old = game.db.createCampaign({ name: 'Saved adventure' });
        game.db.addCharacterToCampaign(old.id, c.id);
        game.db.addCharacterToCampaign(old.id, companion.id);
        const session = game.store.openCampaignConversation(old.id, old.name).session;
        const messages = [{ role: 'user' as const, content: 'Our story so far.', timestamp: 1 }];
        game.store.saveMessages(session.id, messages);
        const made = await api('POST', path, { ...input, characterId: c.id, leaveCampaignId: old.id });
        expect(made.status).toBe(201);
        expect(game.db.getCampaignCharacters(made.body.campaign.id).map(m => m.id)).toEqual([c.id]);
        expect(game.db.getCampaignCharacters(old.id).map(m => m.id)).toEqual([companion.id]);
        expect(game.store.getSession(session.id)?.messages).toEqual(messages);
    }
});

it('keeps the original party when starting another campaign fails or uses stale membership', async () => {
    const c = woundedWizard();
    const old = game.db.createCampaign({ name: 'Original party' });
    game.db.addCharacterToCampaign(old.id, c.id);
    game.db.setHpCurrent(c.id, 1);
    const before = game.db.listCampaigns();
    const failed = await api('POST', '/campaigns/from-template', { templateId: 'missing', characterId: c.id, leaveCampaignId: old.id });
    expect(failed.status).toBe(404);
    expect(game.db.getCampaignCharacters(old.id).map(m => m.id)).toEqual([c.id]);
    expect(game.db.getHpCurrent(c.id)).toBe(1);
    expect(game.db.listCampaigns()).toEqual(before);
    const stranger = woundedWizard('Other character');
    const stale = await api('POST', '/campaigns', { name: 'New', characterId: stranger.id, leaveCampaignId: old.id });
    expect(stale.status).toBe(409);
    expect(game.db.listCampaigns()).toEqual(before);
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
