/**
 * End-to-end: a real HTTP + WebSocket server with a scripted model, two
 * players at one table, voice, and portraits.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Context } from '@mariozechner/pi-ai';
import { dmActions, setRandomSource, spawnEnemies } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import type { TtsProvider } from '../src/tts';
import { scriptedLlm, TestClient, TINY_PNG, type Reply } from './helpers';

const dmScript: Reply[] = [];
const llm = scriptedLlm((ctx: Context) => {
    if (ctx.systemPrompt?.startsWith("You interpret a player's")) return { text: '{"outOfCharacter":false,"dialogue":[]}' };
    if (ctx.systemPrompt?.includes('appearance designer')) return { text: 'Tall, freckled, copper hair in a braid, green eyes.' };
    return dmScript.shift() ?? { text: '(the DM script ran out)' };
});

const synthesize = vi.fn(async (text: string) => ({ data: Buffer.from(`AUDIO:${text}`), extension: 'wav' as const }));
const tts: TtsProvider = {
    name: 'fake-tts',
    defaultVoice: 'narrator',
    listVoices: async () => [
        { id: 'narrator', name: 'Narrator', gender: 'Female', accent: 'American' },
        { id: 'bf_alice', name: 'Alice', gender: 'Female', accent: 'British' },
        { id: 'bm_george', name: 'George', gender: 'Male', accent: 'British' },
    ],
    synthesize,
};
const images = { name: 'fake-images', generate: vi.fn(async () => TINY_PNG), release: vi.fn(async () => {}) };
const imageHooks = { before: vi.fn(async () => {}), after: vi.fn(async () => {}) };

let dataDir: string;
let game: GameServer;
let server: Server;
let base: string;
let wsUrl: string;
let alice: TestClient;
let bob: TestClient;
let campaignId: string;
let sessionId: string;
let ariaId: string;
let bramId: string;

async function api<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: (type.includes('json') ? await res.json() : await res.text()) as T };
}

beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-server-'));
    // Location, combat, and scene pictures have separate tests, so the portrait counts here stay exact.
    game = createGameServer({ dataDir, llm: llm.binding, npcBrain: null, tts, images, imageHooks, portraitSize: 64, locationPictures: false, combatPictures: false, scenePictures: false, arenaBackgrounds: false });
    const app = express();
    app.use('/api', game.router);
    server = createServer(app);
    game.attachWebSocket(server, '/ws');
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
});

afterAll(async () => {
    alice?.close();
    bob?.close();
    game.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
});

describe('REST setup', () => {
    it('creates a template campaign, characters, and a session', async () => {
        const templates = await api('GET', '/campaign-templates');
        expect(templates.body.templates.map((t: { id: string }) => t.id)).toContain('goblin_cave');

        const campaign = await api('POST', '/campaigns/from-template', { templateId: 'goblin_cave' });
        expect(campaign.status).toBe(201);
        campaignId = campaign.body.campaign.id;

        const aria = await api('POST', '/characters', {
            name: 'Aria', race: 'human', class: 'fighter', appearance: 'red hair, scar on chin',
            stats: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
        });
        const bram = await api('POST', '/characters', { name: 'Bram', class: 'wizard', stats: { str: 8, dex: 14, con: 12, int: 16, wis: 12, cha: 10 } });
        ariaId = aria.body.character.id;
        bramId = bram.body.character.id;
        await api('POST', `/campaigns/${campaignId}/characters`, { characterId: ariaId });
        await api('POST', `/campaigns/${campaignId}/characters`, { characterId: bramId });

        const session = await api('POST', `/campaigns/${campaignId}/sessions`);
        expect(session.status).toBe(201);
        sessionId = session.body.session.id;

        const detail = await api('GET', `/campaigns/${campaignId}`);
        expect(detail.body.characters.map((c: { name: string }) => c.name)).toEqual(['Aria', 'Bram']);
        expect(detail.body.gameState.currentLocationId).toBe('millhaven');
        expect(detail.body.sessions).toHaveLength(1);
        expect(detail.body.scene.npcs[0].portraitUrl).toBe('/api/campaign-assets/goblin_cave/goblin-cave/elder-maren.webp');

        const sess = await api('GET', `/sessions/${sessionId}`);
        expect(sess.body.startLocation).toMatchObject({ id: 'millhaven', name: 'Millhaven', type: 'town' });

        const imgRes = await fetch(`${base}${detail.body.scene.npcs[0].portraitUrl}`);
        expect(imgRes.status).toBe(200);
        expect(imgRes.headers.get('content-type')).toContain('image/webp');
        expect((await fetch(`${base}/api/campaign-assets/goblin_cave/goblin-cave.json`)).status).toBe(404);
    });

    it('rejects bad input with a useful message', async () => {
        const res = await api('POST', '/characters', { name: 'Bad', class: 'fighter', stats: { str: 99 } });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/stats/);
        expect((await api('GET', '/campaigns/nope')).status).toBe(404);
    });

    it('includes remembered opening prompts when loading a fresh playthrough of the same template', async () => {
        const previous = (await api('POST', '/campaigns/from-template', { templateId: 'goblin_cave' })).body.campaign;
        const oldSession = game.store.createSession(previous.id, 'Earlier playthrough');
        game.store.saveMessages(oldSession, [
            { role: 'user', content: '[Aria]: I ask about the village.', timestamp: 1 },
            { role: 'user', content: '[Aria]: Where is the inn?', timestamp: 2 },
        ]);
        try {
            const loaded = await api('GET', `/sessions/${sessionId}`);
            expect(loaded.body.transcript).toEqual([]);
            expect(loaded.body.openingPrompts).toEqual(['Where is the inn?', 'I ask about the village.']);
        } finally {
            await api('DELETE', `/campaigns/${previous.id}`);
        }
    });

    it('saves DM tuning globally through both voice controls and uses it for another campaign narration', async () => {
        const other = (await api('POST', '/campaigns', { name: 'Shared voice' })).body.campaign;
        const saved = { voice: 'bm_george', speed: 1.2, style: 'Warm and brisk' };
        try {
            const updated = await api('PUT', `/campaigns/${campaignId}/voice-settings`, { speaker: null, ...saved });
            expect(updated.status).toBe(200);
            expect((await api('GET', `/campaigns/${other.id}/voice-settings`)).body).toMatchObject(saved);
            expect((await api('GET', `/campaigns/${other.id}`)).body.tts.dmVoice).toBe(saved.voice);
            const fresh = (await api('POST', '/campaigns', { name: 'After saving voice' })).body.campaign;
            expect((await api('GET', `/campaigns/${fresh.id}/voice-settings`)).body).toMatchObject(saved);

            const replay = await api('POST', `/campaigns/${other.id}/narration`, { text: 'A shared narrator greets you.' });
            expect(replay.status).toBe(200);
            expect(replay.body).toMatchObject({ speed: 1.2 });
            expect(synthesize).toHaveBeenLastCalledWith('A shared narrator greets you.', 'bm_george');

            // The quick voice picker updates only the shared voice, while the toggle stays local.
            const quick = await api('PUT', `/campaigns/${other.id}/tts`, { enabled: false, dmVoice: 'bf_alice' });
            expect(quick.body).toEqual({ enabled: false, dmVoice: 'bf_alice' });
            expect((await api('GET', `/campaigns/${campaignId}/voice-settings`)).body).toMatchObject({ ...saved, voice: 'bf_alice' });
            expect((await api('GET', `/campaigns/${campaignId}`)).body.tts).toEqual({ enabled: true, dmVoice: 'bf_alice' });

            expect((await api('PUT', `/campaigns/${other.id}/voice-settings`, { voice: 'bad', speed: 3 })).status).toBe(400);
            expect((await api('GET', `/campaigns/${campaignId}/voice-settings`)).body).toMatchObject({ ...saved, voice: 'bf_alice' });
        } finally {
            await api('PUT', `/campaigns/${campaignId}/voice-settings`, { voice: null, speed: null, style: null });
        }
    });

    it('creates the focused roster and rejects unavailable or missing classes without saving a character', async () => {
        for (const cls of ['Fighter', 'Rogue', 'Wizard', 'Cleric', 'Barbarian']) {
            const res = await api('POST', '/characters', { name: `Roster ${cls}`, class: ` ${cls.toUpperCase()} ` });
            expect(res.status).toBe(201);
            expect(res.body.character.class).toBe(cls);
            expect(res.body.character.hp_max).toBeGreaterThan(0);
            expect(res.body.character.inventory.items.length).toBeGreaterThan(0);
        }
        const before = game.db.listCharacters();
        for (const cls of ['Bard', 'Druid', 'Monk', 'Paladin', 'Ranger', 'Sorcerer', 'Warlock', 'witch', '', undefined, null]) {
            const res = await api('POST', '/characters', { name: 'Unavailable hero', class: cls });
            expect(res.status).toBe(400);
            expect(res.body.error).toContain('Fighter, Rogue, Wizard, Cleric, Barbarian');
        }
        expect(game.db.listCharacters()).toEqual(before);
    });

    it('creates Barbarians with Unarmored Defense and persists/validates Fighter fighting_style on POST and PUT', async () => {
        const barbStats = { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 };
        const barb = await api('POST', '/characters', { name: 'Grog', race: 'Half-Orc', class: 'Barbarian', stats: barbStats });
        expect(barb.status).toBe(201);
        expect(barb.body.character.class).toBe('Barbarian');
        expect(barb.body.character.hp_max).toBe(14);
        expect(barb.body.character.ac).toBe(13); // 10 + DEX 1 + CON 2
        expect(barb.body.character.inventory.equipped.weapon).toBe('greataxe');
        expect(barb.body.character.fighting_style).toBeNull();

        const fighterStats = { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 };
        const defaulted = await api('POST', '/characters', { name: 'Default Fighter', class: 'Fighter', stats: fighterStats });
        expect(defaulted.status).toBe(201);
        expect(defaulted.body.character.fighting_style).toBe('dueling');
        expect(defaulted.body.character.ac).toBe(18);

        const defense = await api('POST', '/characters', {
            name: 'Shield Wall',
            class: 'Fighter',
            stats: fighterStats,
            fighting_style: 'defense',
        });
        expect(defense.status).toBe(201);
        expect(defense.body.character.fighting_style).toBe('defense');
        expect(defense.body.character.ac).toBe(19);
        expect((await api('GET', `/characters/${defense.body.character.id}`)).body.character.fighting_style).toBe('defense');

        const beforeBad = game.db.listCharacters().length;
        for (const bad of ['two_weapon_fighting', '', 42]) {
            const res = await api('POST', '/characters', { name: 'Bad Style', class: 'Fighter', fighting_style: bad });
            expect(res.status).toBe(400);
            expect(res.body.error).toContain('Fighting Style');
        }
        expect(game.db.listCharacters()).toHaveLength(beforeBad);

        const updated = await api('PUT', `/characters/${defaulted.body.character.id}`, { fighting_style: 'defense' });
        expect(updated.status).toBe(200);
        expect(updated.body.character.fighting_style).toBe('defense');
        expect(updated.body.character.ac).toBe(19);
        expect((await api('GET', `/characters/${defaulted.body.character.id}`)).body.character.fighting_style).toBe('defense');

        const badPut = await api('PUT', `/characters/${defaulted.body.character.id}`, { fighting_style: 'bogus' });
        expect(badPut.status).toBe(400);
        expect((await api('GET', `/characters/${defaulted.body.character.id}`)).body.character.fighting_style).toBe('defense');

        const toBarb = await api('PUT', `/characters/${defaulted.body.character.id}`, { class: 'Barbarian' });
        expect(toBarb.status).toBe(200);
        expect(toBarb.body.character.class).toBe('Barbarian');
        expect(toBarb.body.character.fighting_style).toBeNull();
    });

    it('preserves legacy characters while limiting class changes to the focused roster', async () => {
        const legacy = game.db.createCharacter({ name: 'Legacy Bard', class: 'bard' });
        const renamed = await api('PUT', `/characters/${legacy.id}`, { name: 'Retired Bard', class: ' Bard ' });
        expect(renamed.status).toBe(200);
        expect(renamed.body.character.class).toBe('bard');
        const story = await api('PUT', `/characters/${legacy.id}`, { backstory: 'Keeps the old songs.' });
        expect(story.status).toBe(200);
        expect(story.body.character.class).toBe('bard');

        for (const cls of ['Druid', '', null]) {
            const refused = await api('PUT', `/characters/${legacy.id}`, { name: 'Must not change', class: cls });
            expect(refused.status).toBe(400);
            expect(game.db.getCharacter(legacy.id)?.name).toBe('Retired Bard');
            expect(game.db.getCharacter(legacy.id)?.class).toBe('bard');
        }
        const changed = await api('PUT', `/characters/${legacy.id}`, { class: ' rogue ' });
        expect(changed.status).toBe(200);
        expect(changed.body.character.class).toBe('Rogue');
        expect((await api('PUT', `/characters/${legacy.id}`, { class: 'Bard' })).status).toBe(400);
    });
});

describe('playing at the table', () => {
    it('requires hello before joining', async () => {
        const c = await TestClient.connect(wsUrl);
        c.send({ type: 'join', sessionId: 'x' });
        expect((await c.waitFor('error')).error).toMatch(/Say hello first/);
        c.close();
    });

    it('seats players and lets them claim characters', async () => {
        alice = await TestClient.connect(wsUrl);
        bob = await TestClient.connect(wsUrl);
        alice.send({ type: 'hello', clientId: 'alice-secret-client-id', name: 'Alice' });
        bob.send({ type: 'hello', clientId: 'bob-secret-client-id', name: 'Bob' });
        const aliceId = (await alice.waitFor('welcome')).playerId;

        alice.send({ type: 'join', sessionId });
        const table = await alice.waitFor('table');
        expect(table.campaignId).toBe(campaignId);
        // Players see where they are, but none of the DM-only template details.
        expect(table.scene).toMatchObject({
            adventure: 'The Goblin Cave',
            location: { id: 'millhaven', name: 'Millhaven', type: 'town' },
            exits: [{ id: 'forest_trail', name: 'Forest Trail', visited: false }],
        });
        expect(table.scene!.npcs.length).toBeGreaterThan(0);
        expect(JSON.stringify(table.scene)).not.toMatch(/dm_notes|dialogue|encounter|loot/);
        bob.send({ type: 'join', sessionId });
        await bob.waitFor('table');

        // The campaign page can show who's at which table.
        await alice.waitFor('players', m => m.players.filter(p => p.online).length === 2);
        const { body } = await api('GET', `/campaigns/${campaignId}`);
        expect(body.sessions.find((s: { id: string }) => s.id === sessionId).online).toBe(2);
        expect(body.scene.location.name).toBe('Millhaven');

        alice.send({ type: 'claim', characterId: ariaId });
        bob.send({ type: 'claim', characterId: bramId });
        await alice.waitFor('players', m => m.players.some(p => p.id === aliceId && p.characterIds.includes(ariaId)));
        await alice.waitFor('players', m => m.players.some(p => p.characterIds.includes(bramId)));
        expect(game.db.getCampaignCharacters(campaignId).every(c => !c.auto_combat)).toBe(true);
    });

    it("won't let a second player take a character someone is playing", async () => {
        const since = bob.mark();
        bob.send({ type: 'claim', characterId: ariaId });
        expect((await bob.waitFor('error', () => true, since)).error).toMatch(/Aria is already being played by Alice/);
    });

    it('runs a DM turn: tools change the game, everyone sees the stream, narration is voiced', async () => {
        dmScript.push(
            { toolCalls: [{ name: 'move_to', args: { location: 'forest trail' } }] },
            { text: 'Trees close in. Something watches.' },
        );
        const since = bob.mark();
        const callsBefore = llm.calls.length;
        alice.send({ type: 'say', text: 'I head down the forest trail.' });

        const said = await bob.waitFor('player_message', () => true, since);
        expect(said).toMatchObject({ speaker: 'Aria', text: 'I head down the forest trail.' });

        const toolEnd = await bob.waitFor('tool_end', m => m.name === 'move_to', since);
        expect(toolEnd.result).toMatch(/## Forest Trail/);
        const moved = await bob.waitFor('game_state', m => m.state.currentLocationId === 'forest_trail', since);
        expect(moved.scene?.location.name).toBe('Forest Trail');
        expect(moved.scene?.exits.find(e => e.id === 'millhaven')?.visited).toBe(true);
        const done = await bob.waitFor('dm_done', () => true, since);
        expect(done.contextTokens).toBe(120);
        expect(bob.all('text_delta', since).map(m => m.delta).join('')).toBe('Trees close in. Something watches.');

        // What the model saw: speaker-tagged message + live state, the DM tools, a fixed system prompt.
        const firstCall = llm.calls.slice(callsBefore).find(call => call.tools?.length)!;
        const userMsg = firstCall.messages.at(-1)!;
        const userText = typeof userMsg.content === 'string'
            ? userMsg.content
            : userMsg.content.map(c => (c.type === 'text' ? c.text : '')).join('');
        expect(userMsg.role).toBe('user');
        expect(userText).toMatch(/^\[Aria\]: I head down the forest trail\./);
        expect(userText).toMatch(/<game-state>[\s\S]*Location: Millhaven \(town\)[\s\S]*Party: Aria 12\/12 HP, Bram 7\/7 HP/);
        expect(firstCall.tools?.map(t => t.name)).toEqual(dmActions.map(a => a.name));
        expect(firstCall.systemPrompt).toMatch(/## Quests\b/);

        // Voice: the narration arrives as audio the client can fetch (first sentence starts right away).
        const voiced0 = await bob.waitFor('tts', m => m.index === 0, since);
        const voiced1 = await bob.waitFor('tts', m => m.index === 1, since);
        expect(voiced0.text).toBe('Trees close in.');
        expect(voiced1.text).toBe('Something watches.');
        expect(voiced0.segment).toBe(1); // the text after the move_to call
        const audio = await fetch(`${base}${voiced0.url}`);
        expect(audio.headers.get('content-type')).toBe('audio/wav');
        expect(await audio.text()).toBe('AUDIO:Trees close in.');
    });

    it('voices a message again on request, reusing the audio the live narration made', async () => {
        const live = bob.all('tts').slice(-2);
        const synthesized = synthesize.mock.calls.length;
        const res = await fetch(`${base}/api/campaigns/${campaignId}/narration`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Trees close in. Something watches.' }),
        });
        expect(res.headers.get('content-type')).toMatch(/ndjson/);
        const clips = (await res.text()).trim().split('\n').map(line => JSON.parse(line));
        expect(clips).toEqual([
            { index: 0, text: 'Trees close in.', url: live[0].url },
            { index: 1, text: 'Something watches.', url: live[1].url },
        ]);
        expect(synthesize.mock.calls.length).toBe(synthesized);

        const fresh = await fetch(`${base}/api/campaigns/${campaignId}/narration`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'A **crow** caws. It circles twice, then lands on a branch above you. Its eyes are wrong.' }),
        });
        const lines = (await fresh.text()).trim().split('\n').map(line => JSON.parse(line));
        expect(lines.map(c => c.index)).toEqual([0, 1]);
        expect(lines.map(c => c.text)).toEqual(['A crow caws.', 'It circles twice, then lands on a branch above you. Its eyes are wrong.']);

        expect((await api('POST', `/campaigns/${campaignId}/narration`, {})).body.error).toMatch(/"text" is required/);
    });

    it('saves a clean transcript (no hidden game-state)', async () => {
        const { body } = await api('GET', `/sessions/${sessionId}`);
        expect(body.transcript.map((e: { kind: string }) => e.kind)).toEqual(['player', 'tool', 'dm']);
        expect(body.transcript[0]).toMatchObject({ speaker: 'Aria', text: 'I head down the forest trail.' });
        expect(body.transcript[1]).toMatchObject({ name: 'move_to', args: { location: 'forest trail' }, isError: false });
        expect(body.transcript[2].text).toBe('Trees close in. Something watches.');
        expect(JSON.stringify(body.transcript)).not.toMatch(/game-state/);
    });

    it('voices DM narration and spoken NPC lines in separate character voices, reused on replay', async () => {
        const reply = [
            'Maren leans on her stick.',
            '',
            '**Elder Maren:** "Those devils took my cow."',
            '**Brin the Smith:** "Need something sharp?"',
        ].join('\n');
        dmScript.push({ text: reply });
        const beforeCalls = synthesize.mock.calls.length;
        const since = bob.mark();
        alice.send({ type: 'say', text: 'I talk to the villagers.' });
        await bob.waitFor('dm_done', () => true, since);

        const c0 = await bob.waitFor('tts', m => m.index === 0, since);
        const c1 = await bob.waitFor('tts', m => m.index === 1, since);
        const c2 = await bob.waitFor('tts', m => m.index === 2, since);
        expect([c0, c1, c2].map(c => ({ speaker: c.speaker, text: c.text }))).toEqual([
            { speaker: undefined, text: 'Maren leans on her stick.' },
            { speaker: 'Elder Maren', text: '"Those devils took my cow."' },
            { speaker: 'Brin the Smith', text: '"Need something sharp?"' },
        ]);
        expect(synthesize.mock.calls.slice(beforeCalls)).toEqual([
            ['Maren leans on her stick.', 'narrator'],
            ['"Those devils took my cow."', 'bf_alice'],
            ['"Need something sharp?"', 'bm_george'],
        ]);

        // Replaying the same message reuses all three cached multi-voice clips.
        const afterLive = synthesize.mock.calls.length;
        const res = await fetch(`${base}/api/campaigns/${campaignId}/narration`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: reply }),
        });
        const replayed = (await res.text()).trim().split('\n').map(line => JSON.parse(line));
        expect(replayed).toEqual([
            { index: 0, text: 'Maren leans on her stick.', url: c0.url },
            { index: 1, speaker: 'Elder Maren', text: '"Those devils took my cow."', url: c1.url },
            { index: 2, speaker: 'Brin the Smith', text: '"Need something sharp?"', url: c2.url },
        ]);
        expect(synthesize.mock.calls.length).toBe(afterLive);
    });

    it("stops the DM from acting for a character whose player didn't speak", async () => {
        dmScript.push(
            { toolCalls: [{ name: 'unit_action', args: { character_name: 'Aria', action_type: 'dodge' } }] },
            { text: 'Aria, what do you do?' },
        );
        const since = alice.mark();
        bob.send({ type: 'say', text: 'Aria should dodge!' });

        expect((await alice.waitFor('player_message', () => true, since)).speaker).toBe('Bram');
        const refused = await alice.waitFor('tool_end', m => m.name === 'unit_action', since);
        expect(refused.result).toMatch(/Can't act for Aria: this message is from Bram/);
        await alice.waitFor('dm_done', () => true, since);
    });

    it('shows the matching portrait expression with a message', async () => {
        const beforePortraits = alice.mark();
        const started = await api('POST', `/characters/${ariaId}/portraits`, { mode: 'full' });
        expect(started.status).toBe(202);
        await alice.waitFor('portrait_done', m => m.characterId === ariaId, beforePortraits, 10_000);

        const portraitPushes = alice.received
            .slice(beforePortraits)
            .filter((m): m is Extract<typeof m, { type: 'character_portraits' }> => m.type === 'character_portraits' && m.characterId === ariaId);
        expect(portraitPushes.map(m => m.portraits.length)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

        expect(imageHooks.before).toHaveBeenCalledOnce();
        expect(imageHooks.after).toHaveBeenCalledOnce();
        expect(images.release).toHaveBeenCalledOnce();
        expect(images.generate).toHaveBeenCalledTimes(13);
        expect(images.generate.mock.calls[0]).toEqual([expect.objectContaining({ prompt: expect.stringContaining('copper hair'), width: 64, height: 64 })]);

        const { body } = await api('GET', `/characters/${ariaId}`);
        expect(body.character.appearance_expanded).toMatch(/copper hair/);
        expect(body.portraits.map((p: { key: string }) => p.key).sort()).toEqual(['angry', 'confused', 'determined', 'excited', 'happy', 'hurt', 'laughing', 'main', 'sad', 'scared', 'skeptical', 'surprised', 'thoughtful']);
        const png = await fetch(`${base}${body.character.portraitUrl}`);
        expect(png.headers.get('content-type')).toBe('image/png');

        dmScript.push({ text: 'The tavern roars with you.' });
        const since = bob.mark();
        alice.send({ type: 'say', text: 'I laugh and raise my mug!' });
        const said = await bob.waitFor('player_message', () => true, since);
        expect(said.portraitUrl).toMatch(/portrait-.*-laughing\.png/);
        await bob.waitFor('dm_done', () => true, since);
        const history = await api('GET', `/sessions/${sessionId}`);
        expect(history.body.transcript.findLast((entry: { kind: string }) => entry.kind === 'player').portraitUrl).toBe(said.portraitUrl);
    });

    it('keeps your seat and claims across a reconnect', async () => {
        alice.close();
        const again = await TestClient.connect(wsUrl);
        again.send({ type: 'hello', clientId: 'alice-secret-client-id', name: 'Alice' });
        await again.waitFor('welcome');
        again.send({ type: 'join', sessionId });
        const table = await again.waitFor('table');
        expect(table.players.find(p => p.name === 'Alice')?.characterIds).toEqual([ariaId]);
        alice = again;
    });

    it('saves who plays whom in the party data', async () => {
        const { body } = await api('GET', `/campaigns/${campaignId}`);
        const playerOf = (id: string) => body.characters.find((c: { id: string }) => c.id === id).player;
        expect(playerOf(ariaId)).toBe('Alice');
        expect(playerOf(bramId)).toBe('Bob');
    });

    it('gives a returning player their characters back by name, even from another device', async () => {
        alice.close();
        const laptop = await TestClient.connect(wsUrl);
        laptop.send({ type: 'hello', clientId: 'alice-laptop-client-id', name: 'Alice' });
        const { playerId } = await laptop.waitFor('welcome');
        laptop.send({ type: 'join', sessionId });
        const table = await laptop.waitFor('table');
        expect(table.players.find(p => p.id === playerId)?.characterIds).toEqual([ariaId]);
        alice = laptop;
    });

    it("plays an away player's character in combat, so the fight doesn't wait for them", async () => {
        const since = bob.mark();
        alice.close();
        await bob.waitFor('players', m => !m.players.some(p => p.name === 'Alice' && p.online), since);

        await spawnEnemies.execute({ db: game.db, campaignId }, { enemies: [{ name: 'goblin' }] });
        const restore = setRandomSource(() => 0); // every d20 rolls 1: all tie at 3 initiative, PCs first in party order
        try {
            dmScript.push(
                { toolCalls: [{ name: 'unit_action', args: { character_name: 'Bram', action_type: 'attack', target: 'goblin' } }] },
                { text: 'Steel rings out.' },
            );
            bob.send({ type: 'say', text: 'I attack the goblin!' });
            const ready = (await bob.waitFor('initiative', m => !!m.prompt, since)).prompt!;
            bob.send({ type: 'roll_initiative', initiativeId: ready.id, characterId: bramId });
            const started = await bob.waitFor('tool_end', m => m.name === 'unit_action', since);
            expect(started.result).toContain("Aria's player isn't here, so Aria fights on autopilot.");
            const state = await bob.waitFor('game_state', m => !!m.state.combat?.active, since);
            const combat = state.state.combat!;
            expect(combat.initiative[combat.currentTurn].name).toBe('Bram'); // Aria's turn ran itself; now Bob's
            await bob.waitFor('dm_done', () => true, since);
        } finally {
            restore();
        }
    });
});

describe('after a restart', () => {
    it('shows players from the party data who are not back yet, and gives them their characters when they are', async () => {
        const restarted = createGameServer({ dataDir, llm: null });
        const app = express();
        app.use('/api', restarted.router);
        const s = createServer(app);
        restarted.attachWebSocket(s);
        await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
        const url = `ws://127.0.0.1:${(s.address() as AddressInfo).port}/ws`;
        const clients: TestClient[] = [];
        try {
            const bobAgain = await TestClient.connect(url);
            clients.push(bobAgain);
            bobAgain.send({ type: 'hello', clientId: 'bob-secret-client-id', name: 'Bob' });
            bobAgain.send({ type: 'join', sessionId });
            const table = await bobAgain.waitFor('table');
            expect(table.players).toEqual(expect.arrayContaining([
                expect.objectContaining({ name: 'Bob', online: true, characterIds: [bramId] }),
                expect.objectContaining({ name: 'Alice', online: false, characterIds: [ariaId] }),
            ]));

            const aliceAgain = await TestClient.connect(url);
            clients.push(aliceAgain);
            aliceAgain.send({ type: 'hello', clientId: 'alice-secret-client-id', name: 'Alice' });
            aliceAgain.send({ type: 'join', sessionId });
            const seated = await bobAgain.waitFor('players', m => m.players.some(p => p.name === 'Alice' && p.online));
            expect(seated.players.filter(p => p.name === 'Alice')).toEqual([expect.objectContaining({ online: true, characterIds: [ariaId] })]);
        } finally {
            for (const c of clients) c.close();
            restarted.close();
            await new Promise(resolve => s.close(resolve));
        }
    });
});

describe('sitting down as a character', () => {
    it("joins the party, names the seat after them, and keeps them from a second device", async () => {
        const campaign = (await api('POST', '/campaigns', { name: 'Character First' })).body.campaign;
        const cora = (await api('POST', '/characters', { name: 'Cora', class: 'rogue' })).body.character;
        const dax = (await api('POST', '/characters', { name: 'Dax', class: 'cleric' })).body.character;
        const added = await api('POST', `/campaigns/${campaign.id}/characters`, { characterId: dax.id });
        expect(added.body.characters).toEqual([expect.objectContaining({ id: dax.id, auto_combat: true, player: null })]);
        const session = (await api('POST', `/campaigns/${campaign.id}/sessions`)).body.session;
        const party = async () => (await api('GET', `/campaigns/${campaign.id}`)).body.characters as { id: string; player: string | null; auto_combat: boolean }[];

        const phone = await TestClient.connect(wsUrl);
        const other = await TestClient.connect(wsUrl);
        try {
            phone.send({ type: 'hello', clientId: 'cora-phone-client-id' });
            const { playerId } = await phone.waitFor('welcome');
            phone.send({ type: 'join', sessionId: session.id, characterId: cora.id });
            const table = await phone.waitFor('table');
            expect(table.players.find(p => p.id === playerId)).toMatchObject({ name: 'Cora', characterIds: [cora.id] });
            expect((await party()).find(c => c.id === cora.id)).toMatchObject({ player: 'Cora', auto_combat: false });

            // Choosing another character lets go of the first; someone's playing Dax now, so Dax is no AI ally.
            let since = phone.mark();
            phone.send({ type: 'join', sessionId: session.id, characterId: dax.id });
            const switched = await phone.waitFor('table', () => true, since);
            expect(switched.players.find(p => p.id === playerId)).toMatchObject({ name: 'Dax', characterIds: [dax.id] });
            const members = await party();
            expect(members.find(c => c.id === cora.id)).toMatchObject({ player: null });
            expect(members.find(c => c.id === dax.id)).toMatchObject({ player: 'Dax', auto_combat: false });
            const repeated = await api('POST', `/campaigns/${campaign.id}/characters`, { characterId: dax.id });
            expect(repeated.body.characters.find((c: { id: string }) => c.id === dax.id)).toMatchObject({ player: 'Dax', auto_combat: false });

            other.send({ type: 'hello', clientId: 'dax-laptop-client-id' });
            const otherId = (await other.waitFor('welcome')).playerId;
            since = other.mark();
            other.send({ type: 'join', sessionId: session.id, characterId: dax.id });
            expect((await other.waitFor('error', () => true, since)).error).toMatch(/Dax is already being played at this table.*Choose another character/);
            const watching = await other.waitFor('table', () => true, since);
            expect(watching.players.find(p => p.id === otherId)).toMatchObject({ name: 'Player', characterIds: [] });
        } finally {
            phone.close();
            other.close();
        }
    });
});

describe('location pictures', () => {
    it('paints where the party is and where they can go, and shows only places they have been', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-pictures-'));
        const painter = { name: 'fake-images', generate: vi.fn(async (_req: { prompt: string; width: number; height: number }) => TINY_PNG) };
        const dm = scriptedLlm(ctx => {
            if (ctx.systemPrompt?.includes('establishing shots')) {
                const place = JSON.stringify(ctx.messages).match(/(Millhaven|Forest Trail|Cave Entrance)/)?.[1];
                return { text: `Brief for ${place}.` };
            }
            return ctx.messages.at(-1)?.role === 'toolResult'
                ? { text: 'The trees close in around you.' }
                : { toolCalls: [{ name: 'move_to', args: { location: 'Forest Trail' } }] };
        });
        const pics = createGameServer({ dataDir: dir, llm: dm.binding, npcBrain: null, images: painter, locationPictureSize: { width: 96, height: 64 }, arenaBackgrounds: false });
        const app = express();
        app.use('/api', pics.router);
        const s = createServer(app);
        pics.attachWebSocket(s);
        await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
        const http = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
        const post = async (path: string, body?: unknown) => (await fetch(`${http}/api${path}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
        })).json() as Promise<any>;
        let c: TestClient | undefined;
        try {
            const { campaign } = await post('/campaigns/from-template', { templateId: 'goblin_cave' });
            const { session } = await post(`/campaigns/${campaign.id}/sessions`);

            c = await TestClient.connect(`ws://127.0.0.1:${(s.address() as AddressInfo).port}/ws`);
            c.send({ type: 'hello', clientId: 'painter-client-id', name: 'Pat' });
            c.send({ type: 'join', sessionId: session.id });
            expect((await c.waitFor('table')).scene?.pictures).toEqual({});

            // The village first, then the trail out of it (painted, but not shown: nobody has been there).
            const village = await c.waitFor('location_picture');
            expect(village).toMatchObject({ location: 'Millhaven', url: expect.stringMatching(/^\/api\/locations\/location-[0-9a-f]+\.png$/) });
            await vi.waitFor(() => expect(painter.generate).toHaveBeenCalledTimes(2));
            expect(painter.generate.mock.calls.map(([req]) => /Brief for (.+?)\./.exec(req.prompt)?.[1]))
                .toEqual(['Millhaven', 'Forest Trail']);
            expect(painter.generate.mock.calls[0]).toEqual([expect.objectContaining({ width: 96, height: 64 })]);
            const png = await fetch(`${http}${village.url}`);
            expect(png.headers.get('content-type')).toBe('image/png');
            expect(Buffer.from(await png.arrayBuffer())).toEqual(TINY_PNG);
            expect((await fetch(`${http}/api/locations/..%2Fgame.db`)).status).toBe(404);

            const detail = await (await fetch(`${http}/api/campaigns/${campaign.id}`)).json() as any;
            expect(detail.scene.pictures).toEqual({ Millhaven: village.url });

            // Walking to the trail: its picture is ready on arrival, and the cave ahead gets painted.
            const since = c.mark();
            c.send({ type: 'say', text: 'We head out along the creek.' });
            const arrived = await c.waitFor('game_state', m => m.state.currentLocationId === 'forest_trail', since);
            expect(Object.keys(arrived.scene!.pictures).sort()).toEqual(['Forest Trail', 'Millhaven']);
            await vi.waitFor(() => expect(painter.generate).toHaveBeenCalledTimes(3));
            expect(painter.generate.mock.calls[2]?.[0].prompt).toContain('Brief for Cave Entrance.');
            await c.waitFor('dm_done', () => true, since);
            expect(c.all('location_picture').map(m => m.location)).toEqual(['Millhaven']);
        } finally {
            c?.close();
            pics.close();
            await new Promise(resolve => s.close(resolve));
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('without a model', () => {
    it('still serves the API, and tells players how to enable the DM', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-nollm-'));
        const bare = createGameServer({ dataDir: dir, llm: null });
        try {
            const app = express();
            app.use('/api', bare.router);
            const s = createServer(app);
            bare.attachWebSocket(s);
            await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
            const port = (s.address() as AddressInfo).port;
            const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json() as { dm: { ready: boolean } };
            expect(status.dm.ready).toBe(false);

            const camp = await (await fetch(`http://127.0.0.1:${port}/api/campaigns`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Solo' }),
            })).json() as { campaign: { id: string } };
            const sess = await (await fetch(`http://127.0.0.1:${port}/api/campaigns/${camp.campaign.id}/sessions`, { method: 'POST' })).json() as { session: { id: string } };

            const c = await TestClient.connect(`ws://127.0.0.1:${port}/ws`);
            c.send({ type: 'hello', clientId: 'solo-client-id', name: 'Solo' });
            c.send({ type: 'join', sessionId: sess.session.id });
            await c.waitFor('table');
            c.send({ type: 'say', text: 'Hello?' });
            expect((await c.waitFor('dm_error')).error).toMatch(/LLM_PROVIDER/);
            c.close();
            await new Promise(resolve => s.close(resolve));
        } finally {
            bare.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('streaming TTS', () => {
    it('broadcasts a live PCM stream before synthesis finishes, supports WAV streaming, and caches for replay', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-stream-tts-'));
        let releaseRest!: () => void;
        const restReady = new Promise<void>(r => { releaseRest = r; });
        const part1 = Buffer.from([0x11, 0x00, 0x22, 0x00]);
        const part2 = Buffer.from([0x33, 0x00, 0x44, 0x00]);
        const synthesizeStream = vi.fn(async () => ({
            sampleRate: 24000,
            channels: 1,
            chunks: (async function* () {
                yield part1;
                await restReady;
                yield part2;
            })(),
        }));
        const streamTts: TtsProvider = {
            name: 'stream-tts',
            defaultVoice: 'Ryan',
            supportsInstructions: true,
            listVoices: async () => [{ id: 'Ryan', name: 'Ryan' }],
            synthesize: async () => ({ data: Buffer.alloc(0), extension: 'wav' }),
            synthesizeStream,
        };
        const narration = 'The ancient gate groans open. Beyond it, a winding path leads through the overgrown courtyard, '
            + 'past a dry fountain and a row of broken statues. A pale light burns in the highest window of the tower. '
            + 'For a moment everything is still, and then you hear footsteps on the other side of the wall.';
        const scripted = scriptedLlm(() => ({ text: narration }));
        const srvGame = createGameServer({ dataDir: dir, llm: scripted.binding, npcBrain: null, tts: streamTts, locationPictures: false, combatPictures: false });
        const app = express();
        app.use('/api', srvGame.router);
        const s = createServer(app);
        srvGame.attachWebSocket(s);
        let client: TestClient | undefined;
        try {
            await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
            const port = (s.address() as AddressInfo).port;
            const http = `http://127.0.0.1:${port}`;
            const camp = await (await fetch(`${http}/api/campaigns`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Stream Camp' }),
            })).json() as { campaign: { id: string } };
            await fetch(`${http}/api/campaigns/${camp.campaign.id}/tts`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
            });
            const sess = await (await fetch(`${http}/api/campaigns/${camp.campaign.id}/sessions`, { method: 'POST' })).json() as { session: { id: string } };

            client = await TestClient.connect(`ws://127.0.0.1:${port}/ws`);
            client.send({ type: 'hello', clientId: 'stream-client', name: 'Aria' });
            client.send({ type: 'join', sessionId: sess.session.id });
            await client.waitFor('table');

            const since = client.mark();
            client.send({ type: 'say', text: 'I push the gate.' });

            // TTS event arrives while part2 is still blocked (before synthesis completes).
            const clip = await client.waitFor('tts', () => true, since);
            expect(clip.url).toMatch(/^\/api\/audio\/live\/[a-f0-9]{20}$/);
            expect(clip.text).toBe(narration);
            expect(synthesizeStream).toHaveBeenCalledTimes(1);
            expect(synthesizeStream.mock.calls[0]).toEqual([narration, 'Ryan', expect.any(Object)]);

            // Start fetching both PCM and WAV live endpoints before releasing part2.
            const pcmRes = await fetch(`${http}${clip.url}`);
            expect(pcmRes.status).toBe(200);
            expect(pcmRes.headers.get('content-type')).toMatch(/audio\/pcm/);
            expect(pcmRes.headers.get('x-sample-rate')).toBe('24000');

            const wavRes = await fetch(`${http}${clip.url}?format=wav`);
            expect(wavRes.status).toBe(200);
            expect(wavRes.headers.get('content-type')).toMatch(/audio\/wav/);

            releaseRest();
            const pcmBytes = Buffer.from(await pcmRes.arrayBuffer());
            expect(pcmBytes).toEqual(Buffer.concat([part1, part2]));
            const wavBytes = Buffer.from(await wavRes.arrayBuffer());
            expect(wavBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
            expect(wavBytes.subarray(44)).toEqual(Buffer.concat([part1, part2]));

            // Replay now hits the disk WAV cache without calling synthesizeStream again.
            const replay = await fetch(`${http}/api/campaigns/${camp.campaign.id}/narration`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: narration }),
            });
            const lines = (await replay.text()).trim().split('\n').map(l => JSON.parse(l));
            expect(lines).toHaveLength(1);
            expect(lines[0].url).toMatch(/^\/api\/audio\/[a-f0-9]{20}\.wav$/);
            expect(synthesizeStream).toHaveBeenCalledTimes(1);
        } finally {
            releaseRest();
            client?.close();
            srvGame.close();
            await new Promise(resolve => s.close(resolve));
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('character level-up REST endpoint', () => {
    it('levels up a character with enough XP, rejects invalid requests, and broadcasts character_updated', async () => {
        const camp = (await api('POST', '/campaigns', { name: 'Level Up Test' })).body.campaign;
        const hero = (await api('POST', '/characters', { name: 'Talia', class: 'fighter', level: 1 })).body.character;
        await api('POST', `/campaigns/${camp.id}/characters`, { characterId: hero.id });
        const sess = (await api('POST', `/campaigns/${camp.id}/sessions`)).body.session;

        // Insufficient XP -> 400
        const tooSoon = await api('POST', `/characters/${hero.id}/level-up`, { hp_method: 'average' });
        expect(tooSoon.status).toBe(400);
        expect(tooSoon.body.error).toContain("doesn't have enough XP");

        // Grant XP and connect a WS client to observe the live character_updated broadcast
        game.db.addXp(hero.id, 300);
        const ws = await TestClient.connect(wsUrl);
        try {
            ws.send({ type: 'hello', clientId: 'talia-client-id' });
            await ws.waitFor('welcome');
            ws.send({ type: 'join', sessionId: sess.id, characterId: hero.id });
            await ws.waitFor('table');

            const since = ws.mark();
            const res = await api('POST', `/characters/${hero.id}/level-up`, { hp_method: 'average', campaign_id: camp.id });
            expect(res.status).toBe(200);
            expect(res.body.character.level).toBe(2);
            expect(res.body.character.hp_max).toBeGreaterThan(hero.hp_max);
            expect(res.body.summary.toLevel).toBe(2);
            expect(res.body.summary.newFeatures).toContain('Action Surge');

            const updated = await ws.waitFor('character_updated', m => m.character.id === hero.id, since);
            expect(updated.character.level).toBe(2);
        } finally {
            ws.close();
        }
    });
});
