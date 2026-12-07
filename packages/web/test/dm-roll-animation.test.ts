// @vitest-environment happy-dom
import { act, createElement, Fragment, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlayerRollPrompt, ServerMessage } from '../src/lib/types';
import type { createDiceRenderer } from '../src/dice/renderer';

type DiceRenderOptions = Parameters<typeof createDiceRenderer>[1];

const mocks = vi.hoisted(() => ({
    receive: (_message: ServerMessage) => {},
    send: vi.fn(), renderer: vi.fn(), session: vi.fn(),
}));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'alice', send: mocks.send, join: vi.fn(), leave: vi.fn(),
    subscribe: (listener: (message: ServerMessage) => void) => { mocks.receive = listener; },
} }));
vi.mock('../src/lib/api', () => ({ api: {
    session: mocks.session,
    campaign: async () => ({ campaign: { name: 'Campaign' }, characters: [], gameState: { combat: null, enemies: [] }, scene: null, tts: { enabled: false } }),
} }));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({ play: vi.fn(), stop: vi.fn(), unlock: vi.fn() }),
}));
vi.mock('../src/dice/renderer', () => ({ createDiceRenderer: mocks.renderer, prepareDiceAssets: vi.fn() }));
vi.mock('../src/store/app', () => ({
    useApp: (select: (state: { status: { tts: { enabled: boolean } }; toast: () => void }) => unknown) =>
        select({ status: { tts: { enabled: false } }, toast: () => {} }),
}));

import { DiceTray } from '../src/dice/DiceTray';
import { RollCardResult } from '../src/dice/RollCardResult';
import { BattleDiceOverlay } from '../src/components/combat/BattleDiceOverlay';
import { useDiceTray } from '../src/dice/presentation';
import { ToolCard } from '../src/play/items';
import { PlayerRoll } from '../src/play/PlayerRoll';
import { holdIndex, isHeldBack } from '../src/play/transcript';
import { useAnimations } from '../src/store/animation';
import { usePlay } from '../src/store/play';
import { useSettings } from '../src/store/settings';

let root: Root;
let container: HTMLDivElement;
let serial = 0;
let key: string;
const result = 'Rolling for: Search party finds the camp\nRoll: 1d20\n  1d20: [1] = 1\nTotal: 1';

function Transcript() {
    const items = usePlay(s => s.items);
    const queue = useAnimations(s => s.queue);
    const hold = holdIndex(items, queue);
    return createElement(Fragment, null, items.filter((_, index) => hold === -1 || index <= hold)
        .map(item => item.kind === 'tool' ? createElement(ToolCard, { key: item.key, item }) : null));
}

async function mount(cards = true) {
    await act(async () => {
        root.render(createElement(StrictMode, null, createElement(DiceTray), cards && createElement(Transcript)));
    });
}

async function receiveRoll() {
    await act(async () => {
        mocks.receive({ type: 'tool_start', id: key, name: 'roll_dice', args: { formula: '1d20' } });
        mocks.receive({ type: 'tool_end', id: key, name: 'roll_dice', result, isError: false });
        mocks.receive({ type: 'text_delta', delta: 'The camp remains hidden.' });
        await vi.dynamicImportSettled();
    });
}

const narrationHeld = () => {
    const { items } = usePlay.getState();
    return isHeldBack(items, useAnimations.getState().queue, items.at(-1)!.key);
};
const skipButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Skip dice animation"]');

beforeEach(async () => {
    vi.useFakeTimers(); vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    key = `dm-animation-${++serial}`;
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp' }, transcript: [], busy: false });
    mocks.renderer.mockImplementation((host: HTMLElement, options: DiceRenderOptions) => {
        const canvas = document.createElement('canvas');
        host.appendChild(canvas);
        return { dispose: () => canvas.remove(), finish: () => options.onLanded(), snapshot: () => 'data:image/png;base64,landed' };
    });
    useSettings.setState({ dice: 'full', voice: false, sfx: false });
    await usePlay.getState().open('session');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    usePlay.getState().close();
    container.remove();
    vi.useRealTimers(); vi.unstubAllGlobals();
});

