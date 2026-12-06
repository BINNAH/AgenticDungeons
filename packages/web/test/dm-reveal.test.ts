import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NarrationClip, ServerMessage } from '../src/lib/types';
import type { StoryRow } from '../src/play/story-tiles';

const mocks = vi.hoisted(() => ({
    receive: (_message: ServerMessage) => {},
    send: vi.fn(), stop: vi.fn(), session: vi.fn(), campaign: vi.fn(), narratePlayer: vi.fn(),
    clips: [] as { url: string; start: () => void; finish: () => void }[],
    audioSuspended: false,
}));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'alice', send: mocks.send, join: vi.fn(), leave: vi.fn(),
    subscribe: (listener: (message: ServerMessage) => void) => { mocks.receive = listener; },
} }));
vi.mock('../src/lib/api', () => ({ api: { session: mocks.session, campaign: mocks.campaign, narratePlayer: mocks.narratePlayer } }));
vi.mock('react-virtuoso', () => ({ Virtuoso: ({ data, itemContent }: {
    data: StoryRow[]; itemContent: (index: number, item: StoryRow) => ReactNode;
}) => createElement('div', null, data.map((item, index) => createElement('div', { key: item.key }, itemContent(index, item)))) }));
vi.mock('../src/store/app', () => ({
    useApp: (select: (state: { status: { tts: { enabled: boolean } }; toast: () => void }) => unknown) =>
        select({ status: { tts: { enabled: true } }, toast: () => {} }),
}));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({
        play: (url: string, finish: () => void, _speed?: number, start = () => {}) => {
            if (mocks.audioSuspended) { finish(); return; }
            mocks.clips.push({ url, finish, start });
        },
        stop: mocks.stop, unlock: () => { mocks.audioSuspended = false; },
    }),
}));
// SSR normally reads Zustand's initial snapshot; render the live test state instead.
vi.mock('../src/store/play', async original => {
    const actual = await original<typeof import('../src/store/play')>();
    return {
        ...actual,
        usePlay: Object.assign((select: (state: ReturnType<typeof actual.usePlay.getState>) => unknown) => select(actual.usePlay.getState()), actual.usePlay),
        useNarration: Object.assign((select: (state: ReturnType<typeof actual.useNarration.getState>) => unknown) => select(actual.useNarration.getState()), actual.useNarration),
    };
});
vi.mock('../src/store/animation', async original => {
    const actual = await original<typeof import('../src/store/animation')>();
    return { ...actual, useAnimations: Object.assign(
        (select: (state: ReturnType<typeof actual.useAnimations.getState>) => unknown) => select(actual.useAnimations.getState()),
        actual.useAnimations,
    ) };
});

import { usePlay, setDictationActive } from '../src/store/play';
import { useSettings } from '../src/store/settings';
import { revealDmItems } from '../src/play/dm-reveal';
import { DmMessage } from '../src/play/items';
import { Transcript } from '../src/play/ChatView';
import { NarrationControl } from '../src/play/NarrationControl';
import { InitiativeReady, PlayerRoll } from '../src/play/PlayerRoll';
import { BattlePanel, useBattlePresentation } from '../src/play/BattlePanel';
import { enqueueAnimation, finishAnimation, useAnimations } from '../src/store/animation';
import { DiceRollCard } from '../src/dice/DiceRollCard';
import { skillRoll } from '../src/dice/rolls';
import { dismissDice, finishDice, presentDice, resetDice, startDiceHandoff, useDiceTray } from '../src/dice/presentation';

beforeEach(async () => {
    vi.clearAllMocks(); mocks.clips.length = 0; mocks.audioSuspended = false;
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp', title: 'Voices' }, transcript: [], busy: false });
    mocks.campaign.mockResolvedValue({ campaign: { name: 'Campaign' }, characters: [], gameState: { combat: null, enemies: [] }, scene: null, tts: { enabled: true } });
    useSettings.setState({ voice: true, playerVoice: false, dmThinking: 'hidden', dice: 'off', sfx: false });
    await usePlay.getState().open('session');
});
afterEach(() => { usePlay.getState().close(); setDictationActive(false); vi.useRealTimers(); });

const story = 'The **old gate** leads to [safety](/map). A candle flickers.\n\n**Maren** *(whispers)*: "Come closer. Stay here."\n**Maren** *(shouts)*: "Run!"\n\nThe door slams shut.';
function start(text = story, turnId = 'turn', narration = true) {
    mocks.receive({ type: 'player_message', messageId: turnId, playerId: 'alice', speaker: 'Aria', text: 'Hello', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'dm_start', turnId, narration });
    mocks.receive({ type: 'text_delta', delta: text });
}
function clip(index: number, text: string, speaker?: string, segment = 0, turnId = 'turn') {
    mocks.receive({ type: 'tts', turnId, index, segment, text, speaker, url: `clip-${turnId}-${index}` });
}
function html() {
    const { items, dmReveal } = usePlay.getState();
    return revealDmItems(items, dmReveal).filter(item => item.kind === 'dm').map(item =>
        renderToStaticMarkup(createElement(DmMessage, { item, reveal: dmReveal?.key === item.key ? dmReveal.speech : undefined })),
    ).join('');
}

