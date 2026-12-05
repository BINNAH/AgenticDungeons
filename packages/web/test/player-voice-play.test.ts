import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NarrationClip, PlayerSpeech, ServerMessage } from '../src/lib/types';

const mocks = vi.hoisted(() => ({
    receive: (_message: ServerMessage) => {},
    send: vi.fn(), session: vi.fn(), campaign: vi.fn(), narratePlayer: vi.fn(), narrate: vi.fn(),
    played: [] as string[], finish: [] as (() => void)[],
}));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'alice', send: mocks.send, join: vi.fn(), leave: vi.fn(),
    subscribe: (listener: (message: ServerMessage) => void) => { mocks.receive = listener; },
} }));
vi.mock('../src/lib/api', () => ({ api: { session: mocks.session, campaign: mocks.campaign, narratePlayer: mocks.narratePlayer, narrate: mocks.narrate } }));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({
        play: (url: string, done: () => void, _speed?: number, started?: () => void) => { mocks.played.push(url); mocks.finish.push(done); started?.(); },
        stop: vi.fn(), unlock: vi.fn(),
    }),
}));

import { usePlay, useNarration, setDictationActive } from '../src/store/play';
import { useSettings } from '../src/store/settings';
import { enqueueAnimation, finishAnimation } from '../src/store/animation';

beforeEach(async () => {
    vi.clearAllMocks(); mocks.played.length = 0; mocks.finish.length = 0;
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp', title: 'Voices' }, transcript: [], busy: false });
    mocks.campaign.mockResolvedValue({ campaign: { name: 'Campaign' }, characters: [], gameState: { combat: null, enemies: [] }, scene: null, tts: { enabled: true } });
    mocks.narratePlayer.mockImplementation(async (_campaign, _speech, emit: (clip: NarrationClip) => void) => {
        emit({ index: 0, text: 'I say Hello', speaker: 'Aria', url: 'player' });
    });
    useSettings.setState({ voice: true, playerVoice: true, hearSelf: true, dice: 'off', sfx: false });
    await usePlay.getState().open('session');
});
afterEach(() => { usePlay.getState().close(); setDictationActive(false); });

function turn(id = 'turn', playerId = 'alice', speech: Partial<PlayerSpeech> = {}) {
    mocks.receive({ type: 'player_message', messageId: id, playerId, speaker: 'Aria', text: 'I say Hello', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id, characterId: 'character', ...speech } });
    mocks.receive({ type: 'dm_start', turnId: id });
    mocks.receive({ type: 'text_delta', delta: 'Welcome.' });
    mocks.receive({ type: 'tts', turnId: id, index: 0, segment: 0, text: 'Welcome.', url: 'dm' });
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function addressedAllyTurn(withDm: boolean) {
    mocks.narratePlayer.mockImplementation(async (_campaign, speechId: string, emit: (clip: NarrationClip) => void) => {
        emit({ index: 0, text: speechId === 'human' ? 'Mira, you do the talking!' : 'I will handle it.',
            speaker: speechId === 'human' ? 'Aria' : 'Mira', url: speechId });
    });
    mocks.receive({ type: 'player_message', messageId: 'human', playerId: 'alice', speaker: 'Aria',
        text: 'Mira, you do the talking!', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id: 'human', characterId: 'aria' } });
    mocks.receive({ type: 'player_message', messageId: 'ally', playerId: 'ally:mira', speaker: 'Mira',
        text: 'I will handle it.', portraitUrl: null, timestamp: 2 });
    mocks.receive({ type: 'player_speech', speech: { id: 'ally', characterId: 'mira' }, autoPlay: !withDm });
    if (withDm) {
        mocks.receive({ type: 'dm_start', turnId: 'ally', narration: true });
        mocks.receive({ type: 'text_delta', delta: 'The guard nods.' });
        mocks.receive({ type: 'tts', turnId: 'ally', index: 0, segment: 0, text: 'The guard nods.', url: 'dm' });
    }
}

it.each([true, false])('voices the human before the addressed ally, with DM handoff %s', async withDm => {
    addressedAllyTurn(withDm);
    await settle();
    expect(mocks.narratePlayer.mock.calls.map(call => call[1])).toEqual(['human', 'ally']);
    expect(mocks.played).toEqual(['human']);
    expect(useNarration.getState()).toMatchObject({ key: 'human', speech: { speaker: 'Aria' } });
    mocks.finish[0]();
    expect(mocks.played).toEqual(['human', 'ally']);
    expect(useNarration.getState()).toMatchObject({ key: 'ally', speech: { speaker: 'Mira', previous: [] } });
    mocks.finish[1]();
    expect(mocks.played).toEqual(withDm ? ['human', 'ally', 'dm'] : ['human', 'ally']);
    if (withDm) mocks.finish[2]();
    expect(useNarration.getState().speech).toBeNull();

    turn('next');
    await settle();
    expect(mocks.narratePlayer.mock.calls.map(call => call[1])).toEqual(['human', 'ally', 'next']);
});

it.each([true, false])('honors hear-self when an ally replies, with DM handoff %s', async withDm => {
    useSettings.setState({ hearSelf: false });
    addressedAllyTurn(withDm);
    await settle();
    expect(mocks.narratePlayer.mock.calls.map(call => call[1])).toEqual(['ally']);
    expect(mocks.played).toEqual(['ally']);
});

it.each([true, false])('keeps both character voices when the DM is muted, with DM handoff %s', async withDm => {
    useSettings.setState({ voice: false });
    addressedAllyTurn(withDm);
    await settle();
    mocks.finish[0]();
    mocks.finish[1]();
    expect(mocks.played).toEqual(['human', 'ally']);
});

