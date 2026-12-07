import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CampaignCharacter, GameState } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import type { CampaignPortrait } from '../src/images/campaign-portraits';
import type { ImageRequest } from '../src/images/comfyui';
import {
    buildImprovisedPortraitInput,
    collectImprovisedCharacters,
    extractDialogueSpeakers,
} from '../src/images/improvised-portraits';
import { buildSceneBriefInput } from '../src/images/scene';
import { scriptedLlm, TestClient, TINY_PNG, type Reply } from './helpers';

describe('improvised character extraction & filtering', () => {
    const baseState: GameState = {
        templateId: 'goblin_cave',
        currentLocationId: 'millhaven',
        visitedLocations: ['millhaven'],
        combat: null,
        enemies: [],
    };
    const party: CampaignCharacter[] = [{
        id: 'pc-1', name: 'Poop Man', race: 'Human', class: 'Fighter', level: 1, xp: 0,
        hp_current: 12, hp_max: 12, ac: 14, stats: null, inventory: null, spell_state: null,
        appearance: 'Cheerful brown mascot', appearance_expanded: null, portrait: null,
        backstory: null, gender: null, voice_id: null, dice_appearance: null, fighting_style: null,
        died_at: null, created_at: 1, updated_at: 1, joined_at: 1, is_active: true, auto_combat: false, player: 'Poop Man',
    }];

    it('extracts dialogue speakers across colon/direction formats and skips code fences and narrator labels', () => {
        const text = [
            '*(hushed)* The square goes quiet.',
            '',
            '**Outraged Farmer** [angry] *(sputtering)*: "That is our drinking water!"',
            '**DM:** "You hear chickens."',
            '**Outraged Farmer** *(pointing, disgusted)*: "I saw the big one."',
            '```',
            '**Code Speaker:** "Ignore me"',
            '```',
            '**Shady Peddler:** *(whispering)* "Psst. Need a bucket?"',
        ].join('\n');

        const speakers = extractDialogueSpeakers(text);
        expect(speakers).toEqual([
            {
                name: 'Outraged Farmer',
                lines: [
                    { direction: 'sputtering', text: '"That is our drinking water!"' },
                    { direction: 'pointing, disgusted', text: '"I saw the big one."' },
                ],
            },
            {
                name: 'Shady Peddler',
                lines: [
                    { direction: 'whispering', text: '"Psst. Need a bucket?"' },
                ],
            },
        ]);
    });

    it('filters out party members, template NPCs (including short names), bundled enemies, and already-registered custom NPCs', () => {
        const dmText = [
            '**Elder Maren** *(flat)*: "Twelve hours."',
            '**Brin:** "Got my hammer."',
            '**Poop Man:** "Wasn\'t me!"',
            '**Goblin:** "Hehehe!"',
            '**Outraged Farmer** *(sputtering)*: "My well!"',
            '**Existing Peddler:** "Old news."',
        ].join('\n');

        const candidates = collectImprovisedCharacters({
            dmText,
            spawnedEnemies: [
                { name: 'Goblin 1', srdIndex: 'goblin', customName: false },
                { name: 'Millhaven Militia 1', srdIndex: 'guard', customName: true },
                { name: 'Millhaven Militia 2', srdIndex: 'guard', customName: true },
            ],
            state: baseState,
            party,
            existingCustom: [{ subject: 'custom:existing-peddler', name: 'Existing Peddler' }],
        });

        expect(candidates).toEqual([
            {
                name: 'Outraged Farmer',
                subject: 'custom:outraged-farmer',
                lines: [{ direction: 'sputtering', text: '"My well!"' }],
            },
            {
                name: 'Millhaven Militia',
                subject: 'custom:millhaven-militia',
                lines: [],
                srdIndex: 'guard',
            },
        ]);
    });

    it('gives custom-named spawned enemies their own portrait even when the underlying SRD monster has a bundled portrait', () => {
        const candidates = collectImprovisedCharacters({
            dmText: '',
            spawnedEnemies: [
                { name: 'Goblin 1', srdIndex: 'goblin', customName: false },
                { name: 'Snotfang the Goblin King', srdIndex: 'goblin', customName: true },
            ],
            state: baseState,
            party,
            existingCustom: [],
        });

        expect(candidates.map(c => c.name)).toEqual(['Snotfang the Goblin King']);
        expect(candidates[0].srdIndex).toBe('goblin');
    });

    it('includes character label, dialogue lines, location, and narration in the prompt input', () => {
        const promptInput = buildImprovisedPortraitInput(
            {
                name: 'Outraged Farmer',
                subject: 'custom:outraged-farmer',
                lines: [{ direction: 'sputtering', text: '"That is our drinking water!"' }],
            },
            {
                playerSpeaker: 'Poop Man',
                playerText: 'I cause chaos at the well!',
                dmText: 'An old farmer drops his bucket.\n**Outraged Farmer** *(sputtering)*: "That is our drinking water!"',
                state: baseState,
            },
        );
        expect(promptInput).toContain('Outraged Farmer');
        expect(promptInput).toContain('(sputtering)');
        expect(promptInput).toContain('Millhaven');
        expect(promptInput).toContain('An old farmer drops his bucket.');
    });
});