function requestRoll(id = 'check') {
    mocks.receive({ type: 'tool_start', id, name: 'skill_check', args: {}, narration: true });
    mocks.receive({ type: 'player_roll', prompt: {
        id, toolCallId: id, characterId: 'aria', name: 'Aria', playerId: 'alice', label: 'Perception check', dice: '1d20',
    } });
}
const rollHtml = () => renderToStaticMarkup(createElement(PlayerRoll));
function LiveBattle() {
    const battle = useBattlePresentation();
    return battle ? createElement(BattlePanel, { battle, watching: true }) : null;
}
const battleHtml = () => renderToStaticMarkup(createElement(LiveBattle));

function requestInitiative() {
    mocks.receive({ type: 'tool_start', id: 'fight', name: 'start_combat', args: {}, narration: true });
    mocks.receive({ type: 'initiative', prompt: { id: 'initiative', toolCallId: 'fight', opening: [], entries: [
        { characterId: 'aria', name: 'Aria', characterType: 'pc', playerId: 'alice' },
    ] } });
}

const visibleToolKeys = (animating: string[] = []) => {
    const { items, dmReveal } = usePlay.getState();
    return revealDmItems(items, dmReveal, animating).filter(item => item.kind === 'tool').map(item => item.key);
};

function completeNote(id = 'note') {
    mocks.receive({ type: 'tool_start', id, name: 'scene_note', args: {}, narration: true });
    mocks.receive({ type: 'tool_end', id, name: 'scene_note', result: 'Noted #1 (here, at Millhaven): The well is fouled.', isError: false });
}

it('keeps completed story tiles hidden until their preceding narration has finished', () => {
    start('Maren frowns. The well is fouled.');
    clip(0, 'Maren frowns.'); mocks.clips[0].start();
    completeNote();
    expect(visibleToolKeys()).toEqual([]);
    mocks.clips[0].finish();
    expect(visibleToolKeys()).toEqual([]); // A gap between clips is not a story boundary.
    clip(1, 'The well is fouled.'); mocks.clips[1].start();
    mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'note' });
    expect(visibleToolKeys()).toEqual([]);
    mocks.clips[1].finish();
    expect(visibleToolKeys()).toEqual(['note']);
});

it('reveals earlier tiles as playback moves into the next segment without revealing future tiles', () => {
    start('Before the note.');
    clip(0, 'Before the note.'); mocks.clips[0].start();
    completeNote('first');
    mocks.receive({ type: 'text_delta', delta: 'After the note.' });
    clip(1, 'After the note.', undefined, 1);
    completeNote('second');
    expect(visibleToolKeys()).toEqual([]);
    mocks.clips[0].finish(); mocks.clips[1].start();
    expect(visibleToolKeys()).toEqual(['first']);
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    mocks.clips[1].finish();
    expect(visibleToolKeys()).toEqual(['first', 'second']);
});

it.each(['skip', 'mute', 'failure'] as const)('releases completed tiles after narration %s', mode => {
    start('Before the note.'); completeNote();
    expect(visibleToolKeys()).toEqual([]);
    if (mode === 'skip') usePlay.getState().stopNarration();
    else if (mode === 'mute') useSettings.setState({ voice: false });
    else mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(visibleToolKeys()).toEqual(['note']);
});

it('keeps combat animation owners mounted while preceding narration is still playing', () => {
    start('Before the roll.'); clip(0, 'Before the roll.'); mocks.clips[0].start();
    mocks.receive({ type: 'tool_start', id: 'dice', name: 'unit_action', args: {}, narration: true });
    mocks.receive({ type: 'tool_end', id: 'dice', name: 'unit_action', result: 'Success.', isError: false });
    expect(visibleToolKeys()).toEqual([]);
    expect(visibleToolKeys(['dice'])).toEqual(['dice']);
});

it.each(['before', 'after'] as const)('waits for ally speech and DM setup with the roll cue delivered %s playback', async delivery => {
    useSettings.setState({ dice: 'full', playerVoice: true });
    const toolId = `ally-roll-${delivery}`;
    const result = '**Bram** — persuasion check (DC 13)\nd20: 14 +1 = **15** vs DC 13\n**PASS**';
    let emit!: (clip: NarrationClip) => void;
    let finish!: () => void;
    mocks.narratePlayer.mockImplementation((_campaign, _speech, onClip) => {
        emit = onClip;
        return new Promise<void>(resolve => { finish = resolve; });
    });
    mocks.receive({ type: 'player_message', messageId: 'turn', playerId: 'ally:bram', speaker: 'Bram', text: 'I ask for more gold.', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id: 'turn', characterId: 'bram' } });
    mocks.receive({ type: 'dm_start', turnId: 'turn', narration: true });
    mocks.receive({ type: 'text_delta', delta: 'Bram, make a persuasion check.' });
    mocks.receive({ type: 'tool_start', id: toolId, name: 'skill_check', args: {}, narration: true });
    mocks.receive({ type: 'tool_end', id: toolId, name: 'skill_check', result, isError: false });
    mocks.receive({ type: 'text_delta', delta: 'Maren agrees to pay more.' });
    const diceHtml = () => renderToStaticMarkup(createElement(DiceRollCard, {
        roll: skillRoll(result)!, holding: useAnimations.getState().queue.includes(toolId), toolCallId: toolId,
    }));
    const visible = () => visibleToolKeys(useAnimations.getState().queue);
    clip(0, 'Bram, make a persuasion check.');
    // Even a fully buffered result must wait for the dice, without blocking the setup gate.
    clip(1, 'Maren agrees to pay more.', undefined, 1);
    if (delivery === 'before') mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: toolId });
    expect(useAnimations.getState().queue).toEqual([toolId]);
    expect(visible()).toEqual([]);
    expect(diceHtml()).toContain('Waiting for narration');
    expect(diceHtml()).not.toContain('dice-tray-canvas');
    await Promise.resolve();
    emit({ index: 0, text: 'I ask for more gold.', url: 'ally-speech' });
    finish();
    await new Promise(resolve => setTimeout(resolve, 0));
    mocks.clips[0].start();
    expect(mocks.clips[0].url).toBe('ally-speech');
    expect(visible()).toEqual([]);
    mocks.clips[0].finish(); mocks.clips[1].start();
    expect(mocks.clips[1].url).toBe('clip-turn-0');
    expect(visible()).toEqual([]);
    expect(diceHtml()).not.toContain('dice-tray-canvas');
    mocks.clips[1].finish();
    if (delivery === 'after') {
        expect(visible()).toEqual([]);
        mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: toolId });
    }
    expect(visible()).toEqual([toolId]);
    expect(diceHtml()).toContain('Rolling 1d20');
    expect(mocks.clips).toHaveLength(2);
    expect(html()).not.toContain('Maren agrees');
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(visible()).toEqual([toolId]);
    finishAnimation(toolId);
    mocks.clips[2].start();
    expect(mocks.clips[2].url).toBe('clip-turn-1');
    expect(visible()).toEqual([toolId]); // Completing the roll must not hide its card again.
    expect(diceHtml()).toContain('Success');
    mocks.clips[2].finish();
    expect(usePlay.getState().dmReveal).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
});

