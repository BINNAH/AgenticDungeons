import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import type { ImageProvider, ImageRequest } from '../src/images/comfyui';
import type { ScenePicture } from '../src/protocol';
import type { TranscriptEntry } from '../src/prompt';
import { scriptedLlm, TestClient, TINY_PNG, type Reply } from './helpers';

let dir: string;
let game: GameServer;
let server: Server;
let base: string;
let ws: string;
let llm: ReturnType<typeof scriptedLlm>;
const clients: TestClient[] = [];
const replies: Reply[] = [];
let momentReplies: Reply[] = [];

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-scene-server-'));
    replies.length = 0;
    momentReplies = [];
});

afterEach(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
});

async function start(images: ImageProvider | null, scenePictures = true): Promise<void> {
    llm = scriptedLlm(ctx => {
        if (ctx.systemPrompt?.includes('art director')) {
            const text = ctx.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
            const look = text.match(/copper braid, green eyes/)?.[0] ?? 'adventurer';
            return { text: `A painterly fantasy scene featuring ${look} in dramatic lighting.` };
        }
        if (ctx.systemPrompt?.includes('visual moment director')) {
            return momentReplies.shift() ?? { text: '{"illustrate": false}' };
        }
        return replies.shift() ?? { text: 'The room falls silent.' };
    });
    game = createGameServer({
        dataDir: dir,
        llm: llm.binding,
        npcBrain: null,
        images,
        scenePictures,
        combatPictures: false,
        locationPictures: false,
        mountPath: '/game-api',
    });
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
    const campaign = game.db.createCampaign({ name: 'Custom Art Campaign', dm_notes: 'SECRET dungeon key' });
    const pc = game.db.createCharacter({ name: 'Aria', class: 'Fighter', appearance: 'copper braid, green eyes' });
    game.db.addCharacterToCampaign(campaign.id, pc.id);
    return { campaignId: campaign.id, characterId: pc.id, sessionId: game.store.createSession(campaign.id, 'Session 1') };
}

async function joinTable(sessionId: string, characterId?: string): Promise<TestClient> {
    const client = await TestClient.connect(ws);
    clients.push(client);
    client.send({ type: 'hello', clientId: `scene-viewer-${clients.length}` });
    await client.waitFor('welcome');
    client.send({ type: 'join', sessionId, characterId });
    await client.waitFor('table');
    return client;
}

it('queues generate_image without blocking the turn, enforces 1 per turn, broadcasts to the right table, and survives reload & restart', async () => {
    let finish!: (png: Buffer) => void;
    let delayed = true;
    const images = {
        name: 'fake',
        generate: vi.fn(async (_req: ImageRequest) => delayed ? await new Promise<Buffer>(resolve => { finish = resolve; }) : TINY_PNG),
    };
    await start(images);
    const { campaignId, sessionId, characterId } = setup();
    const player = await joinTable(sessionId, characterId);
    const observer = await joinTable(sessionId);
    const elsewhere = await joinTable(game.store.createSession(campaignId, 'Another table'));

    // Same turn: DM tries to paint twice; the second call must be refused by the 1-per-turn gate.
    replies.push(
        {
            toolCalls: [
                {
                    name: 'generate_image',
                    args: {
                        caption: 'The Obsidian Key',
                        description: 'Aria inspects an obsidian key glowing faintly on a stone pedestal.',
                        characters: ['Aria'],
                    },
                },
                {
                    name: 'generate_image',
                    args: {
                        caption: 'Second Picture Same Turn',
                        description: 'Another angle of the same room.',
                    },
                },
            ],
        },
        { text: 'Cold violet light spills from the key.' },
    );

    player.send({ type: 'say', text: 'I examine the pedestal.' });
    const firstTool = await player.waitFor('tool_end', m => m.name === 'generate_image');
    const secondTool = await player.waitFor('tool_end', m => m.name === 'generate_image' && m.id !== firstTool.id);
    await player.waitFor('dm_done');
    await player.waitFor('busy', m => !m.busy);

    expect(llm.calls[0].tools?.some(t => t.name === 'generate_image')).toBe(true);
    expect(llm.calls[0].systemPrompt).toContain('## Images');
    expect(firstTool.result).toContain('Painting "The Obsidian Key"');
    expect(secondTool.result).toContain('limit: 1 per turn');

    // Pending picture arrived before the provider finished, and DM turn did not block on ComfyUI.
    expect((await player.waitFor('scene_picture')).picture).toMatchObject({
        toolCallId: firstTool.id,
        caption: 'The Obsidian Key',
        status: 'pending',
        url: null,
    });
    expect(player.all('scene_picture').some(m => m.picture.status === 'ready')).toBe(false);

    await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
    expect(images.generate.mock.calls[0][0].prompt).toContain('copper braid, green eyes');
    expect(images.generate.mock.calls[0][0].prompt).not.toContain('SECRET');

    delayed = false;
    finish(TINY_PNG);
    const painted = await observer.waitFor('scene_picture', m => m.picture.status === 'ready');
    expect(painted.sessionId).toBe(sessionId);
    expect(elsewhere.all('scene_picture')).toHaveLength(0);

    const png = await fetch(`${base}${painted.picture.url}`);
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toMatch(/image\/png/);
    expect(png.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await png.arrayBuffer())).toEqual(TINY_PNG);
    expect((await fetch(`${base}/game-api/scene-pictures/..%2Fgame.db`)).status).toBe(404);

    // Next turn resets the 1-per-turn gate so the DM can paint again.
    const since = player.mark();
    replies.push(
        {
            toolCalls: [{
                name: 'generate_image',
                args: {
                    caption: 'The Hidden Door',
                    description: 'Stone blocks slide apart revealing a torchlit stairwell.',
                },
            }],
        },
        { text: 'The wall grinds open.' },
    );
    player.send({ type: 'say', text: 'I turn the key in the slot.' });
    const nextTool = await player.waitFor('tool_end', m => m.name === 'generate_image', since);
    const nextPainted = await player.waitFor('scene_picture', m => m.picture.toolCallId === nextTool.id && m.picture.status === 'ready', since);
    await player.waitFor('dm_done', () => true, since);
    expect(images.generate).toHaveBeenCalledTimes(2);

    // Persists through REST reload, WS reconnect, and server restart with images disabled.
    const history = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as { scenePictures: ScenePicture[]; transcript: TranscriptEntry[] };
    expect(history.scenePictures).toEqual([painted.picture, nextPainted.picture]);
    expect(history.transcript.filter(e => e.kind === 'tool').filter(e => e.name === 'generate_image').map(e => e.toolCallId))
        .toEqual([firstTool.id, secondTool.id, nextTool.id]);

    const reconnected = await joinTable(sessionId);
    expect((await reconnected.waitFor('table')).scenePictures).toEqual(history.scenePictures);
    expect(images.generate).toHaveBeenCalledTimes(2);

    await stop();
    await start(null);
    const restored = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as typeof history;
    expect(restored.scenePictures).toEqual(history.scenePictures);
    expect((await fetch(`${base}${nextPainted.picture.url}`)).status).toBe(200);
});

