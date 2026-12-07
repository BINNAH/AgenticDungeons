import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState, ServerMessage, TurnCheckpointSummary } from '../src/lib/types';

const mocks = vi.hoisted(() => {
    const listeners: ((message: ServerMessage) => void)[] = [];
    return {
        receive: (message: ServerMessage) => { for (const l of listeners) l(message); },
        listeners,
        send: vi.fn(),
        session: vi.fn(),
        campaign: vi.fn(),
    };
});

vi.mock('../src/lib/socket', () => ({
    socket: {
        playerId: 'alice',
        state: 'open',
        send: mocks.send,
        join: vi.fn(),
        leave: vi.fn(),
        onStateChange: vi.fn(() => () => {}),
        subscribe: (listener: (message: ServerMessage) => void) => {
            mocks.listeners.push(listener);
            return () => {};
        },
    },
}));
vi.mock('../src/lib/api', () => ({ api: { session: mocks.session, campaign: mocks.campaign } }));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({ play: vi.fn(), stop: vi.fn(), unlock: vi.fn() }),
}));

import { usePlay } from '../src/store/play';
import { useSettings } from '../src/store/settings';
import { enqueueAnimation, useAnimations } from '../src/store/animation';
import { resetDice } from '../src/dice/presentation';
import { DmMessage, PlayerLine } from '../src/play/items';

const game: GameState = { combat: null, enemies: [], currentLocationId: 'millhaven' };
const cp1: TurnCheckpointSummary = { id: 'cp-1', messageIndex: 0, speaker: 'Aria', playerText: 'I look around.', createdAt: 100 };
const cp2: TurnCheckpointSummary = { id: 'cp-2', messageIndex: 2, speaker: 'Aria', playerText: 'I walk north.', createdAt: 200 };