it.each(['before', 'after'] as const)('reads results delivered %s an ally roll with no spoken DM introduction', async delivery => {
    useSettings.setState({ dice: 'full', playerVoice: true });
    mocks.narratePlayer.mockImplementation(async (_campaign, id, emit) => {
        emit({ index: 0, text: id === 'human' ? 'Bram, look around.' : 'I will take a look.', url: id });
    });
    mocks.receive({ type: 'player_message', messageId: 'human', playerId: 'alice', speaker: 'Aria', text: 'Bram, look around.', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id: 'human', characterId: 'aria' } });
    mocks.receive({ type: 'player_message', messageId: 'turn', playerId: 'ally:bram', speaker: 'Bram', text: 'I will take a look.', portraitUrl: null, timestamp: 2 });
    mocks.receive({ type: 'player_speech', speech: { id: 'turn', characterId: 'bram' } });
    mocks.receive({ type: 'dm_start', turnId: 'turn', narration: true });
    mocks.receive({ type: 'thinking_delta', delta: 'Check perception.' });
    mocks.receive({ type: 'tool_start', id: 'ally-check', name: 'skill_check', args: {}, narration: true });
    mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'ally-check' });
    mocks.receive({ type: 'tool_end', id: 'ally-check', name: 'skill_check', result: '**Bram** — perception check (DC 12)\nd20: 9 +2 = **11** vs DC 12\n**FAIL**', isError: false });
    mocks.receive({ type: 'text_delta', delta: 'Nothing jumps out. The square is quiet.' });
    const results = () => {
        clip(0, 'Nothing jumps out.', undefined, 1);
        clip(1, 'The square is quiet.', undefined, 1);
        mocks.receive({ type: 'tts_done', turnId: 'turn' });
    };
    if (delivery === 'before') results();
    mocks.receive({ type: 'dm_done', contextTokens: 0, contextWindow: 1000 });
    await new Promise(resolve => setTimeout(resolve, 0));
    mocks.clips[0].start(); mocks.clips[0].finish();
    mocks.clips[1].start(); mocks.clips[1].finish();
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual(['ally-check']);
    expect(mocks.clips).toHaveLength(2);
    finishAnimation('ally-check');
    if (delivery === 'after') results();
    expect(mocks.clips[2].url).toBe('clip-turn-0');
    mocks.clips[2].start(); mocks.clips[2].finish();
    expect(mocks.clips[3].url).toBe('clip-turn-1');
    mocks.clips[3].start(); mocks.clips[3].finish();
    expect(usePlay.getState().dmReveal).toBeNull();
});

it('reaches consecutive automatic saves separately even when all their audio has arrived', () => {
    useSettings.setState({ dice: 'full' });
    start('Bram, make a dexterity save.');
    const save = (id: string, target: string) => {
        mocks.receive({ type: 'tool_start', id, name: 'saving_throw', args: {}, narration: true });
        mocks.receive({ type: 'tool_end', id, name: 'saving_throw', result: 'Saved.', isError: false,
            events: [{ type: 'save', target, ability: 'dex', roll: 14, modifier: 2, total: 16, dc: 13, saved: true }],
        });
    };
    save('bram-save', 'Bram');
    mocks.receive({ type: 'text_delta', delta: 'Now Cora, make a dexterity save.' });
    save('cora-save', 'Cora');
    mocks.receive({ type: 'text_delta', delta: 'Both avoid the trap.' });
    clip(0, 'Bram, make a dexterity save.'); mocks.clips[0].start();
    clip(1, 'Now Cora, make a dexterity save.', undefined, 1);
    clip(2, 'Both avoid the trap.', undefined, 2);
    for (const toolCallId of ['bram-save', 'cora-save']) mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId });
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual([]);
    mocks.clips[0].finish();
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual(['bram-save']);
    expect(usePlay.getState().dmReveal?.pendingTools).toEqual(['cora-save']);
    finishAnimation('bram-save'); mocks.clips[1].start();
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual(['bram-save']);
    mocks.clips[1].finish();
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual(['bram-save', 'cora-save']);
    expect(mocks.clips).toHaveLength(2);
    finishAnimation('cora-save'); mocks.clips[2].start(); mocks.clips[2].finish();
    expect(usePlay.getState().dmReveal).toBeNull();
});