it('omits generate_image when scenePictures is disabled or images are unconfigured', async () => {
    for (const [images, enabled] of [[{ name: 'fake', generate: vi.fn(async () => TINY_PNG) }, false], [null, true]] as const) {
        await start(images, enabled);
        const { sessionId, characterId } = setup();
        const player = await joinTable(sessionId, characterId);
        replies.push({ text: 'You see a quiet village.' });
        player.send({ type: 'say', text: 'I look around.' });
        await player.waitFor('dm_done');
        expect(llm.calls[0].tools?.some(t => t.name === 'generate_image')).toBe(false);
        expect(llm.calls[0].systemPrompt).not.toContain('## Images');
        await stop();
    }
});

it('broadcasts and persists the failure error and surfaces [SYSTEM ERROR] to the DM when generate_image fails quickly', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const images = {
        name: 'fake',
        generate: vi.fn(async () => { throw new Error("Can't reach ComfyUI at http://127.0.0.1:8188"); }),
    };
    await start(images);
    const { sessionId, characterId } = setup();
    const player = await joinTable(sessionId, characterId);

    replies.push(
        {
            toolCalls: [{
                name: 'generate_image',
                args: { caption: 'The Village Well', description: 'A stone well in a muddy village square.' },
            }],
        },
        { text: 'OH SHIT OH NO, ComfyUI is dead lmao! Anyway, you gaze down into the well.' },
    );
    player.send({ type: 'say', text: 'Show me the well.' });

    const tool = await player.waitFor('tool_end', m => m.name === 'generate_image');
    const failed = await player.waitFor('scene_picture', m => m.picture.status === 'failed');
    await player.waitFor('dm_done');
    expect(tool.isError).toBe(false);
    expect(tool.result).toContain('[SYSTEM ERROR] Couldn\'t paint "The Village Well"');
    expect(tool.result).toContain("Can't reach ComfyUI at http://127.0.0.1:8188");
    expect(failed.picture).toMatchObject({
        caption: 'The Village Well',
        status: 'failed',
        url: null,
        error: "Can't reach ComfyUI at http://127.0.0.1:8188",
    });

    const history = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as { scenePictures: ScenePicture[] };
    expect(history.scenePictures).toEqual([failed.picture]);

    // Next turn: the already-reported fast failure must NOT be duplicated into <game-state>,
    // and calling generate_image during backoff surfaces [SYSTEM ERROR] with the underlying reason.
    const since = player.mark();
    replies.push(
        {
            toolCalls: [{
                name: 'generate_image',
                args: { caption: 'Try Again', description: 'Another shot of the well.' },
            }],
        },
        { text: 'Still broken lol!' },
    );
    player.send({ type: 'say', text: 'Try painting again.' });
    const backoffTool = await player.waitFor('tool_end', m => m.name === 'generate_image', since);
    await player.waitFor('dm_done', () => true, since);

    const dmCalls = llm.calls.filter(c => c.tools?.some(t => t.name === 'generate_image'));
    const nextUserMsg = dmCalls[2].messages.filter(m => m.role === 'user').at(-1);
    const nextUserText = typeof nextUserMsg?.content === 'string'
        ? nextUserMsg.content
        : nextUserMsg?.content.map(c => (c.type === 'text' ? c.text : '')).join('') ?? '';
    expect(nextUserText).not.toContain('Recent system errors:');
    expect(backoffTool.result).toContain('[SYSTEM ERROR]');
    expect(backoffTool.result).toContain("Can't reach ComfyUI at http://127.0.0.1:8188");
});

