import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient } from './helpers';

let dir: string, base: string, wsUrl: string;
let game: GameServer, server: Server;
const clients: TestClient[] = [];

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-lobby-'));
    game = createGameServer({
        dataDir: dir,
        llm: scriptedLlm(() => ({ text: 'Welcome to the table.' })).binding,
        npcBrain: null,
        tts: null,
        images: null,
        locationPictures: false,
        combatPictures: false,
        scenePictures: false,
    });
    const app = express();
    app.use('/api', game.router);
    server = createServer(app);
    game.attachWebSocket(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}/api`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
});

afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    game.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
});

async function api(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as any };
}

async function connectClient(clientId: string) {
    const client = await TestClient.connect(wsUrl);
    clients.push(client);
    client.send({ type: 'hello', clientId });
    const { playerId } = await client.waitFor('welcome');
    return { client, playerId };
}

describe('open active lobby', () => {
    it('reports live table presence on campaign endpoints and broadcasts lobby updates in real time', async () => {
        const campaign = game.db.createCampaign({ name: 'The Goblin Cave' });
        const otherCampaign = game.db.createCampaign({ name: 'Quiet Tavern' });
        const sessionId = game.store.createSession(campaign.id, 'The Goblin Cave');
        const fighter = game.db.createCharacter({ name: 'Poop Man', class: 'Fighter' });
        const rogue = game.db.createCharacter({ name: 'RogueKid', class: 'Rogue' });
        // Rogue is already in another campaign — should still drop right into the live table.
        game.db.addCharacterToCampaign(otherCampaign.id, rogue.id);

        // Unseated phone client watching the lobby screen.
        const watcher = await connectClient('phone-watcher');

        // Initially no live tables.
        const emptyList = await api('GET', '/campaigns');
        expect(emptyList.body.campaigns.find((c: any) => c.id === campaign.id).live).toBeNull();
        const emptyDetail = await api('GET', `/campaigns/${campaign.id}`);
        expect(emptyDetail.body.live).toBeNull();

        // Host sits down at the table.
        const host = await connectClient('host-pc-1');
        const mark1 = watcher.client.mark();
        host.client.send({ type: 'join', sessionId, characterId: fighter.id });
        await host.client.waitFor('table');

        const lobby1 = await watcher.client.waitFor('lobby_update', m => m.campaignId === campaign.id && m.live?.onlineCount === 1, mark1);
        expect(lobby1.live).toMatchObject({
            campaignId: campaign.id,
            sessionId,
            onlineCount: 1,
            players: [{ id: host.playerId, name: 'Poop Man', characterIds: [fighter.id] }],
        });
        await watcher.client.waitFor('campaigns_updated', m => m.campaignId === campaign.id, mark1);

        // REST endpoints reflect live status.
        const listWithOne = await api('GET', '/campaigns');
        expect(listWithOne.body.campaigns.find((c: any) => c.id === campaign.id).live).toMatchObject({
            sessionId,
            onlineCount: 1,
        });
        const detailWithOne = await api('GET', `/campaigns/${campaign.id}`);
        expect(detailWithOne.body.live).toMatchObject({
            sessionId,
            onlineCount: 1,
        });

        // Friend drops in from phone with a character who is also in another campaign.
        const mark2 = watcher.client.mark();
        watcher.client.send({ type: 'join', sessionId, characterId: rogue.id });
        await watcher.client.waitFor('table', () => true, mark2);

        const lobby2 = await host.client.waitFor('lobby_update', m => m.campaignId === campaign.id && m.live?.onlineCount === 2);
        expect(lobby2.live?.players.map(p => p.name).sort()).toEqual(['Poop Man', 'RogueKid']);
        // Rogue remains in both campaigns.
        expect(game.db.getCampaignCharacters(otherCampaign.id).map(c => c.id)).toContain(rogue.id);
        expect(game.db.getCampaignCharacters(campaign.id).map(c => c.id)).toContain(rogue.id);

        // Friend leaves the table → count drops back to 1.
        const mark3 = host.client.mark();
        watcher.client.send({ type: 'leave' });
        const lobby3 = await host.client.waitFor('lobby_update', m => m.campaignId === campaign.id && m.live?.onlineCount === 1, mark3);
        expect(lobby3.live?.players.map(p => p.name)).toEqual(['Poop Man']);

        // Host leaves → table is no longer live.
        const mark4 = watcher.client.mark();
        host.client.send({ type: 'leave' });
        const lobby4 = await watcher.client.waitFor('lobby_update', m => m.campaignId === campaign.id && m.live === null, mark4);
        expect(lobby4.live).toBeNull();
        const afterAllLeft = await api('GET', '/campaigns');
        expect(afterAllLeft.body.campaigns.find((c: any) => c.id === campaign.id).live).toBeNull();
    });

    it('broadcasts campaigns_updated when campaigns are created or modified over REST', async () => {
        const watcher = await connectClient('lobby-listener');
        const mark = watcher.client.mark();
        const created = await api('POST', '/campaigns', { name: 'Fresh Table' });
        expect(created.status).toBe(201);
        const evt = await watcher.client.waitFor('campaigns_updated', m => m.campaignId === created.body.campaign.id, mark);
        expect(evt.campaignId).toBe(created.body.campaign.id);
    });
});