it('keeps an attack visible through its result, then offers damage as a separate click', async () => {
    const attack: PlayerRollPrompt = { id: 'attack', toolCallId: key, characterId: 'a', playerId: 'alice', name: 'Aria', label: 'Attack Goblin', dice: '1d20 +4' };
    const damage: PlayerRollPrompt = { ...attack, id: 'damage', label: 'Damage against Goblin', dice: '1d8 +4', reason: 'Hit! 19 vs AC 10. Roll damage.' };
    await act(async () => {
        root.render(createElement(StrictMode, null, createElement(DiceTray), createElement(PlayerRoll)));
        mocks.receive({ type: 'dm_start' });
        mocks.receive({ type: 'tool_start', id: key, name: 'unit_action', args: { action_type: 'attack' } });
        mocks.receive({ type: 'player_roll', prompt: attack });
    });
    const rollButton = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Roll dice');
    expect(container.textContent).toContain('Attack Goblin');
    expect(container.textContent).not.toContain('1d8');
    await act(async () => rollButton()!.click());
    await act(async () => mocks.receive({ type: 'player_roll', prompt: null }));
    expect(container.textContent).toContain('Rolling…');
    await act(async () => {
        mocks.receive({ type: 'player_roll_result', prompt: attack, event: { type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 15, modifier: 4, total: 19, ac: 10, hit: true, playerRollId: attack.id }, diceThrow: { seed: 123 } });
        mocks.receive({ type: 'player_roll', prompt: damage });
        await vi.dynamicImportSettled();
    });
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(container.textContent).toContain('Attack Goblin');
    expect(container.textContent).not.toContain('Damage against Goblin');
    expect(rollButton()).toBeUndefined();
    expect(mocks.renderer.mock.calls.at(-1)?.[1]).toMatchObject({ values: [15], seed: 123 });
    await act(async () => { skipButton()!.click(); });
    expect(container.textContent).toContain('Damage against Goblin');
    expect(container.textContent).toContain('1d8 +4');
    expect(rollButton()?.disabled).toBe(false);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await act(async () => rollButton()!.click());
    expect(mocks.send.mock.calls[1][0]).toMatchObject({ type: 'roll', rollId: damage.id });
});

it.each(['full', 'quick'] as const)('animates a live DM roll inline in %s mode before revealing the result and narration', async mode => {
    useSettings.setState({ dice: mode });
    await mount();
    await receiveRoll();
    expect(mocks.renderer).toHaveBeenCalledTimes(1);
    const options = mocks.renderer.mock.calls[0][1] as DiceRenderOptions;
    expect(options.values).toEqual([1]);
    expect(options.duration).toBeGreaterThanOrEqual((mode === 'quick' ? 650 : 1650) * .55);
    expect(options.duration).toBeLessThanOrEqual(mode === 'quick' ? 650 : 1650);
    expect(options.gesture?.power).toBeGreaterThanOrEqual(.55);
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(container.querySelector('[aria-label="Rolling dice"]')).not.toBeNull();
    expect(skipButton()).not.toBeNull();
    expect(container.textContent).not.toContain('Natural 1');
    expect(narrationHeld()).toBe(true);
    expect(useDiceTray.getState().queue).toEqual([]);

    await act(async () => { options.onLanded(); });
    expect(container.querySelector('[aria-label="Rolled 1"]')).not.toBeNull();
    expect(narrationHeld()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(mode === 'quick' ? 700 : 1250); });
    expect(container.textContent).toContain('Natural 1');
    expect(useAnimations.getState().queue).toEqual([]);
    expect(narrationHeld()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
});

it.each(['story', 'battle'] as const)('keeps the ally %s card and controls mounted when preparation becomes a throw', async view => {
    usePlay.setState({ party: [{ id: 'bram', name: 'Bram', auto_combat: true }] as ReturnType<typeof usePlay.getState>['party'] });
    const roll = { who: 'Bram', label: 'Perception', values: [9], kept: 0, modifier: 2, total: 11, target: 'DC 12' };
    const render = () => root.render(createElement(StrictMode, null, view === 'story'
        ? createElement(RollCardResult, { roll, animate: true })
        : createElement(BattleDiceOverlay, { roll, mine: false, quick: false, onDone: () => {}, matchup: {
            kind: 'save', actionLabel: 'Perception', left: { name: 'Bram', side: 'ally', portrait: null, mine: false, down: false, rolling: true },
        } })));
    await act(async () => { render(); });
    const card = container.querySelector('section');
    const button = container.querySelector('button');
    const stage = container.querySelector(view === 'story' ? '.dice-roll-card-table' : '.battle-dice-stage');
    const footer = container.querySelector(view === 'story' ? '.dice-tray-result' : '.battle-dice-footer');
    expect(button?.disabled).toBe(true);
    expect(container.textContent).toContain('Preparing to roll');
    expect(mocks.renderer).not.toHaveBeenCalled();
    const footerText = footer?.textContent;
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await vi.dynamicImportSettled(); });
    expect(container.querySelector('section')).toBe(card);
    expect(container.querySelector('button')).toBe(button);
    expect(button?.disabled).toBe(false);
    expect(stage?.isConnected).toBe(true);
    expect(footer?.isConnected).toBe(true);
    expect(footer?.textContent).toBe(footerText);
    expect(mocks.renderer).toHaveBeenCalledTimes(1);
    const options = mocks.renderer.mock.calls[0][1] as DiceRenderOptions;
    expect(options.gesture?.power).toBeGreaterThanOrEqual(.55);
    await act(async () => { render(); });
    expect(mocks.renderer).toHaveBeenCalledTimes(1);
    expect(container.querySelector('canvas')).not.toBeNull();
});

