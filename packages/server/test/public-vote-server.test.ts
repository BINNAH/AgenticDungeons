import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NpcBrain } from '@agentic-dungeons/engine';
import { createGameServer, type GameServer } from '../src/app';
import { scriptedLlm, TestClient, type Reply } from './helpers';

let dir: string, ws: string, campaignId: string, sessionId: string, ariaId: string, bramId: string, miraId: string;
let game: GameServer, server: Server;
let llm: ReturnType<typeof scriptedLlm>;
const clients: TestClient[] = [];
const replies: Reply[] = [];
const decideAllyVote = vi.fn();

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-public-vote-'));
    replies.length = 0;
    decideAllyVote.mockReset();
    llm = scriptedLlm(() => replies.shift() ?? { text: 'The vote is settled!' });
    const npcBrain: NpcBrain = {
        decideEnemyAction: async () => null,
        decideAllyAction: async () => null,
        decideAllyVote,
    };
    game = createGameServer({
        dataDir: dir,
        llm: llm.binding,
        npcBrain,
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
    ws = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

    campaignId = game.db.createCampaign({ name: 'Well Vote' }).id;
    const stats = { str: 14, dex: 10, con: 14, int: 12, wis: 14, cha: 10 };
    ariaId = game.db.createCharacter({ name: 'Aria', class: 'Fighter', stats }).id;
    bramId = game.db.createCharacter({ name: 'Bram', class: 'Wizard', stats }).id;
    miraId = game.db.createCharacter({ name: 'Mira', class: 'Cleric', stats }).id;
    for (const id of [ariaId, bramId, miraId]) game.db.addCharacterToCampaign(campaignId, id);
    game.db.setAutoCombat(campaignId, miraId, true);
    sessionId = game.store.createSession(campaignId, 'Well Vote');
});

afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    game.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
});

async function seat(clientId: string, characterId?: string) {
    const client = await TestClient.connect(ws);
    clients.push(client);
    client.send({ type: 'hello', clientId: `vote-${clientId}` });
    const { playerId } = await client.waitFor('welcome');
    client.send({ type: 'join', sessionId, characterId });
    const table = await client.waitFor('table');
    return { client, playerId, table };
}

it('runs a live multiplayer public vote with AI ally voting, seat enforcement, and reconnect sync', async () => {
    decideAllyVote.mockResolvedValue({ optionId: 'opt_2', reason: 'Please no, we drink from that well.' });

    const { client: alice } = await seat('alice', ariaId);
    const { client: bob } = await seat('bob', bramId);
    const { client: spectator } = await seat('spectator');

    replies.push({
        toolCalls: [{
            name: 'call_vote',
            args: {
                question: 'Let Poop Man poop in the well again?',
                options: ['Yes, let him', 'No, stop him'],
                include_ai_allies: true,
            },
        }],
    });

    alice.send({ type: 'say', text: 'Should we let him poop in the well? Let us vote!' });

    const open = (await alice.waitFor('public_vote', m => !!m.prompt)).prompt!;
    expect(open.question).toBe('Let Poop Man poop in the well again?');
    expect(open.options.map(o => o.label)).toEqual(['Yes, let him', 'No, stop him']);
    expect(open.entries.map(e => ({ name: e.name, kind: e.kind }))).toEqual([
        { name: 'Aria', kind: 'human' },
        { name: 'Bram', kind: 'human' },
        { name: 'Mira', kind: 'ai' },
    ]);

    // Spectator cannot cast a vote for Aria.
    spectator.send({ type: 'cast_vote', voteId: open.id, voterId: ariaId, optionId: 'opt_1' });
    expect((await spectator.waitFor('error')).error).toContain('own character');

    // Bob cannot vote for Aria either.
    bob.send({ type: 'cast_vote', voteId: open.id, voterId: ariaId, optionId: 'opt_1' });
    expect((await bob.waitFor('error')).error).toContain('own character');

    // Wait for AI ally Mira's ballot to arrive live.
    const withAi = (await alice.waitFor('public_vote', m => !!m.prompt?.entries.some(e => e.voterId === miraId && e.voted))).prompt!;
    expect(withAi.entries.find(e => e.voterId === miraId)).toMatchObject({
        optionId: 'opt_2',
        reason: 'Please no, we drink from that well.',
        thinking: false,
    });

    // Alice casts her vote, then switches before Bob finishes!
    alice.send({ type: 'cast_vote', voteId: open.id, voterId: ariaId, optionId: 'opt_1' });
    await bob.waitFor('public_vote', m => m.prompt?.entries.find(e => e.voterId === ariaId)?.optionId === 'opt_1');

    // Reconnecting player receives the active publicVote snapshot immediately on join.
    bob.close();
    const { client: bobBack, table: rejoinTable } = await seat('bob', bramId);
    expect(rejoinTable.publicVote?.id).toBe(open.id);
    expect(rejoinTable.publicVote?.entries.find(e => e.voterId === ariaId)?.optionId).toBe('opt_1');

    // Bob casts the final ballot -> vote resolves and DM finishes turn.
    bobBack.send({ type: 'cast_vote', voteId: open.id, voterId: bramId, optionId: 'opt_2' });

    const ended = await alice.waitFor('tool_end', m => m.name === 'call_vote');
    expect(ended.isError).toBe(false);
    expect(ended.voteResult).toMatchObject({
        outcome: 'winner',
        winnerOptionIds: ['opt_2'],
        tallies: { opt_1: 1, opt_2: 2 },
    });
    expect(ended.result).toContain('No, stop him wins (2 votes)');
    expect(ended.result).toContain('Mira: "Please no, we drink from that well."');

    await alice.waitFor('dm_done');
});

it('auto-abstains absent human voters and cancels cleanly on abort', async () => {
    const { client: alice } = await seat('alice', ariaId);
    // Bram is NOT seated -> marked away automatically so Aria can decide alone.
    replies.push({
        toolCalls: [{
            name: 'call_vote',
            args: {
                question: 'Take Elder Maren\'s quest?',
                options: ['Accept', 'Decline'],
                include_ai_allies: false,
            },
        }],
    });
    alice.send({ type: 'say', text: 'Vote on the quest!' });
    const prompt = (await alice.waitFor('public_vote', m => !!m.prompt)).prompt!;
    expect(prompt.entries.find(e => e.voterId === bramId)).toMatchObject({ voted: true, away: true, optionId: null });
    expect(prompt.entries.some(e => e.voterId === miraId)).toBe(false);

    // Abort cancels the open vote cleanly and clears the prompt.
    alice.send({ type: 'abort' });
    await alice.waitFor('public_vote', m => m.prompt === null);
    await alice.waitFor('busy', m => m.busy === false);
});