it.each(['skip', 'mute', 'failure'] as const)('releases a queued ally roll when its setup narration ends by %s', mode => {
    useSettings.setState({ dice: 'full' });
    const toolId = `ally-release-${mode}`;
    start('Bram, roll persuasion.');
    mocks.receive({ type: 'tool_start', id: toolId, name: 'skill_check', args: {}, narration: true });
    mocks.receive({ type: 'tool_end', id: toolId, name: 'skill_check', result: '**Bram** — persuasion check (DC 13)\nd20: 14 +1 = **15** vs DC 13\n**PASS**', isError: false });
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual([]);
    if (mode === 'skip') usePlay.getState().stopNarration();
    else if (mode === 'mute') useSettings.setState({ voice: false });
    else mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(visibleToolKeys(useAnimations.getState().queue)).toEqual([toolId]);
    expect(useAnimations.getState().queue).toEqual([toolId]);
    finishAnimation(toolId);
});

it.each(['check', 'initiative'] as const)('resumes spoken results only after a %s collapses back into chat', kind => {
    const toolId = `resume-${kind}`;
    start('Look around. Roll it.');
    if (kind === 'check') requestRoll(toolId);
    else {
        mocks.receive({ type: 'tool_start', id: toolId, name: 'start_combat', args: {}, narration: true });
        mocks.receive({ type: 'initiative', prompt: { id: 'initiative', toolCallId: toolId, opening: [], entries: [
            { characterId: 'aria', name: 'Aria', characterType: 'pc', playerId: 'alice' },
        ] } });
    }
    clip(0, 'Look around. Roll it.'); mocks.clips[0].start();
    mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: toolId });
    mocks.clips[0].finish();
    expect(rollHtml()).toContain('Roll dice');
    mocks.audioSuspended = true;
    if (kind === 'initiative') usePlay.getState().rollInitiative('initiative', 'aria');
    else usePlay.getState().roll(toolId);
    mocks.receive({ type: 'player_roll', prompt: null });
    mocks.receive({ type: 'tool_end', id: toolId, name: kind === 'check' ? 'skill_check' : 'start_combat', result: 'Success.', isError: false });
    enqueueAnimation(toolId);
    presentDice({ who: 'Aria', label: kind, values: [14], kept: 0 }, undefined, { toolCallId: toolId });
    const job = useDiceTray.getState().queue[0];
    mocks.receive({ type: 'text_delta', delta: 'You see tracks. They lead into the forest.' });
    clip(1, 'You see tracks.', undefined, 1);
    clip(2, 'They lead into the forest.', undefined, 1);
    mocks.receive({ type: 'dm_done', contextTokens: 0, contextWindow: 1000 });
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(mocks.clips).toHaveLength(1); // Both result clips wait for the dice.
    finishDice(job.id);
    finishAnimation(toolId);
    expect(mocks.clips).toHaveLength(1); // The settled result is still covering the chat.
    expect(html()).not.toContain('You see tracks.');
    startDiceHandoff(job.id);
    expect(mocks.clips).toHaveLength(1); // Keep silent throughout the collapse animation.
    expect(html()).not.toContain('You see tracks.');
    dismissDice(job.id);
    expect(mocks.clips).toHaveLength(2);
    mocks.clips[1].start();
    expect(html()).toContain('You see tracks.');
    expect(html()).not.toContain('They lead into the forest.');
    mocks.clips[1].finish(); mocks.clips[2].start(); mocks.clips[2].finish();
    expect(usePlay.getState().dmReveal).toBeNull();
    expect(html()).toContain('They lead into the forest.');
});

it('holds audio that arrives after the dice settle and resumes it when the tray is cleared', () => {
    start('The path is clear.');
    presentDice({ who: 'Aria', label: 'Perception', values: [14], kept: 0 });
    finishDice(useDiceTray.getState().queue[0].id);
    clip(0, 'The path is clear.');
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(mocks.clips).toHaveLength(0);
    expect(html()).toBe('');
    resetDice(); // Navigation, disabled animations, or a replaced view cannot strand audio.
    expect(mocks.clips).toHaveLength(1);
    mocks.clips[0].start(); mocks.clips[0].finish();
    expect(html()).toContain('The path is clear.');
});