it('surfaces late background scene_picture failures in <game-state> on the next DM turn once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let rejectRender!: (err: Error) => void;
    const images = {
        name: 'fake',
        generate: vi.fn(() => new Promise<Buffer>((_resolve, reject) => { rejectRender = reject; })),
    };
    await start(images);
    const { sessionId, characterId } = setup();
    const player = await joinTable(sessionId, characterId);

    replies.push(
        {
            toolCalls: [{
                name: 'generate_image',
                args: { caption: 'Delayed Painting', description: 'A misty crossroads at dusk.' },
            }],
        },
        { text: 'You reach the crossroads.' },
    );
    player.send({ type: 'say', text: 'Paint the crossroads.' });
    const firstTool = await player.waitFor('tool_end', m => m.name === 'generate_image');
    await player.waitFor('dm_done');
    expect(firstTool.result).toContain('Painting "Delayed Painting"');

    // Now the render dies after the DM already finished talking.
    rejectRender(new Error('ComfyUI crashed mid-render (OOM)'));
    await player.waitFor('scene_picture', m => m.picture.status === 'failed');

    // Next turn sees the late failure in <game-state>, and the turn after that does not repeat it.
    for (const [text, expectError] of [['Where is the picture?', true], ['Okay, onwards.', false]] as const) {
        const since = player.mark();
        const dmCountBefore = llm.calls.filter(c => c.tools?.some(t => t.name === 'generate_image')).length;
        replies.push({ text: 'Got it.' });
        player.send({ type: 'say', text });
        await player.waitFor('dm_done', () => true, since);
        const dmCall = llm.calls.filter(c => c.tools?.some(t => t.name === 'generate_image'))[dmCountBefore];
        const userMsg = dmCall.messages.filter(m => m.role === 'user').at(-1);
        const userText = typeof userMsg?.content === 'string'
            ? userMsg.content
            : userMsg?.content.map(c => (c.type === 'text' ? c.text : '')).join('') ?? '';
        if (expectError) {
            expect(userText).toContain('Recent system errors: Background image "Delayed Painting" failed: ComfyUI crashed mid-render (OOM)');
        } else {
            expect(userText).not.toContain('Recent system errors:');
        }
    }

    // Transcript strips <game-state> including Recent system errors.
    const history = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as { transcript: TranscriptEntry[] };
    const playerEntries = history.transcript.filter(e => e.kind === 'player');
    expect(playerEntries.some(e => e.text.includes('Recent system errors'))).toBe(false);
});

