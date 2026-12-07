import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient } from './helpers';

let game: GameServer;
let server: Server;
let wsUrl: string;
let dir: string;

const llm = scriptedLlm(ctx => {
    if (ctx.systemPrompt?.includes('Pick the single best facial expression')) {
        return { text: 'laughing' };
    }
    if (ctx.tools?.some(t => t.name === 'reply_to_party')) {
        return {
            toolCalls: [{
                name: 'reply_to_party',
                args: { text: 'Okay that actually got a chuckle out of me.', tone: 'amused', expression: 'skeptical' },
            }],
        };
    }
    return { text: 'The tavern chuckles along.' };
});

beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'portrait-classifier-'));
    game = createGameServer({
        dataDir: dir,
        llm: llm.binding,
        images: null,
        locationPictures: false,
        combatPictures: false,
        scenePictures: false,
        arenaBackgrounds: false,
    });
    const app = express();
    app.use('/api', game.router);
    server = createServer(app);
    game.attachWebSocket(server, '/ws');
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    wsUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
});

afterAll(async () => {
    game?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
});

it('classifies player messages asynchronously and uses explicit ally expression choices', async () => {
    const campaignId = game.db.createCampaign({ name: 'Expression Test' }).id;
    const heroId = game.db.createCharacter({ name: 'Poop Man', race: 'Human', class: 'Fighter' }).id;
    const allyId = game.db.createCharacter({ name: 'WizardGuy', race: 'Elf', class: 'Wizard' }).id;

    game.db.addCharacterToCampaign(campaignId, heroId);
    game.db.addCharacterToCampaign(campaignId, allyId);
    game.db.setAutoCombat(campaignId, allyId, true);

    game.store.upsertPortrait({ character_id: heroId, variant_key: 'main', description: 'Neutral', file_path: 'portraits/hero-main.png' });
    game.store.upsertPortrait({ character_id: heroId, variant_key: 'laughing', description: 'Laughing', file_path: 'portraits/hero-laughing.png' });
    game.store.upsertPortrait({ character_id: allyId, variant_key: 'main', description: 'Neutral', file_path: 'portraits/ally-main.png' });
    game.store.upsertPortrait({ character_id: allyId, variant_key: 'skeptical', description: 'Skeptical', file_path: 'portraits/ally-skeptical.png' });

    const sessionId = game.store.createSession(campaignId, 'Expression Test');
    const client = await TestClient.connect(wsUrl);
    try {
        client.send({ type: 'hello', clientId: 'portrait-test-player-1', name: 'Poop Man' });
        await client.waitFor('welcome', () => true, 0, 1000);
        client.send({ type: 'join', sessionId, characterId: heroId });
        await client.waitFor('table', () => true, 0, 1000);

        const since = client.mark();
        client.send({ type: 'say', text: 'Hey WizardGuy, let me tell you a super funny joke!' });

        const playerMsg = await client.waitFor('player_message', m => m.speaker === 'Poop Man', since, 1500);
        expect(playerMsg.portraitUrl).toContain('hero-main.png');

        // Background classifier emits a live player_portrait update and persists it for reload.
        const portraitUpdate = await client.waitFor('player_portrait', m => m.messageId === playerMsg.messageId, since, 1500);
        expect(portraitUpdate.portraitUrl).toContain('hero-laughing.png');
        expect(game.store.getPlayerSpeech(playerMsg.messageId!)?.portraitUrl).toContain('hero-laughing.png');

        // Addressed AI ally uses its tool-returned expression directly on player_message.
        const allyMsg = await client.waitFor('player_message', m => m.speaker === 'WizardGuy', since, 1500);
        expect(allyMsg.portraitUrl).toContain('ally-skeptical.png');
    } finally {
        client.close();
    }
});