it.each(['before', 'after'] as const)('waits for every pre-roll chunk when synthesis finishes %s playback', delivery => {
    start('Welcome to Millhaven. Take a look around. Roll it.');
    requestRoll();
    expect(rollHtml()).toBe('');
    expect(revealDmItems(usePlay.getState().items, usePlay.getState().dmReveal).some(item => item.kind === 'tool')).toBe(false);
    clip(0, 'Welcome to Millhaven.'); mocks.clips[0].start();
    expect(html()).toContain('Welcome to Millhaven.');
    expect(rollHtml()).toBe('');
    mocks.clips[0].finish();
    expect(rollHtml()).toBe(''); // Silence between chunks is not the roll cue.
    clip(1, 'Take a look around. Roll it.'); mocks.clips[1].start();
    if (delivery === 'before') mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'check' });
    expect(rollHtml()).toBe('');
    mocks.clips[1].finish();
    if (delivery === 'after') {
        expect(rollHtml()).toBe('');
        mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'check' });
    }
    expect(rollHtml()).toContain('Roll dice');
    expect(html()).toContain('Roll it.');
    expect(mocks.send).not.toHaveBeenCalled();

    mocks.receive({ type: 'player_roll', prompt: null });
    mocks.receive({ type: 'tool_end', id: 'check', name: 'skill_check', result: 'Success.', isError: false });
    mocks.receive({ type: 'text_delta', delta: 'You see tracks. Follow them. Roll again.' });
    requestRoll('next-check');
    mocks.receive({ type: 'tts_pause', turnId: 'old-turn', toolCallId: 'next-check' });
    expect(rollHtml()).toBe('');
    expect(html()).not.toContain('You see tracks.');
    clip(2, 'You see tracks. Follow them. Roll again.', undefined, 1); mocks.clips[2].start();
    expect(html()).toContain('You see tracks.');
    mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'next-check' });
    expect(rollHtml()).toBe('');
    mocks.clips[2].finish();
    expect(rollHtml()).toContain('Roll dice');
});

it.each(['before', 'after'] as const)('waits to open battle until DM and NPC speech finishes, with synthesis done %s playback', delivery => {
    start('Brin raises his hammer.\n\n**Brin**: "You will regret that!"');
    requestInitiative();
    expect(battleHtml()).toBe(''); // Ready-up can arrive before the first audio clip.
    clip(0, 'Brin raises his hammer.'); mocks.clips[0].start();
    expect(battleHtml()).toBe('');
    mocks.clips[0].finish();
    expect(battleHtml()).toBe(''); // Silence between the DM and Brin is not the combat cue.
    clip(1, 'You will regret that!', 'Brin'); mocks.clips[1].start();
    if (delivery === 'before') mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'fight' });
    expect(battleHtml()).toBe('');
    expect(rollHtml()).toBe('');
    expect(renderToStaticMarkup(createElement(InitiativeReady))).toBe('');
    mocks.clips[1].finish();
    if (delivery === 'after') {
        expect(battleHtml()).toBe('');
        mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'fight' });
    }
    expect(battleHtml()).toContain('Roll initiative · 1 still to roll');
    expect(rollHtml()).toContain('Roll dice');
    expect(renderToStaticMarkup(createElement(InitiativeReady))).toContain('Roll initiative for Aria');
    expect(mocks.send).not.toHaveBeenCalled();
});

it.each(['skip', 'mute', 'disabled', 'synthesis failure', 'playback failure', 'reconnect'] as const)('opens battle without stranding ready-up after %s', mode => {
    if (mode === 'disabled') useSettings.setState({ voice: false });
    start('Brin raises his hammer.');
    requestInitiative();
    if (mode === 'skip' || mode === 'mute' || mode === 'playback failure') {
        clip(0, 'Brin raises his hammer.');
        expect(battleHtml()).toBe('');
    }
    if (mode === 'skip') usePlay.getState().stopNarration();
    if (mode === 'mute') useSettings.setState({ voice: false });
    if (mode === 'synthesis failure' || mode === 'playback failure') {
        mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'fight' });
        if (mode === 'playback failure') mocks.clips[0].finish();
    }
    if (mode === 'reconnect') {
        mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
            gameState: { combat: null, enemies: [] }, scene: null, turnId: 'turn', initiative: usePlay.getState().initiative });
    }
    expect(battleHtml()).toContain('Roll initiative · 1 still to roll');
    expect(rollHtml()).toContain('Roll dice');
});

it.each(['skip', 'mute', 'disabled', 'synthesis failure', 'playback failure', 'reconnect'] as const)(
    'keeps pending rolls usable after %s', mode => {
        if (mode === 'disabled') useSettings.setState({ voice: false });
        start('Look around. Roll it.');
        requestRoll();
        if (mode === 'skip') usePlay.getState().stopNarration();
        if (mode === 'mute') useSettings.setState({ voice: false });
        if (mode === 'synthesis failure') {
            mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'check' });
        }
        if (mode === 'playback failure') {
            clip(0, 'Look around. Roll it.');
            mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'check' });
            mocks.clips[0].finish(); // Browser rejects playback without ever starting it.
        }
        if (mode === 'reconnect') {
            mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
                gameState: { combat: null, enemies: [] }, scene: null, turnId: 'turn', playerRoll: usePlay.getState().playerRoll });
        }
        expect(rollHtml()).toContain('Roll dice');
        expect(html()).toContain('Look around. Roll it.');
    },
);

