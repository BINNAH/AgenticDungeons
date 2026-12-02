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
    mocks.narratePlayer.mockImplementation(async (_campaign, _speech, _mode, emit: (clip: NarrationClip) => void) => {
        emit({ index: 0, text: 'Hello', speaker: 'Aria', url: 'player' });
    });
    useSettings.setState({ voice: true, playerVoice: 'dialogue', hearSelf: true, dice: 'off', sfx: false });
    await usePlay.getState().open('session');
});
afterEach(() => { usePlay.getState().close(); setDictationActive(false); });

function turn(id = 'turn', playerId = 'alice', speech: Partial<PlayerSpeech> = {}) {
    mocks.receive({ type: 'player_message', messageId: id, playerId, speaker: 'Aria', text: 'I say Hello', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id, characterId: 'character', inputMode: 'auto', dialogue: [{ text: 'Hello' }], ...speech } });
    mocks.receive({ type: 'dm_start', turnId: id });
    mocks.receive({ type: 'text_delta', delta: 'Welcome.' });
    mocks.receive({ type: 'tts', turnId: id, index: 0, segment: 0, text: 'Welcome.', url: 'dm' });
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

it('defaults to the player dialogue before the DM and stores replay metadata in the transcript', async () => {
    turn(); await settle();
    expect(mocks.narratePlayer).toHaveBeenCalledWith('camp', 'turn', 'dialogue', expect.any(Function), expect.any(AbortSignal));
    expect(mocks.played).toEqual(['player']);
    expect(usePlay.getState().items[0]).toMatchObject({ key: 'turn', speech: { characterId: 'character' } });
    expect(useNarration.getState().speech).toMatchObject({ text: 'Hello', speaker: 'Aria' });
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
    usePlay.getState().narratePlayer('player', { id: 'player', characterId: 'aria', inputMode: 'auto', dialogue: [{ text: 'Hello' }] }, 'dialogue');
    expect(useNarration.getState()).toMatchObject({ key: 'player', speech: { text: 'Hello', speaker: 'Aria' } });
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
    useSettings.setState({ playerVoice: 'off' });
    turn('off', 'bob'); await settle();
    expect(mocks.narratePlayer).toHaveBeenCalledTimes(1);
});

it('requests whole-message playback for actions, but never for OOC messages', async () => {
    useSettings.setState({ playerVoice: 'whole' });
    turn('action', 'alice', { dialogue: [] }); await settle();
    expect(mocks.narratePlayer).toHaveBeenCalledWith('camp', 'action', 'whole', expect.any(Function), expect.any(AbortSignal));
    turn('ooc', 'alice', { inputMode: 'ooc', dialogue: [] }); await settle();
    expect(mocks.narratePlayer).toHaveBeenCalledTimes(1);
});

it('rejects old-turn clips, honors stop and dictation, and resumes only with a fresh turn', async () => {
    useSettings.setState({ playerVoice: 'off' });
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
    useSettings.setState({ playerVoice: 'off' });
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
    useSettings.setState({ playerVoice: 'off' });
    turn('before-disconnect');
    mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
        gameState: { combat: null, enemies: [] }, scene: null, turnId: 'after-reconnect' });
    mocks.receive({ type: 'tts', turnId: 'before-disconnect', index: 1, segment: 0, text: 'Old', url: 'old' });
    mocks.receive({ type: 'tts', turnId: 'after-reconnect', index: 3, segment: 0, text: 'New', url: 'rejoined' });
    expect(mocks.played).toEqual(['dm', 'rejoined']);
});
