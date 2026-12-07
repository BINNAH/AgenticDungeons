import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { resolveCampaignAsset } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import type { CampaignPortrait } from '../src/images/campaign-portraits';
import type { ImageRequest } from '../src/images/comfyui';
import { SessionStore } from '../src/store';
import { TestClient, TINY_PNG } from './helpers';

const generate = vi.fn<(request: ImageRequest) => Promise<Buffer>>();
let game: GameServer;
let server: Server;
let client: TestClient;
let base: string;
let dir: string;
let campaignId: string;

async function request(method: string, path: string, body?: unknown) {
    const response = await fetch(`${base}/api${path}`, { method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as { campaign: { id: string }; portraits: CampaignPortrait[] } };
}
async function profiles(): Promise<CampaignPortrait[]> {
    return (await request('GET', `/campaigns/${campaignId}/portraits`)).body.portraits;
}
async function paint(subject: string, mode: string) {
    const since = client.mark();
    const response = await request('POST', `/campaigns/${campaignId}/portraits`, { subject, mode });
    expect(response.status).toBe(202);
    const done = await client.waitFor('portrait_done', m => m.characterId === `campaign:${campaignId}:${subject}`, since);
    await vi.waitFor(async () => expect((await profiles()).find(p => p.subject === subject)?.generating).toBe(false));
    return done;
}

beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'campaign-portraits-'));
    game = createGameServer({ dataDir: dir, llm: null, images: { name: 'fake', supportsEdit: true, generate },
        portraitSize: 64, locationPictures: false, combatPictures: false, scenePictures: false, arenaBackgrounds: false });
    const app = express(); app.use('/api', game.router);
    server = createServer(app); game.attachWebSocket(server, '/ws');
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    client = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
});
beforeEach(async () => {
    generate.mockReset().mockResolvedValue(TINY_PNG);
    campaignId = (await request('POST', '/campaigns/from-template', { templateId: 'goblin_cave' })).body.campaign.id;
});
afterAll(async () => {
    client?.close(); game?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
});

it('persists per-campaign appearance and visibility, and lists only encountered NPCs', async () => {
    const original = await profiles();
    expect(original.map(p => p.name)).toEqual(['Dungeon Master', 'Elder Maren', 'Brin the Smith']);
    expect((await request('PUT', `/campaigns/${campaignId}/portraits`, {
        subject: 'dm', appearance: 'A silver-haired storyteller in a green cloak', enabled: false,
    })).status).toBe(200);
    expect(new SessionStore(game.db.connection).getCampaignPortraitSettings(campaignId, 'dm'))
        .toEqual({ appearance: 'A silver-haired storyteller in a green cloak', enabled: false });
    const other = (await request('POST', '/campaigns', { name: 'Another adventure' })).body.campaign.id;
    const otherPortraits = (await request('GET', `/campaigns/${other}/portraits`)).body.portraits;
    expect(otherPortraits[0].enabled).toBe(true);
    expect(otherPortraits[0].appearance).toBe(original[0].appearance);
    expect((await request('POST', `/campaigns/${campaignId}/portraits`, { subject: 'npc:unknown', mode: 'full' })).status).toBe(400);
    expect((await request('PUT', `/campaigns/${campaignId}/portraits`, { subject: 'dm', enabled: 'yes' })).status).toBe(400);
});

it('generates twelve portraits, anchors every edit to the base, and preserves it when regenerating expressions', async () => {
    const result = await paint('dm', 'full');
    expect(result.error).toBeUndefined();
    expect(generate).toHaveBeenCalledTimes(12);
    expect(generate.mock.calls[0][0].images).toBeUndefined();
    for (const [call] of generate.mock.calls.slice(1)) {
        expect(call.images).toEqual([TINY_PNG]);
        expect(call.prompt).toContain('Actively change the facial expression, head angle, gaze direction, and upper-body posture');
    }
    const dm = (await profiles())[0];
    expect(dm.portraits).toHaveLength(12);
    const main = dm.portraits.find(p => p.key === 'main')!.url;
    const response = await fetch(`${base}${main}`);
    expect(response.headers.get('content-type')).toContain('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(TINY_PNG);
    generate.mockClear();
    await paint('dm', 'expressions');
    expect(generate).toHaveBeenCalledTimes(11);
    expect((await profiles())[0].portraits.find(p => p.key === 'main')?.url).toBe(main);
    expect(generate.mock.calls.every(([call]) => call.images?.[0].equals(TINY_PNG))).toBe(true);
});

it('uses the existing bundled NPC portrait as the reference', async () => {
    const npc = (await profiles()).find(p => p.name === 'Elder Maren')!;
    const brin = (await profiles()).find(p => p.name === 'Brin the Smith')!;
    expect(npc.portraits).toHaveLength(12);
    expect(brin.portraits).toHaveLength(12);
    const original = npc.portraits[0].url;
    await paint(npc.subject, 'expressions');
    expect(generate).toHaveBeenCalledTimes(11);
    const reference = readFileSync(resolveCampaignAsset('goblin_cave', 'goblin-cave/elder-maren.webp')!);
    expect(generate.mock.calls.every(([call]) => call.images?.[0].equals(reference))).toBe(true);
    const updated = (await profiles()).find(p => p.subject === npc.subject)!;
    expect(updated.portraits).toHaveLength(12);
    expect(updated.portraits.find(p => p.key === 'main')?.url).toBe(original);
    expect(updated.portraits.find(p => p.key === 'happy')?.url).not.toContain('/campaign-assets/');
    // Replacing the base portrait drops the old bundled expressions instead of mixing faces.
    generate.mockClear();
    await paint(npc.subject, 'preview');
    expect((await profiles()).find(p => p.subject === npc.subject)?.portraits.map(p => p.key)).toEqual(['main']);
});

it('keeps the previous portrait on failure, and blocks overlapping edits while generating', async () => {
    await paint('dm', 'preview');
    const original = (await profiles())[0].portraits;
    generate.mockRejectedValueOnce(new Error('Image provider unavailable'));
    expect((await paint('dm', 'preview')).error).toContain('Image provider unavailable');
    expect((await profiles())[0].portraits).toEqual(original);
    let finish!: (value: Buffer) => void;
    generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const since = client.mark();
    expect((await request('POST', `/campaigns/${campaignId}/portraits`, { subject: 'dm', mode: 'preview' })).status).toBe(202);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    try {
        expect((await request('PUT', `/campaigns/${campaignId}/portraits`, { subject: 'dm', appearance: 'Different face' })).status).toBe(400);
        expect((await request('POST', `/campaigns/${campaignId}/portraits`, { subject: 'dm', mode: 'preview' })).status).toBe(400);
    } finally { finish(TINY_PNG); }
    await client.waitFor('portrait_done', m => m.characterId === `campaign:${campaignId}:dm`, since);
});