it('reveals audible chunks in order, preserving Markdown and hiding later NPC beats and narration', () => {
    start();
    expect(html()).toBe('');
    expect(renderToStaticMarkup(createElement(NarrationControl))).toContain('aria-label="Skip narration and show all"');
    clip(0, 'The old gate leads to safety.');
    expect(html()).toBe(''); // A URL arriving is not the same as hearing it.
    mocks.clips[0].start();
    expect(html()).toContain('<strong><mark class="spoken-text">old gate</mark></strong>');
    expect(html()).toContain('href="/map"');
    expect(html()).not.toMatch(/candle|Maren|slams/);
    mocks.receive({ type: 'dm_done', contextTokens: 0, contextWindow: 1000 });
    mocks.clips[0].finish();
    expect(html()).toContain('old gate');
    expect(html()).not.toContain('candle'); // Retain the reveal between audio chunks.
    clip(1, 'A candle flickers.');
    mocks.clips[1].start();
    expect(html()).toContain('candle flickers');
    expect(html()).not.toContain('Maren');
    clip(2, 'Come closer.', 'Maren');
    mocks.clips[1].finish(); mocks.clips[2].start();
    expect(html()).toContain('Maren');
    expect(html()).toContain('(whispers)');
    expect(html()).not.toMatch(/Stay here|shouts|Run!|slams/);
    clip(3, 'Stay here.', 'Maren');
    mocks.clips[2].finish(); mocks.clips[3].start();
    expect(html()).toContain('Stay here.');
    expect(html()).not.toContain('shouts');
    clip(4, 'Run!', 'Maren');
    mocks.clips[3].finish(); mocks.clips[4].start();
    expect(html()).toContain('(shouts)');
    expect(html()).not.toContain('slams');
    clip(5, 'The door slams shut.');
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(usePlay.getState().dmReveal).not.toBeNull();
    mocks.clips[4].finish(); mocks.clips[5].start(); mocks.clips[5].finish();
    expect(usePlay.getState().dmReveal).toBeNull();
    expect(html()).toContain('The door slams shut.');
    expect(renderToStaticMarkup(createElement(NarrationControl))).toBe('');
});

it.each(['button', 'prompt'] as const)('skips immediately through the %s and ignores late audio until a fresh turn', method => {
    start(); clip(0, 'The old gate leads to safety.'); mocks.clips[0].start();
    if (method === 'prompt') usePlay.getState().say('I open the gate.');
    else usePlay.getState().stopNarration();
    expect(mocks.stop).toHaveBeenCalled();
    expect(html()).toContain('The door slams shut.');
    clip(1, 'A candle flickers.'); mocks.clips[0].start();
    expect(mocks.clips).toHaveLength(1);
    expect(usePlay.getState().dmReveal).toBeNull();
    if (method === 'prompt') expect(mocks.send).toHaveBeenCalledWith({ type: 'say', text: 'I open the gate.' });
    start('A new answer.', 'next');
    expect(html()).not.toContain('A new answer.');
    clip(0, 'A new answer.', undefined, 0, 'next'); mocks.clips[1].start();
    expect(html()).toContain('A new answer.');
});

it('leaves narration alone for empty prompts and table chat', () => {
    start(); clip(0, 'The old gate leads to safety.'); mocks.clips[0].start();
    usePlay.getState().say('  ');
    usePlay.getState().tableSay('Hello at the table');
    expect(usePlay.getState().dmReveal).not.toBeNull();
    expect(mocks.stop).not.toHaveBeenCalled();
});

it('releases text when synthesis fails, audio cannot play, or the DM errors', () => {
    start();
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    expect(html()).toContain('slams');
    start('Unplayable.', 'next'); clip(0, 'Unplayable.', undefined, 0, 'next');
    mocks.receive({ type: 'tts_done', turnId: 'next' });
    mocks.clips[0].finish(); // Autoplay rejection or decode error, without onPlaying.
    expect(html()).toContain('Unplayable.');
    start('Partial answer.', 'error');
    mocks.receive({ type: 'dm_error', error: 'Disconnected model' });
    expect(html()).toContain('Partial answer.');
});

it('shows text immediately with voice disabled or dictation active and reveals when muted', () => {
    start(); useSettings.setState({ voice: false });
    expect(html()).toContain('slams');
    start('Muted answer.', 'muted'); expect(html()).toContain('Muted answer.');
    useSettings.setState({ voice: true });
    start('No provider.', 'disabled', false); expect(html()).toContain('No provider.');
    setDictationActive(true);
    start('Dictating.', 'dictating'); expect(html()).toContain('Dictating.');
});

it('keeps required tool cards available and still holds post-combat audio behind dice', () => {
    start('Before combat.'); clip(0, 'Before combat.'); mocks.clips[0].start();
    mocks.receive({ type: 'tool_start', id: 'attack', name: 'unit_action', args: {} });
    mocks.receive({ type: 'tool_end', id: 'attack', name: 'unit_action', isError: false, result: 'hit', events: [] });
    enqueueAnimation('attack');
    mocks.receive({ type: 'text_delta', delta: 'After combat.' });
    clip(1, 'After combat.', undefined, 1);
    mocks.receive({ type: 'tts_done', turnId: 'turn' });
    mocks.clips[0].finish();
    const { items, dmReveal } = usePlay.getState();
    expect(revealDmItems(items, dmReveal).some(item => item.key === 'attack')).toBe(true);
    expect(html()).not.toContain('After combat.');
    expect(mocks.clips).toHaveLength(1);
    finishAnimation('attack'); mocks.clips[1].start();
    expect(html()).toContain('After combat.');
});