it('automatically captures hilarious non-combat moments with portrait refs, respects cooldown, persists, and cleans up on undo', async () => {
    const portraitDir = join(dir, 'portraits');
    mkdirSync(portraitDir, { recursive: true });
    const portraitBuf = Buffer.from([7, 8, 9, 10]);
    writeFileSync(join(portraitDir, 'aria.png'), portraitBuf);

    const images: ImageProvider = {
        name: 'flux-klein',
        supportsEdit: true,
        generate: vi.fn(async (_req: ImageRequest) => TINY_PNG),
    };
    await start(images);
    const { sessionId, characterId } = setup();
    game.db.updateCharacter(characterId, { portrait: 'portraits/aria.png' });
    const player = await joinTable(sessionId, characterId);

    // Turn 1: hilarious non-combat moment -> Moment Director says YES without DM calling generate_image.
    replies.push({ text: 'Villagers drop their buckets in horror as Aria perches atop the village well!' });
    momentReplies.push({
        text: JSON.stringify({
            illustrate: true,
            caption: 'The Village Well Incident',
            description: 'A mischievous warrior perches absurdly atop a mossy stone well while horrified townsfolk drop their water buckets.',
            characters: ['Aria'],
            includeLocation: false,
        }),
    });

    player.send({ type: 'say', text: 'I climb on top of the village well and make a scene!' });
    const done = await player.waitFor('dm_done');
    expect(done.messageIndex).toBe(1);
    const autoReady = await player.waitFor('scene_picture', m => m.picture.status === 'ready');
    expect(autoReady.picture).toMatchObject({
        toolCallId: 'auto-scene:1',
        caption: 'The Village Well Incident',
        status: 'ready',
        auto: true,
        messageIndex: 1,
    });
    expect(images.generate).toHaveBeenCalledOnce();
    const firstReq = (images.generate as ReturnType<typeof vi.fn>).mock.calls[0][0] as ImageRequest;
    expect(firstReq.images).toEqual([portraitBuf]);
    expect(firstReq.prompt).toContain('Character references: image 1 is copper braid, green eyes.');

    // Reload preserves both dm messageIndex and auto scene picture metadata.
    const history = await (await fetch(`${base}/game-api/sessions/${sessionId}`)).json() as { scenePictures: ScenePicture[]; transcript: TranscriptEntry[] };
    expect(history.scenePictures).toEqual([autoReady.picture]);
    expect(history.transcript.find(e => e.kind === 'dm')).toMatchObject({ kind: 'dm', messageIndex: 1 });

    // Turn 2: immediately following ordinary turn is gated by cooldown (Moment Director is NOT called again yet).
    const momentCallsBefore = llm.calls.filter(c => c.systemPrompt?.includes('visual moment director')).length;
    const since = player.mark();
    replies.push({ text: 'You stroll toward the forge.' });
    momentReplies.push({
        text: JSON.stringify({
            illustrate: true,
            caption: 'Should Be Skipped By Cooldown',
            description: 'A quiet walk.',
            characters: ['Aria'],
        }),
    });
    player.send({ type: 'say', text: 'I walk over to the smithy.' });
    await player.waitFor('dm_done', () => true, since);
    await player.waitFor('busy', m => !m.busy, since);
    await new Promise(r => setTimeout(r, 30));
    expect(llm.calls.filter(c => c.systemPrompt?.includes('visual moment director')).length).toBe(momentCallsBefore);
    expect(images.generate).toHaveBeenCalledOnce();

    // Undo turn 2 keeps turn 1's auto scene picture; undo turn 1 removes it cleanly.
    const undoSince = player.mark();
    player.send({ type: 'undo_turn' });
    const afterUndo2 = await player.waitFor('restored', () => true, undoSince);
    expect(afterUndo2.scenePictures).toEqual([autoReady.picture]);

    const undoSince2 = player.mark();
    player.send({ type: 'undo_turn' });
    const afterUndo1 = await player.waitFor('restored', () => true, undoSince2);
    expect(afterUndo1.scenePictures).toEqual([]);
});

it('does not inject [SYSTEM ERROR] into <game-state> when an automatic moment illustration fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const images: ImageProvider = {
        name: 'fake',
        generate: vi.fn(async () => { throw new Error('GPU temporarily busy'); }),
    };
    await start(images);
    const { sessionId, characterId } = setup();
    const player = await joinTable(sessionId, characterId);

    replies.push({ text: 'The tavern chandelier crashes into the punch bowl!' });
    momentReplies.push({
        text: JSON.stringify({
            illustrate: true,
            caption: 'Chandelier Disaster',
            description: 'A brass chandelier splashes dramatically into a giant tavern punch bowl as patrons dive aside.',
            characters: ['Aria'],
        }),
    });
    player.send({ type: 'say', text: 'I swing from the tavern chandelier!' });
    await player.waitFor('dm_done');
    const failed = await player.waitFor('scene_picture', m => m.picture.status === 'failed');
    expect(failed.picture.auto).toBe(true);

    // Next DM turn must NOT receive a Recent system errors block for an auto bonus picture.
    const since = player.mark();
    const dmCountBefore = llm.calls.filter(c => c.tools?.some(t => t.name === 'generate_image')).length;
    replies.push({ text: 'The innkeeper glares at you.' });
    player.send({ type: 'say', text: 'I brush myself off.' });
    await player.waitFor('dm_done', () => true, since);
    const dmCall = llm.calls.filter(c => c.tools?.some(t => t.name === 'generate_image'))[dmCountBefore];
    const userMsg = dmCall.messages.filter(m => m.role === 'user').at(-1);
    const userText = typeof userMsg?.content === 'string'
        ? userMsg.content
        : userMsg?.content.map(c => (c.type === 'text' ? c.text : '')).join('') ?? '';
    expect(userText).not.toContain('Recent system errors:');
});