describe('checkpoints store and UI', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        mocks.session.mockResolvedValue({ session: { campaign_id: 'camp', title: 'Checkpoints' }, transcript: [], busy: false });
        mocks.campaign.mockResolvedValue({ campaign: { name: 'Campaign' }, characters: [], gameState: game, scene: null, tts: { enabled: false } });
        useSettings.setState({ dice: 'full', voice: false, sfx: false, dmThinking: 'hidden' });
        await usePlay.getState().open('session-cp');
    });

    afterEach(() => {
        usePlay.getState().close();
        resetDice();
    });

    it('tracks checkpoints from table and checkpoints events and sends retry/undo/rewind commands', () => {
        mocks.receive({
            type: 'table',
            sessionId: 'session-cp',
            campaignId: 'camp',
            players: [],
            busy: false,
            gameState: game,
            scene: null,
            checkpoints: [cp1],
        });
        expect(usePlay.getState().checkpoints).toEqual([cp1]);

        mocks.receive({ type: 'checkpoints', checkpoints: [cp1, cp2] });
        expect(usePlay.getState().checkpoints).toEqual([cp1, cp2]);

        usePlay.getState().retryTurn();
        usePlay.getState().undoTurn();
        usePlay.getState().rewind(cp1.id);
        expect(mocks.send).toHaveBeenNthCalledWith(1, { type: 'retry_turn' });
        expect(mocks.send).toHaveBeenNthCalledWith(2, { type: 'undo_turn' });
        expect(mocks.send).toHaveBeenNthCalledWith(3, { type: 'rewind', checkpointId: 'cp-1' });
    });

    it('rebuilds transcript, replaces truncated media, resets animations, and restores draft only for the sender on restored', () => {
        mocks.receive({
            type: 'table',
            sessionId: 'session-cp',
            campaignId: 'camp',
            players: [],
            busy: false,
            gameState: { ...game, currentLocationId: 'forest_trail' },
            scene: null,
            checkpoints: [cp1, cp2],
            combatPictures: [{ toolCallId: 't-old', eventIndex: 0, kind: 'opening', caption: 'Old', status: 'ready', url: '/old.png' }],
            scenePictures: [{ toolCallId: 't-gone', caption: 'Gone', status: 'ready', url: '/gone.png' }],
            arenaBackgrounds: [{ toolCallId: 't-gone', location: 'Forest', status: 'ready', url: '/arena.png' }],
        });
        enqueueAnimation('t-gone');
        mocks.receive({ type: 'player_message', messageId: 'm1', messageIndex: 0, playerId: 'alice', speaker: 'Aria', text: 'I look around.', portraitUrl: null, timestamp: 1 });
        mocks.receive({ type: 'player_message', messageId: 'm2', messageIndex: 2, playerId: 'alice', speaker: 'Aria', text: 'I walk north.', portraitUrl: null, timestamp: 2 });

        // Another player's undo does not overwrite Alice's draft
        mocks.receive({
            type: 'restored',
            transcript: [
                { kind: 'player', speaker: 'Aria', text: 'I look around.', timestamp: 1, messageIndex: 0 },
                { kind: 'dm', text: 'The tavern is warm.', timestamp: 2 },
            ],
            gameState: game,
            scene: null,
            checkpoints: [cp1],
            combatPictures: [],
            scenePictures: [],
            arenaBackgrounds: [],
            restoreDraft: { playerId: 'bob', text: 'Not for Alice' },
        });
        expect(usePlay.getState().restoredDraft).toBeNull();
        expect(usePlay.getState().items).toHaveLength(2);
        expect(usePlay.getState().items[0]).toMatchObject({ kind: 'player', messageIndex: 0, text: 'I look around.' });
        expect(usePlay.getState().checkpoints).toEqual([cp1]);
        expect(usePlay.getState().gameState?.currentLocationId).toBe('millhaven');
        expect(usePlay.getState().combatPictures).toEqual({});
        expect(usePlay.getState().scenePictures).toEqual({});
        expect(usePlay.getState().arenaBackgrounds).toEqual({});
        expect(useAnimations.getState().queue).toEqual([]);

        // Alice's own undo populates restoredDraft with an incrementing seq
        mocks.receive({
            type: 'restored',
            transcript: [],
            gameState: game,
            scene: null,
            checkpoints: [],
            combatPictures: [],
            scenePictures: [],
            arenaBackgrounds: [],
            restoreDraft: { playerId: 'alice', text: 'I look around.' },
        });
        const draft1 = usePlay.getState().restoredDraft;
        expect(draft1).toEqual({ seq: expect.any(Number), text: 'I look around.' });

        // A second undo with the same text bumps seq so Composer re-applies it
        mocks.receive({
            type: 'restored',
            transcript: [],
            gameState: game,
            scene: null,
            checkpoints: [],
            combatPictures: [],
            scenePictures: [],
            arenaBackgrounds: [],
            restoreDraft: { playerId: 'alice', text: 'I look around.' },
        });
        expect(usePlay.getState().restoredDraft!.seq).toBeGreaterThan(draft1!.seq);
    });

    it('offers checkpoint action menus on completed turns even without voice', () => {
        const dmHtml = renderToStaticMarkup(
            createElement(DmMessage, {
                item: { kind: 'dm', key: 'dm-1', text: 'A cold wind blows.', thinking: '', streaming: false, timestamp: 2 },
                turnActions: { onRetry: () => {}, onUndo: () => {} },
            }),
        );
        expect(dmHtml).toContain('aria-label="DM response actions"');
        expect(dmHtml).not.toContain('aria-label="Retry turn"');
        expect(dmHtml).not.toContain('aria-label="Undo turn"');

        const streamingHtml = renderToStaticMarkup(
            createElement(DmMessage, {
                item: { kind: 'dm', key: 'dm-2', text: 'A cold…', thinking: '', streaming: true, timestamp: 3 },
                turnActions: { onRetry: () => {}, onUndo: () => {} },
            }),
        );
        expect(streamingHtml).not.toContain('aria-label="Retry turn"');
        expect(streamingHtml).not.toContain('aria-label="Undo turn"');
        expect(streamingHtml).not.toContain('aria-label="DM response actions"');

        const playerHtml = renderToStaticMarkup(
            createElement(PlayerLine, {
                item: { kind: 'player', key: 'p-1', speaker: 'Aria', text: 'I look around.', portraitUrl: null, playerId: 'alice', timestamp: 1, messageIndex: 0 },
                mine: true,
                portraitUrl: null,
                onRewind: () => {},
            }),
        );
        expect(playerHtml).toContain('aria-label="Actions for Aria"');
        expect(playerHtml).not.toContain('Rewind to before this turn');
    });
});