it.each(['turn completion', 'roll cue'] as const)('waits for a slow player preface before %s even when all DM clips have arrived', async boundary => {
    useSettings.setState({ playerVoice: true, hearSelf: true });
    let emit!: (clip: NarrationClip) => void;
    let finish!: () => void;
    mocks.narratePlayer.mockImplementation((_campaign, _speech, onClip) => {
        emit = onClip;
        return new Promise<void>(resolve => { finish = resolve; });
    });
    mocks.receive({ type: 'player_message', messageId: 'turn', playerId: 'alice', speaker: 'Aria', text: 'Hello', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id: 'turn', characterId: 'aria' } });
    mocks.receive({ type: 'dm_start', turnId: 'turn', narration: true });
    mocks.receive({ type: 'text_delta', delta: 'Welcome.' });
    clip(0, 'Welcome.');
    if (boundary === 'turn completion') mocks.receive({ type: 'tts_done', turnId: 'turn' });
    else {
        requestRoll();
        mocks.receive({ type: 'tts_pause', turnId: 'turn', toolCallId: 'check' });
        expect(rollHtml()).toBe('');
    }
    expect(html()).toBe('');
    await Promise.resolve();
    emit({ index: 0, text: 'Hello', url: 'player' }); finish();
    await new Promise(resolve => setTimeout(resolve, 0));
    mocks.clips[0].start();
    expect(html()).toBe('');
    mocks.clips[0].finish(); mocks.clips[1].start();
    expect(html()).toContain('Welcome.');
    if (boundary === 'roll cue') expect(rollHtml()).toBe('');
    mocks.clips[1].finish();
    if (boundary === 'turn completion') expect(usePlay.getState().dmReveal).toBeNull();
    else expect(rollHtml()).toContain('Roll dice');
});

it('distinguishes repeated chunks and never exposes a later repeated sentence early', () => {
    start('No. No. Not yet.');
    clip(0, 'No.'); mocks.clips[0].start();
    expect(html().match(/No\./g)).toHaveLength(1);
    clip(1, 'No.'); mocks.clips[0].finish(); mocks.clips[1].start();
    expect(html().match(/No\./g)).toHaveLength(2);
    expect(html()).not.toContain('Not yet.');
});

it('releases the reveal on reconnect and ignores stale synthesis completion', () => {
    start('Old answer.', 'old');
    start('New answer.', 'new');
    mocks.receive({ type: 'tts_done', turnId: 'old' });
    expect(html()).not.toContain('New answer.');
    mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
        gameState: { combat: null, enemies: [] }, scene: null, turnId: 'new' });
    expect(html()).toContain('New answer.');
});

it('still finds delayed DM chunks after an ally message arrives', () => {
    start('The room is quiet.');
    mocks.receive({ type: 'player_message', messageId: 'ally', playerId: 'ally:bram', speaker: 'Bram', text: 'Hello', portraitUrl: null, timestamp: 2 });
    clip(0, 'The room is quiet.'); mocks.clips[0].start();
    expect(html()).toContain('The room is quiet.');
});

it('reveals the old response if an ally voice replaces its narration', () => {
    start('The room is quiet.');
    useSettings.setState({ playerVoice: true });
    mocks.narratePlayer.mockResolvedValue(undefined);
    mocks.receive({ type: 'player_speech', speech: { id: 'ally', characterId: 'bram' }, autoPlay: true });
    expect(usePlay.getState().dmReveal).toBeNull();
    expect(html()).toContain('The room is quiet.');
});

function playerHtml() {
    return renderToStaticMarkup(createElement(Transcript, { onOpenEncounter: () => {} }));
}

function allyReply(withDm: boolean) {
    mocks.receive({ type: 'player_message', messageId: 'human', playerId: 'alice', speaker: 'Aria',
        text: 'Mira, you do the talking!', portraitUrl: null, timestamp: 1 });
    mocks.receive({ type: 'player_speech', speech: { id: 'human', characterId: 'aria' } });
    mocks.receive({ type: 'player_message', messageId: 'ally', playerId: 'ally:mira', speaker: 'Mira',
        text: 'I will handle it.', portraitUrl: null, timestamp: 2 });
    // The text must not flash into view before the separate speech event arrives.
    expect(playerHtml()).toContain('you do the talking');
    expect(playerHtml()).not.toContain('I will handle it');
    mocks.receive({ type: 'player_speech', speech: { id: 'ally', characterId: 'mira' }, autoPlay: !withDm });
    if (withDm) {
        mocks.receive({ type: 'dm_start', turnId: 'ally', narration: true });
        mocks.receive({ type: 'text_delta', delta: 'The guard nods.' });
        clip(0, 'The guard nods.', undefined, 0, 'ally');
        mocks.receive({ type: 'tts_done', turnId: 'ally' });
    }
}

const settleSpeech = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function enablePlayerSpeech() {
    useSettings.setState({ playerVoice: true, hearSelf: true });
    mocks.narratePlayer.mockImplementation(async (_campaign, speechId: string, emit: (clip: NarrationClip) => void) => {
        emit({ index: 0, text: speechId === 'human' ? 'Mira, you do the talking!' : 'I will handle it.', url: speechId });
    });
}

it.each([true, false])('hides an ally reply until its audio starts, with DM handoff %s', async withDm => {
    enablePlayerSpeech();
    allyReply(withDm);
    await settleSpeech();
    expect(mocks.clips.map(clip => clip.url)).toEqual(['human']);
    mocks.clips[0].start();
    expect(playerHtml()).not.toContain('I will handle it');
    expect(renderToStaticMarkup(createElement(NarrationControl))).toContain('Skip narration and show all');
    mocks.clips[0].finish();
    expect(mocks.clips.map(clip => clip.url)).toEqual(['human', 'ally']);
    expect(playerHtml()).not.toContain('I will handle it'); // Buffering is not playback.
    mocks.clips[1].start();
    expect(playerHtml()).toContain('I will handle it');
    mocks.clips[1].finish();
    expect(playerHtml()).toContain('I will handle it');
    if (withDm) {
        expect(html()).not.toContain('The guard nods');
        mocks.clips[2].start();
        expect(html()).toContain('The guard nods');
    }
});