it.each(['busy', 'dm_error', 'table', 'close'] as const)('drops unstarted speech after %s instead of reading it on the next turn', async boundary => {
    mocks.receive({ type: 'player_message', messageId: 'abandoned', playerId: 'alice', speaker: 'Aria',
        text: 'Mira?', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id: 'abandoned', characterId: 'aria' } });
    if (boundary === 'busy') mocks.receive({ type: 'busy', busy: false });
    else if (boundary === 'dm_error') mocks.receive({ type: 'dm_error', error: 'Interrupted' });
    else if (boundary === 'table') mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
        gameState: { combat: null, enemies: [] }, scene: null });
    else { usePlay.getState().close(); await usePlay.getState().open('session'); }
    turn('fresh');
    await settle();
    expect(mocks.narratePlayer.mock.calls.map(call => call[1])).toEqual(['fresh']);
});

it('plays the player message before the DM and stores replay metadata in the transcript', async () => {
    turn(); await settle();
    expect(mocks.narratePlayer).toHaveBeenCalledWith('camp', 'turn', expect.any(Function), expect.any(AbortSignal));
    expect(mocks.played).toEqual(['player']);
    expect(usePlay.getState().items[0]).toMatchObject({ key: 'turn', speech: { characterId: 'character' } });
    expect(useNarration.getState().speech).toMatchObject({ text: 'I say Hello', speaker: 'Aria' });
    mocks.finish[0]();
    expect(mocks.played).toEqual(['player', 'dm']);
    expect(useNarration.getState().speech).toMatchObject({ text: 'Welcome.', previous: [] });
    mocks.finish[1]();
    expect(useNarration.getState().speech).toBeNull();
});

it('retains passage and speaker metadata when replaying a character card or player message', async () => {
    mocks.narrate.mockImplementation(async (_campaign, _text, emit: (clip: NarrationClip) => void) => {
        emit({ index: 0, text: 'Come closer.', speaker: 'Maren', url: 'replay' });
    });
    usePlay.getState().narrate('dm:b1', '**Maren:** "Come closer."');
    expect(useNarration.getState()).toMatchObject({ key: 'dm:b1', speech: { text: 'Come closer.', speaker: 'Maren' } });
    usePlay.getState().narratePlayer('player', { id: 'player', characterId: 'aria' });
    expect(useNarration.getState()).toMatchObject({ key: 'player', speech: { text: 'I say Hello', speaker: 'Aria' } });
    usePlay.getState().stopNarration();
    expect(useNarration.getState().speech).toBeNull();
    await settle();
});

it('plays other players with the DM muted, while own-voice and off preferences suppress requests', async () => {
    useSettings.setState({ voice: false, hearSelf: false });
    turn('own'); await settle();
    expect(mocks.narratePlayer).not.toHaveBeenCalled();
    expect(mocks.played).toEqual([]);
    turn('other', 'bob'); await settle();
    expect(mocks.played).toEqual(['player']);
    useSettings.setState({ playerVoice: false });
    turn('off', 'bob'); await settle();
    expect(mocks.narratePlayer).toHaveBeenCalledTimes(1);
});

it('rejects old-turn clips, honors stop and dictation, and resumes only with a fresh turn', async () => {
    useSettings.setState({ playerVoice: false });
    turn('new');
    mocks.receive({ type: 'tts', turnId: 'old', index: 1, segment: 0, text: 'Late', url: 'late' });
    usePlay.getState().stopNarration();
    mocks.receive({ type: 'tts', turnId: 'new', index: 1, segment: 0, text: 'Stopped', url: 'stopped' });
    setDictationActive(true);
    turn('dictating');
    setDictationActive(false);
    turn('fresh');
    expect(mocks.played).toEqual(['dm', 'dm']);
});

it('sends plain player text without requiring or claiming a message mode', () => {
    usePlay.getState().say('Hello!');
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({ type: 'say', text: 'Hello!' });
});

it('holds post-combat DM narration until the combat animation finishes', () => {
    useSettings.setState({ playerVoice: false });
    turn();
    mocks.receive({ type: 'tool_start', id: 'attack', name: 'unit_action', args: {} });
    mocks.receive({ type: 'tool_end', id: 'attack', name: 'unit_action', isError: false, result: 'hit', events: [] });
    enqueueAnimation('attack');
    mocks.receive({ type: 'text_delta', delta: 'The wolf staggers.' });
    mocks.receive({ type: 'tts', turnId: 'turn', index: 1, segment: 1, text: 'The wolf staggers.', url: 'after' });
    mocks.finish[0]();
    expect(mocks.played).toEqual(['dm']);
    expect(useNarration.getState().speech).toBeNull();
    finishAnimation('attack');
    expect(mocks.played).toEqual(['dm', 'after']);
    expect(useNarration.getState().playing).toBe(true);
    expect(useNarration.getState().speech?.text).toBe('The wolf staggers.');
});

it('rejoins the current audio turn without accepting delayed clips from a missed turn', () => {
    useSettings.setState({ playerVoice: false });
    turn('before-disconnect');
    mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
        gameState: { combat: null, enemies: [] }, scene: null, turnId: 'after-reconnect' });
    mocks.receive({ type: 'tts', turnId: 'before-disconnect', index: 1, segment: 0, text: 'Old', url: 'old' });
    mocks.receive({ type: 'tts', turnId: 'after-reconnect', index: 3, segment: 0, text: 'New', url: 'rejoined' });
    expect(mocks.played).toEqual(['dm', 'rejoined']);
});