it('waits for the DM introduction before starting the throw and supports skipping it', async () => {
    await mount();
    await act(async () => { usePlay.setState({ dmReveal: { from: 0, key: null, speech: null, pendingTools: [key] } }); });
    await receiveRoll();
    expect(container.textContent).toContain('Waiting for narration');
    expect(mocks.renderer).not.toHaveBeenCalled();
    expect(narrationHeld()).toBe(true);
    await act(async () => { usePlay.setState({ dmReveal: null }); await vi.dynamicImportSettled(); });
    expect(skipButton()).not.toBeNull();
    await act(async () => { skipButton()!.click(); });
    expect(useAnimations.getState().queue).toEqual([]);
    expect(container.textContent).toContain('Natural 1');
    expect(narrationHeld()).toBe(false);
});

it.each(['instant', 'reduced motion'] as const)('shows DM results immediately with %s', async preference => {
    if (preference === 'instant') useSettings.setState({ dice: 'off' });
    else vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    await mount();
    await receiveRoll();
    expect(useAnimations.getState().queue).toEqual([]);
    expect(skipButton()).toBeNull();
    expect(container.textContent).toContain('Natural 1');
    expect(narrationHeld()).toBe(false);
});

it('releases narration when the virtualized DM roll card is offscreen', async () => {
    await mount(false);
    await receiveRoll();
    expect(narrationHeld()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(useAnimations.getState().queue).toEqual([]);
    expect(narrationHeld()).toBe(false);
});

it('keeps historical DM rolls settled when the transcript is reloaded', async () => {
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp' }, busy: false, transcript: [
        { kind: 'tool', name: 'roll_dice', args: {}, result, isError: false, timestamp: 1 },
    ] });
    usePlay.getState().close();
    await usePlay.getState().open('session');
    await mount();
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(useAnimations.getState().queue).toEqual([]);
    expect(skipButton()).toBeNull();
    expect(container.textContent).toContain('Natural 1');
});

it('replays a settled roll card using its stored angle, power, and seed without firing live callbacks or server calls', async () => {
    const onDone = vi.fn();
    const storedThrow = {
        seed: 135792468,
        gesture: { origin: { x: 0.18, y: 0.82 }, direction: { x: 0.6, y: -0.8 }, power: 0.91, spin: -0.35 },
    };
    const roll = { who: 'Poop Man', label: 'Persuasion Check', values: [3], kept: 0, modifier: 0, total: 3, target: 'DC 17', success: false, outcome: 'Failure', throw: storedThrow };
    await act(async () => {
        root.render(createElement(RollCardResult, { roll, onDone, toolCallId: 'replay-stored' }));
        await vi.dynamicImportSettled();
    });
    const replayButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Replay dice roll"]');
    expect(replayButton()).not.toBeNull();
    mocks.renderer.mockClear();

    await act(async () => {
        replayButton()!.click();
        await vi.dynamicImportSettled();
    });
    expect(mocks.renderer).toHaveBeenCalledTimes(1);
    const options = mocks.renderer.mock.calls[0][1] as DiceRenderOptions;
    expect(options.values).toEqual([3]);
    expect(options.gesture).toEqual(storedThrow.gesture);
    expect(options.seed).toBe(storedThrow.seed);
    expect(options.duration).toBe(1650);
    expect(skipButton()).not.toBeNull();
    expect(replayButton()).toBeNull();
    // Roll result bar stays mounted with the empty track and DC tickline during replay.
    expect(container.querySelector('.roll-result-track')).not.toBeNull();
    expect(container.querySelector('.roll-result-marker')?.getAttribute('style')).toContain('left: 85%');
    expect(container.querySelector('.roll-result-fill')?.getAttribute('style')).toContain('width: 0%');
    expect(container.querySelector('[role="meter"]')).toBeNull();

    await act(async () => { options.onLanded(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1250); });
    expect(replayButton()).not.toBeNull();
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('3');
    expect(onDone).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();

    // A second replay reuses the exact same gesture, seed, and timing.
    mocks.renderer.mockClear();
    await act(async () => {
        replayButton()!.click();
        await vi.dynamicImportSettled();
    });
    expect(mocks.renderer).toHaveBeenCalledTimes(1);
    const second = mocks.renderer.mock.calls[0][1] as DiceRenderOptions;
    expect(second.gesture).toEqual(storedThrow.gesture);
    expect(second.seed).toBe(storedThrow.seed);
    expect(second.duration).toBe(options.duration);
});