it('paces the ally independently of muted DM narration', async () => {
    enablePlayerSpeech();
    useSettings.setState({ voice: false });
    allyReply(true);
    await settleSpeech();
    expect(playerHtml()).not.toContain('I will handle it');
    mocks.clips[0].start(); mocks.clips[0].finish(); mocks.clips[1].start();
    expect(playerHtml()).toContain('I will handle it');
});

it.each(['skip', 'mute', 'dictation', 'error', 'reconnect'] as const)('reveals a waiting ally on %s', async action => {
    enablePlayerSpeech();
    allyReply(false);
    await settleSpeech();
    if (action === 'skip') usePlay.getState().stopNarration();
    else if (action === 'mute') useSettings.setState({ playerVoice: false });
    else if (action === 'dictation') setDictationActive(true);
    else if (action === 'error') mocks.receive({ type: 'dm_error', error: 'Interrupted' });
    else mocks.receive({ type: 'table', sessionId: 'session', campaignId: 'camp', players: [], busy: true,
        gameState: { combat: null, enemies: [] }, scene: null });
    expect(playerHtml()).toContain('I will handle it');
});

it.each(['synthesis', 'playback'] as const)('reveals failed ally speech after the human finishes on %s failure', async failure => {
    enablePlayerSpeech();
    if (failure === 'synthesis') mocks.narratePlayer.mockImplementation(async (_campaign, id: string, emit: (clip: NarrationClip) => void) => {
        if (id === 'ally') throw new Error('Voice unavailable');
        emit({ index: 0, text: 'Mira, you do the talking!', url: id });
    });
    allyReply(false);
    await settleSpeech();
    mocks.clips[0].start();
    expect(playerHtml()).not.toContain('I will handle it');
    mocks.clips[0].finish();
    if (failure === 'playback') {
        expect(playerHtml()).not.toContain('I will handle it');
        mocks.clips[1].finish(); // Failed playback without onPlaying.
    }
    expect(playerHtml()).toContain('I will handle it');
});

it('releases a hidden ally if the preceding character synthesis times out', async () => {
    vi.useFakeTimers();
    enablePlayerSpeech();
    mocks.narratePlayer.mockImplementation(() => new Promise<void>(() => {}));
    allyReply(false);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(playerHtml()).not.toContain('I will handle it');
    await vi.advanceTimersByTimeAsync(1);
    expect(playerHtml()).toContain('I will handle it');
});

it.each(['muted', 'disabled', 'dictation'] as const)('shows ally messages immediately when speech is %s', mode => {
    enablePlayerSpeech();
    if (mode === 'muted') useSettings.setState({ playerVoice: false });
    else if (mode === 'disabled') usePlay.setState({ ttsEnabled: false });
    else setDictationActive(true);
    mocks.receive({ type: 'player_message', messageId: 'ally', playerId: 'ally:mira', speaker: 'Mira',
        text: 'I will handle it.', portraitUrl: null, timestamp: 2 });
    expect(playerHtml()).toContain('I will handle it');
});

it('keeps saved ally dialogue readable when opening history', async () => {
    enablePlayerSpeech();
    usePlay.getState().close();
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp', title: 'Voices' }, busy: false, transcript: [
        { kind: 'player', speaker: 'Mira', text: 'I will handle it.', timestamp: 2, speech: { id: 'ally', characterId: 'mira' } },
    ] });
    await usePlay.getState().open('session');
    expect(playerHtml()).toContain('I will handle it');
    expect(mocks.narratePlayer).not.toHaveBeenCalled();
});

it.each([false, true])('holds a post-DM ally reply behind the DM, with voice failure %s', async failed => {
    enablePlayerSpeech();
    if (failed) mocks.narratePlayer.mockRejectedValue(new Error('Voice unavailable'));
    start('The guard nods.'); clip(0, 'The guard nods.'); mocks.clips[0].start();
    mocks.receive({ type: 'player_message', messageId: 'ally', playerId: 'ally:mira', speaker: 'Mira',
        text: 'I will handle it.', portraitUrl: null, timestamp: 2 });
    mocks.receive({ type: 'player_speech', speech: { id: 'ally', characterId: 'mira' }, autoPlay: true, afterTurnId: 'turn', afterClips: 1 });
    await settleSpeech();
    expect(playerHtml()).not.toContain('I will handle it');
    mocks.clips[0].finish();
    if (!failed) {
        expect(playerHtml()).not.toContain('I will handle it');
        mocks.clips[1].start();
    }
    expect(playerHtml()).toContain('I will handle it');
});

it('does not leave a late ally reply hidden after its audio turn was skipped', () => {
    enablePlayerSpeech();
    start('The guard nods.'); clip(0, 'The guard nods.'); mocks.clips[0].start();
    usePlay.getState().stopNarration();
    mocks.receive({ type: 'player_message', messageId: 'ally', playerId: 'ally:mira', speaker: 'Mira',
        text: 'I will handle it.', portraitUrl: null, timestamp: 2 });
    mocks.receive({ type: 'player_speech', speech: { id: 'ally', characterId: 'mira' }, autoPlay: true, afterTurnId: 'turn', afterClips: 1 });
    expect(playerHtml()).toContain('I will handle it');
    expect(mocks.narratePlayer).not.toHaveBeenCalled();
});