describe('live improvised character portraits on Table', () => {
    const generate = vi.fn<(req: ImageRequest) => Promise<Buffer>>();
    const replies: Reply[] = [];
    const llm = scriptedLlm(() => replies.shift() ?? { text: '' });
    let game: GameServer;
    let server: Server;
    let base: string;
    let dir: string;
    let client: TestClient;
    let campaignId: string;
    let sessionId: string;
    let heroId: string;

    async function apiRequest<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
        const response = await fetch(`${base}/api${path}`, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: response.status, body: await response.json() as T };
    }

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'improvised-portraits-'));
        game = createGameServer({
            dataDir: dir,
            llm: llm.binding,
            npcBrain: null,
            tts: null,
            images: { name: 'fake', supportsEdit: true, generate },
            portraitSize: 64,
            locationPictures: false,
            combatPictures: false,
            scenePictures: false,
            autoScenePictures: false,
            arenaBackgrounds: false,
        });
        const app = express();
        app.use('/api', game.router);
        server = createServer(app);
        game.attachWebSocket(server, '/ws');
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    beforeEach(async () => {
        replies.length = 0;
        llm.calls.length = 0;
        generate.mockReset().mockResolvedValue(TINY_PNG);
        const created = await apiRequest<{ campaign: { id: string } }>('POST', '/campaigns/from-template', { templateId: 'goblin_cave' });
        campaignId = created.body.campaign.id;
        const hero = await apiRequest<{ character: { id: string } }>('POST', '/characters', {
            name: 'Poop Man', race: 'Human', class: 'Fighter',
        });
        heroId = hero.body.character.id;
        const sess = await apiRequest<{ session: { id: string } }>('POST', `/campaigns/${campaignId}/sessions`, { title: 'Test' });
        sessionId = sess.body.session.id;
        client?.close();
        client = await TestClient.connect(base.replace('http:', 'ws:') + '/ws');
        client.send({ type: 'hello', clientId: 'test-client-1234', name: 'Poop Man' });
        await client.waitFor('welcome');
        client.send({ type: 'join', sessionId, characterId: heroId });
        await client.waitFor('table');
    });

    afterAll(async () => {
        client?.close();
        game?.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
    });

    it('invents a prompt on the spot, paints the portrait, broadcasts it live, persists it, and does not regenerate on later turns', async () => {
        const aiPrompt = 'A sun-weathered, red-faced medieval peasant farmer in his sixties with wild tufts of grey hair under a crooked straw hat, bushy knitted eyebrows, dirt-smudged cheeks, and a patched linen tunic with rope suspenders, clutching a wooden bucket handle. Head and shoulders fantasy character portrait, expressive painterly tabletop RPG illustration, warm village afternoon light against a dark atmospheric background.';

        // 1st LLM call: DM narration introducing Outraged Farmer.
        replies.push({
            text: 'An old farmer drops his bucket and stares in disbelief.\n\n**Outraged Farmer** *(sputtering)*: "That is our drinking water!"\n\n**Elder Maren** *(flat)*: "Twelve hours."',
        });
        // 2nd LLM call: on-the-spot portrait prompt invention for Outraged Farmer.
        replies.push({ text: aiPrompt });

        const since = client.mark();
        client.send({ type: 'say', text: 'I cause chaos at the well!' });
        await client.waitFor('dm_done', () => true, since);

        // Wait for the improvised portrait to finish generating and broadcast.
        const finished = await client.waitFor(
            'campaign_portraits',
            m => m.campaignId === campaignId
                && m.portraits.some(p => p.subject === 'custom:outraged-farmer' && !p.generating && p.portraits.some(v => v.key === 'main')),
            since,
        );

        const farmer = finished.portraits.find(p => p.subject === 'custom:outraged-farmer')!;
        expect(farmer.name).toBe('Outraged Farmer');
        expect(farmer.appearance).toBe(aiPrompt);
        expect(farmer.enabled).toBe(true);
        expect(farmer.portraits).toHaveLength(1);
        expect(farmer.portraits[0].key).toBe('main');

        // Only Outraged Farmer was painted (Elder Maren is a template NPC and was skipped).
        expect(generate).toHaveBeenCalledTimes(1);
        expect(generate.mock.calls[0][0].prompt).toContain(aiPrompt);
        expect(generate.mock.calls[0][0].prompt).not.toContain('calm, attentive neutral expression');

        // Image is served over HTTP.
        const imgRes = await fetch(`${base}${farmer.portraits[0].url}`);
        expect(imgRes.status).toBe(200);
        expect(Buffer.from(await imgRes.arrayBuffer())).toEqual(TINY_PNG);

        // Persisted in REST campaign portrait list & editable/regenerable like any NPC portrait.
        const listRes = await apiRequest<{ portraits: CampaignPortrait[] }>('GET', `/campaigns/${campaignId}/portraits`);
        expect(listRes.body.portraits.map(p => p.name)).toEqual([
            'Dungeon Master', 'Elder Maren', 'Brin the Smith', 'Outraged Farmer',
        ]);

        // ScenePictures resolves the improvised NPC's saved appearance too.
        const briefInput = buildSceneBriefInput(
            { caption: 'Town Square', description: 'Outraged Farmer points angrily at Poop Man.', characters: ['Outraged Farmer'] },
            { state: game.db.loadGameState(campaignId), party: game.db.getCampaignCharacters(campaignId), campaignId },
            { store: game.store, campaignId },
        );
        expect(briefInput).toContain('Outraged Farmer:');
        expect(briefInput).toContain('crooked straw hat');

        // Editing appearance preserves the custom NPC name.
        const updated = await apiRequest<{ portraits: CampaignPortrait[] }>('PUT', `/campaigns/${campaignId}/portraits`, {
            subject: 'custom:outraged-farmer',
            appearance: 'A very grumpy farmer holding a pitchfork',
        });
        expect(updated.status).toBe(200);
        expect(updated.body.portraits.find(p => p.subject === 'custom:outraged-farmer')?.name).toBe('Outraged Farmer');

        // Second turn where Outraged Farmer speaks again: does NOT regenerate a duplicate portrait!
        generate.mockClear();
        const callsBefore = llm.calls.length;
        replies.push({ text: '**Outraged Farmer** *(pointing, disgusted)*: "I saw the big one!"' });
        const since2 = client.mark();
        client.send({ type: 'say', text: 'It was not me!' });
        await client.waitFor('dm_done', () => true, since2);
        await new Promise(r => setTimeout(r, 100));
        expect(llm.calls.length).toBe(callsBefore + 1);
        expect(generate).not.toHaveBeenCalled();
    });

    it('generates a portrait for custom-named enemies spawned via spawn_enemies', async () => {
        const militiaPrompt = 'A grim-faced village militia guard in dented boiled leather and an iron kettle helm, clutching a pitchfork-turned-spear. Head and shoulders fantasy portrait, painterly RPG art, dark atmospheric background.';

        // Turn calls spawn_enemies with a custom display_name, then narrates.
        replies.push({
            toolCalls: [{
                name: 'spawn_enemies',
                args: { enemies: [{ name: 'Guard', count: 2, display_name: 'Millhaven Militia' }] },
            }],
        });
        replies.push({ text: 'Two angry villagers with pitchforks step forward.' });
        // Background portrait prompt call for Millhaven Militia.
        replies.push({ text: militiaPrompt });

        const since = client.mark();
        client.send({ type: 'say', text: 'I threaten the town!' });
        await client.waitFor('dm_done', () => true, since);

        const finished = await client.waitFor(
            'campaign_portraits',
            m => m.campaignId === campaignId
                && m.portraits.some(p => p.subject === 'custom:millhaven-militia' && !p.generating && p.portraits.some(v => v.key === 'main')),
            since,
        );

        const militia = finished.portraits.find(p => p.subject === 'custom:millhaven-militia')!;
        expect(militia.name).toBe('Millhaven Militia');
        expect(militia.appearance).toBe(militiaPrompt);
        expect(generate).toHaveBeenCalledTimes(1);
    });
});
