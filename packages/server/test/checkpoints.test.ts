/**
 * Turn checkpoints: Retry, Undo, and Go Back in Time (Rewind).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@mariozechner/pi-ai';
import type { StreamFn } from '@mariozechner/pi-agent-core';
import { createGameServer, type GameServer } from '../src/app';
import type { LlmBinding } from '../src/llm';
import { FAKE_MODEL, TestClient, type Reply } from './helpers';

const dmScript: (Reply | ((ctx: Context) => Promise<Reply>))[] = [];
const llmCalls: Context[] = [];
let toolSeq = 0;

const streamFn: StreamFn = (m, context) => {
    llmCalls.push({ systemPrompt: context.systemPrompt, messages: [...context.messages], tools: context.tools });
    const next = dmScript.shift() ?? { text: '(default reply)' };
    const stream = createAssistantMessageEventStream();
    void (async () => {
        const reply = typeof next === 'function' ? await next(context) : next;
        const content: AssistantMessage['content'] = [];
        if (reply.text) content.push({ type: 'text', text: reply.text });
        for (const call of reply.toolCalls ?? []) {
            content.push({ type: 'toolCall', id: `cp_call_${++toolSeq}`, name: call.name, arguments: call.args });
        }
        const message: AssistantMessage = {
            role: 'assistant',
            content,
            api: m.api,
            provider: m.provider,
            model: m.id,
            usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: reply.toolCalls?.length ? 'toolUse' : 'stop',
            timestamp: Date.now(),
        };
        stream.push({ type: 'start', partial: { ...message, content: [] } });
        if (reply.text) {
            stream.push({ type: 'text_start', contentIndex: 0, partial: message });
            stream.push({ type: 'text_delta', contentIndex: 0, delta: reply.text, partial: message });
            stream.push({ type: 'text_end', contentIndex: 0, content: reply.text, partial: message });
        }
        stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
    })();
    return stream;
};

const llm: LlmBinding = { getModel: () => FAKE_MODEL, getApiKey: () => 'test-key', streamFn };

let dataDir: string;
let game: GameServer;
let server: Server;
let base: string;
let wsUrl: string;

async function api<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: (type.includes('json') ? await res.json() : await res.text()) as T };
}

async function setupTable() {
    const campaign = await api('POST', '/campaigns/from-template', { templateId: 'goblin_cave' });
    const campaignId: string = campaign.body.campaign.id;
    const aria = await api('POST', '/characters', {
        name: 'Aria',
        race: 'human',
        class: 'fighter',
        stats: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
    });
    const ariaId: string = aria.body.character.id;
    await api('POST', `/campaigns/${campaignId}/characters`, { characterId: ariaId });
    const session = await api('POST', `/campaigns/${campaignId}/sessions`);
    const sessionId: string = session.body.session.id;

    const client = await TestClient.connect(wsUrl);
    client.send({ type: 'hello', clientId: `client-${sessionId.slice(0, 8)}`, name: 'Alice' });
    const welcome = await client.waitFor('welcome');
    client.send({ type: 'join', sessionId, characterId: ariaId });
    const table = await client.waitFor('table');
    return { campaignId, sessionId, ariaId, client, playerId: welcome.playerId, table };
}

beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-checkpoints-'));
    game = createGameServer({
        dataDir,
        llm,
        npcBrain: null,
        tts: null,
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
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
});

afterAll(async () => {
    game.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
});

describe('turn checkpoints', () => {
    it('creates checkpoints on player turns and undo_turn restores HP, gold, gameState, transcript, and composer draft', async () => {
        const { campaignId, sessionId, ariaId, client, playerId, table } = await setupTable();
        try {
            expect(table.checkpoints).toEqual([]);
            const initialChar = game.db.getCharacter(ariaId)!;
            const initialHp = initialChar.hp_current!;
            const initialGold = initialChar.inventory?.gold ?? 0;

            // Turn 1: DM runs move_to + scene_note; also mutate Aria's HP & gold during the turn's effects.
            dmScript.push(
                { toolCalls: [{ name: 'move_to', args: { location: 'forest_trail' } }] },
                { text: 'You head down the forest trail.' },
            );

            const m1 = client.mark();
            client.send({ type: 'say', text: 'I walk to the forest trail.' });
            const pMsg = await client.waitFor('player_message', () => true, m1);
            expect(pMsg.messageIndex).toBe(0);
            const cps1 = await client.waitFor('checkpoints', () => true, m1);
            expect(cps1.checkpoints).toHaveLength(1);
            expect(cps1.checkpoints[0]).toMatchObject({
                messageIndex: 0,
                speaker: 'Aria',
                playerText: 'I walk to the forest trail.',
            });
            await client.waitFor('busy', m => !m.busy, m1);

            // Confirm state changed after Turn 1 (plus simulate HP damage and gold spent during Turn 1)
            expect(game.db.loadGameState(campaignId).currentLocationId).toBe('forest_trail');
            game.db.setHpCurrent(ariaId, Math.max(1, initialHp - 5));
            const damagedChar = game.db.getCharacter(ariaId)!;
            game.db.updateCharacter(ariaId, {
                inventory: { ...(damagedChar.inventory ?? { equipped: {}, items: [], gold: 0 }), gold: initialGold + 99 },
            });

            // Undo Turn 1
            const mUndo = client.mark();
            client.send({ type: 'undo_turn' });
            const restored = await client.waitFor('restored', () => true, mUndo);
            const charUpdated = await client.waitFor('character_updated', m => m.character.id === ariaId, mUndo);

            expect(restored.transcript).toEqual([]);
            expect(restored.checkpoints).toEqual([]);
            expect(restored.gameState.currentLocationId).toBe('millhaven');
            expect(restored.restoreDraft).toEqual({ playerId, text: 'I walk to the forest trail.' });
            expect(charUpdated.character.hp_current).toBe(initialHp);
            expect(charUpdated.character.inventory?.gold).toBe(initialGold);

            // DB matches restored state too
            expect(game.db.loadGameState(campaignId).currentLocationId).toBe('millhaven');
            expect(game.db.getCharacter(ariaId)!.hp_current).toBe(initialHp);
            expect(game.db.getCharacter(ariaId)!.inventory?.gold).toBe(initialGold);
            expect(game.store.getSession(sessionId)!.messages).toEqual([]);
            expect(game.store.listCheckpoints(sessionId)).toEqual([]);
        } finally {
            client.close();
        }
    });

    it('retry_turn restores state before the latest turn and re-runs the scripted DM cleanly', async () => {
        const { campaignId, sessionId, ariaId, client } = await setupTable();
        try {
            // Turn 1: DM writes a scene note and replies with first version
            dmScript.push(
                { toolCalls: [{ name: 'scene_note', args: { add: 'First attempt note' } }] },
                { text: 'First attempt narration.' },
            );
            const m1 = client.mark();
            client.send({ type: 'say', text: 'I inspect the tavern notice board.' });
            await client.waitFor('busy', m => !m.busy, m1);
            expect(game.db.loadGameState(campaignId).notes?.map(n => n.text)).toContain('First attempt note.');
            game.db.setHpCurrent(ariaId, 3);

            // Retry Turn 1: scripted DM replies with a fresh response (no scene note this time)
            dmScript.push({ text: 'Second attempt narration — much better!' });
            const mRetry = client.mark();
            client.send({ type: 'retry_turn' });
            const restored = await client.waitFor('restored', () => true, mRetry);
            expect(restored.restoreDraft).toBeUndefined();
            expect(restored.transcript).toEqual([]);

            await client.waitFor('dm_done', () => true, mRetry);
            await client.waitFor('busy', m => !m.busy, mRetry);

            // State from first attempt was rolled back before second attempt ran
            expect(game.db.loadGameState(campaignId).notes ?? []).toEqual([]);
            expect(game.db.getCharacter(ariaId)!.hp_current).toBe(game.db.getCharacter(ariaId)!.hp_max);

            // Transcript now has only the regenerated reply
            const sess = await api('GET', `/sessions/${sessionId}`);
            const dmTexts = sess.body.transcript.filter((e: any) => e.kind === 'dm').map((e: any) => e.text);
            expect(dmTexts).toEqual(['Second attempt narration — much better!']);
            expect(game.store.listCheckpoints(sessionId)).toHaveLength(1);
        } finally {
            client.close();
        }
    });

    it('rewind restores an earlier turn, truncates later messages/checkpoints/media, and revives a dead PC', async () => {
        const { campaignId, sessionId, ariaId, client } = await setupTable();
        try {
            const initialHp = game.db.getCharacter(ariaId)!.hp_max!;

            // Turn 1: simple reply with a tool call whose media should survive rewinding to Turn 2
            dmScript.push(
                { toolCalls: [{ name: 'scene_note', args: { add: 'Kept from turn 1' } }] },
                { text: 'Turn 1 complete.' },
            );
            const m1 = client.mark();
            client.send({ type: 'say', text: 'Turn 1 action' });
            await client.waitFor('busy', m => !m.busy, m1);

            const turn1Messages = game.store.getSession(sessionId)!.messages;
            const turn1ToolCallId = (turn1Messages.find((m: any) => m.role === 'toolResult') as any).toolCallId as string;

            // Attach media to Turn 1's tool call and a summary before Turn 2
            game.store.saveScenePicture({
                sessionId,
                toolCallId: turn1ToolCallId,
                caption: 'Turn 1 art',
                status: 'ready',
                file: 'turn1.png',
            });
            const summaryBeforeTurn2 = { text: 'Summary before turn 2', messagesCovered: turn1Messages.length, createdAt: 1000 };
            game.store.saveSummary(sessionId, summaryBeforeTurn2);

            // Turn 2: move to forest_trail + create checkpoint 2
            dmScript.push(
                { toolCalls: [{ name: 'move_to', args: { location: 'forest_trail' } }] },
                { text: 'Turn 2 complete.' },
            );
            const m2 = client.mark();
            client.send({ type: 'say', text: 'Turn 2 action' });
            await client.waitFor('busy', m => !m.busy, m2);

            const turn2Messages = game.store.getSession(sessionId)!.messages;
            const turn2ToolCallId = ([...turn2Messages].reverse().find((m: any) => m.role === 'toolResult') as any).toolCallId as string;

            // Attach media + newer summary + kill Aria in Turn 2/3
            game.store.saveScenePicture({
                sessionId,
                toolCallId: turn2ToolCallId,
                caption: 'Turn 2 art',
                status: 'ready',
                file: 'turn2.png',
            });
            game.store.saveCombatPicture({
                sessionId,
                toolCallId: turn2ToolCallId,
                eventIndex: 0,
                kind: 'opening',
                caption: 'Turn 2 fight',
                status: 'ready',
                encounterId: 'enc-1',
                round: 1,
                file: 'fight2.png',
            });
            game.store.saveArenaBackground({
                sessionId,
                toolCallId: turn2ToolCallId,
                location: 'Forest Trail',
                status: 'ready',
                file: 'arena2.png',
            });
            game.store.saveSummary(sessionId, { text: 'Newer summary after turn 2', messagesCovered: turn2Messages.length, createdAt: 2000 });
            game.db.setHpCurrent(ariaId, 0);
            game.db.markCharacterDead(ariaId);

            // Turn 3
            dmScript.push({ text: 'Turn 3 complete.' });
            const m3 = client.mark();
            client.send({ type: 'say', text: 'Turn 3 action' });
            await client.waitFor('busy', m => !m.busy, m3);

            const allCps = game.store.listCheckpoints(sessionId);
            expect(allCps).toHaveLength(3);
            expect(game.db.getCharacter(ariaId)!.died_at).not.toBeNull();
            expect(game.store.listPlayerSpeech(sessionId)).toHaveLength(3);

            // Rewind to checkpoint 2 (right BEFORE Turn 2 ran -> Turn 1 survives, Turn 2 & 3 are gone)
            const cp2 = allCps[1];
            const mRewind = client.mark();
            client.send({ type: 'rewind', checkpointId: cp2.id });
            const restored = await client.waitFor('restored', () => true, mRewind);
            const revived = await client.waitFor('character_updated', m => m.character.id === ariaId, mRewind);

            // Aria is alive again at full HP!
            expect(revived.character.died_at).toBeNull();
            expect(revived.character.hp_current).toBe(initialHp);
            expect(game.db.getCharacter(ariaId)!.died_at).toBeNull();
            expect(game.db.getCharacter(ariaId)!.hp_current).toBe(initialHp);

            // Location and notes reverted to state right before Turn 2
            expect(restored.gameState.currentLocationId).toBe('millhaven');
            expect(restored.gameState.notes?.map(n => n.text)).toEqual(['Kept from turn 1.']);

            // Only Turn 1 checkpoint remains
            expect(restored.checkpoints).toHaveLength(1);
            expect(restored.checkpoints[0].playerText).toBe('Turn 1 action');

            // Only Turn 1 messages & speech remain; Turn 2 media removed while Turn 1 media survives
            expect(restored.transcript.filter(e => e.kind === 'player').map(e => e.text)).toEqual(['Turn 1 action']);
            expect(game.store.listPlayerSpeech(sessionId)).toHaveLength(1);
            expect(game.store.listScenePictures(sessionId).map(p => p.toolCallId)).toEqual([turn1ToolCallId]);
            expect(game.store.listCombatPictures(sessionId)).toEqual([]);
            expect(game.store.listArenaBackgrounds(sessionId)).toEqual([]);

            // Compaction summary restored to what it was before Turn 2
            expect(game.store.loadSummary(sessionId)).toEqual(summaryBeforeTurn2);
        } finally {
            client.close();
        }
    });

    it('refuses undo_turn, retry_turn, and rewind while the DM is busy', async () => {
        const { sessionId, client } = await setupTable();
        try {
            // Turn 1 completes so there is a checkpoint
            dmScript.push({ text: 'First reply.' });
            const m1 = client.mark();
            client.send({ type: 'say', text: 'First turn' });
            await client.waitFor('busy', m => !m.busy, m1);
            const cp1 = game.store.listCheckpoints(sessionId)[0];
            expect(cp1).toBeTruthy();

            // Turn 2 blocks on a deferred promise so table.busy stays true
            let releaseTurn2!: () => void;
            const turn2Gate = new Promise<void>(resolve => { releaseTurn2 = resolve; });
            dmScript.push(async () => {
                await turn2Gate;
                return { text: 'Slow reply done.' };
            });

            const m2 = client.mark();
            client.send({ type: 'say', text: 'Slow turn' });
            await client.waitFor('dm_start', () => true, m2);

            // All three checkpoint actions must be refused while busy
            for (const msg of [
                { type: 'undo_turn' as const },
                { type: 'retry_turn' as const },
                { type: 'rewind' as const, checkpointId: cp1.id },
            ]) {
                const mErr = client.mark();
                client.send(msg);
                const err = await client.waitFor('error', () => true, mErr);
                expect(err.error).toMatch(/wait for the dm|stop/i);
            }

            releaseTurn2();
            await client.waitFor('busy', m => !m.busy, m2);
        } finally {
            client.close();
        }
    });
});
