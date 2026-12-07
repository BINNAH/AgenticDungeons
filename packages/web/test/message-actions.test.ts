// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Item } from '../src/play/transcript';

const state = vi.hoisted(() => ({
    serverVoice: true,
    play: { campaignId: 'camp', ttsEnabled: true, campaignPortraits: [], dmReveal: null as object | null, allyReveal: [],
        narrate: vi.fn(), narratePlayer: vi.fn(), stopNarration: vi.fn() },
    narration: { key: null as string | null, playing: false, speech: null },
}));
vi.mock('../src/store/app', () => ({ useApp: (select: (s: unknown) => unknown) => select({ status: { tts: { enabled: state.serverVoice } } }) }));
vi.mock('../src/store/play', () => ({
    usePlay: (select: (s: typeof state.play) => unknown) => select(state.play),
    useNarration: (select: (s: typeof state.narration) => unknown) => select(state.narration),
}));
vi.mock('../src/store/settings', () => ({ useSettings: (select: (s: unknown) => unknown) => select({ dmThinking: 'hidden' }) }));
vi.mock('../src/play/VoiceEditor', async () => {
    const { Modal } = await import('../src/components/ui');
    return { VoiceEditorModal: ({ speaker, campaignId, onClose }: { speaker: string; campaignId: string; onClose: () => void }) =>
        createElement(Modal, { title: `Voice: ${speaker}`, onClose, children: campaignId }) };
});

import { DmMessage, PlayerLine } from '../src/play/items';
import { NarrationControl } from '../src/play/NarrationControl';

let root: Root;
let host: HTMLDivElement;
const player: Extract<Item, { kind: 'player' }> = { kind: 'player', key: 'p1', speaker: 'Aria', text: 'Hello.',
    portraitUrl: '/aria.png', playerId: 'alice', timestamp: 1, speech: { id: 'speech-1', characterId: 'aria' } };
const dm: Extract<Item, { kind: 'dm' }> = { kind: 'dm', key: 'dm1', text: 'A door opens.\n\n**Maren**: "Come closer."',
    thinking: '', streaming: false, timestamp: 2 };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    state.serverVoice = true;
    Object.assign(state.play, { ttsEnabled: true, dmReveal: null });
    Object.assign(state.narration, { key: null, playing: false });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function render(element: ReturnType<typeof createElement>) { await act(async () => root.render(element)); }
function button(label: string) {
    const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === label);
    expect(found, `button: ${label}`).toBeDefined();
    return found!;
}
async function click(label: string) { await act(async () => button(label).click()); }

it('opens player actions from the name, replays the saved speech, and restores focus', async () => {
    await render(createElement(PlayerLine, { item: player, mine: true, portraitUrl: null }));
    expect(host.querySelectorAll('button')).toHaveLength(2); // Portrait and name only.
    expect(button("View Aria's portrait")).toBeDefined();
    const trigger = button('Actions for Aria');
    await click('Actions for Aria');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Aria');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await click('Read this passage');
    expect(state.play.narratePlayer).toHaveBeenCalledExactlyOnceWith('p1', player.speech);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
});

it('distinguishes a speaker passage from the full DM response and closes after an action', async () => {
    const actions = { onRetry: vi.fn(), onUndo: vi.fn() };
    await render(createElement(DmMessage, { item: dm, turnActions: actions }));
    await click('Actions for Maren');
    await click('Read this passage');
    expect(state.play.narrate).toHaveBeenLastCalledWith('dm1:b1', '**Maren:** "Come closer."');
    await click('DM response actions');
    await click('Read full response');
    expect(state.play.narrate).toHaveBeenLastCalledWith('dm1', dm.text);
    await click('DM response actions');
    await click('Retry turn');
    expect(actions.onRetry).toHaveBeenCalledOnce();
    await click('DM response actions');
    await click('Undo turn');
    expect(actions.onUndo).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('opens the selected speaker voice editor without leaving a second sheet underneath', async () => {
    await render(createElement(DmMessage, { item: dm }));
    await click('Actions for Maren');
    await click('Voice settings');
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Voice: Maren');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('camp');
    await click('Close');
    expect(document.activeElement).toBe(button('Actions for Maren'));
});

it('keeps rewind and fallback turn actions accessible from a player name with voice disabled', async () => {
    state.serverVoice = false;
    const onRewind = vi.fn();
    await render(createElement(PlayerLine, { item: player, mine: true, portraitUrl: null, onRewind }));
    await click('Actions for Aria');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Read this passage');
    await click('Rewind to before this turn');
    expect(onRewind).toHaveBeenCalledOnce();
    const actions = { onRetry: vi.fn(), onUndo: vi.fn() };
    await render(createElement(PlayerLine, { item: player, mine: true, portraitUrl: null, turnActions: actions }));
    await click('Actions for Aria');
    await click('Undo turn');
    expect(actions.onUndo).toHaveBeenCalledOnce();
});

it('omits empty menus and withholds whole-response actions while streaming or revealing', async () => {
    state.serverVoice = false;
    await render(createElement(PlayerLine, { item: player, mine: true, portraitUrl: null }));
    expect(host.querySelector('[aria-haspopup]')).toBeNull();
    state.serverVoice = true;
    const turnActions = { onRetry: vi.fn(), onUndo: vi.fn() };
    await render(createElement(DmMessage, { item: { ...dm, streaming: true }, turnActions }));
    expect(host.querySelector('[aria-label="DM response actions"]')).toBeNull();
    await click('Actions for Maren');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Read this passage');
    await click('Close');
    await render(createElement(DmMessage, { item: dm, reveal: null, turnActions }));
    expect(host.querySelector('[aria-label="DM response actions"]')).toBeNull();
});

it('traps keyboard focus in the sheet and returns it to the name on Escape', async () => {
    await render(createElement(PlayerLine, { item: player, mine: true, portraitUrl: null }));
    await click('Actions for Aria');
    expect(document.activeElement).toBe(button('Close'));
    await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(button('Voice settings'));
    await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button('Actions for Aria'));
});

it('provides one composer control for loading replays, playing audio, and live reveal', async () => {
    await render(createElement(NarrationControl));
    expect(host.textContent).toBe('');
    state.narration.key = 'dm1:b1';
    await render(createElement(NarrationControl));
    await click('Stop reading');
    expect(state.play.stopNarration).toHaveBeenCalledOnce();
    state.narration.playing = true;
    await render(createElement(NarrationControl));
    expect(host.querySelectorAll('button')).toHaveLength(1);
    state.play.dmReveal = {};
    await render(createElement(NarrationControl));
    await click('Skip narration and show all');
    expect(host.querySelectorAll('button')).toHaveLength(1);
    expect(state.play.stopNarration).toHaveBeenCalledTimes(2);
});
