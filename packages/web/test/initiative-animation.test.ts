// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CombatEvent, InitiativePrompt, ServerMessage } from '../src/lib/types';

const mocks = vi.hoisted(() => ({
    receive: (_message: ServerMessage) => {},
    send: vi.fn(), renderer: vi.fn(), dispose: vi.fn(),
}));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'alice', send: mocks.send, join: vi.fn(), leave: vi.fn(),
    subscribe: (listener: (message: ServerMessage) => void) => { mocks.receive = listener; },
} }));
vi.mock('../src/lib/api', () => ({ api: {
    session: async () => ({ session: { campaign_id: 'camp' }, transcript: [], busy: false }),
    campaign: async () => ({ campaign: { name: 'Campaign' }, characters: [], gameState: { combat: null, enemies: [] }, scene: null, tts: { enabled: false } }),
} }));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({ play: vi.fn(), stop: vi.fn(), unlock: vi.fn() }),
}));
vi.mock('../src/dice/renderer', () => ({ createDiceRenderer: mocks.renderer, prepareDiceAssets: vi.fn() }));
// Keep the real battle, player prompt, portals, and dice playback mounted together.
vi.mock('../src/play/ChatView', () => ({ SessionIntro: () => null, Transcript: () => null }));
vi.mock('../src/play/Composer', () => ({ Composer: () => null, SeatBar: () => null }));
vi.mock('../src/play/SessionSidebar', () => ({ SessionSidebar: () => null }));

import { PlaySurface } from '../src/play/PlaySurface';
import { resetDice, useDiceTray } from '../src/dice/presentation';
import { usePlay } from '../src/store/play';
import { useSettings } from '../src/store/settings';
import { useAnimations } from '../src/store/animation';

let root: Root;
let container: HTMLDivElement;
const result = { name: 'Aria', characterType: 'pc' as const, roll: 14, modifier: 2, total: 16 };
const events: CombatEvent[] = [
    { type: 'combat_start', round: 1 },
    { type: 'initiative', entries: [result] },
];

beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.renderer.mockImplementation((host: HTMLElement) => {
        const canvas = document.createElement('canvas');
        host.appendChild(canvas);
        return { dispose: () => { mocks.dispose(); canvas.remove(); }, finish: vi.fn(), snapshot: () => '' };
    });
    useSettings.setState({ dice: 'full', voice: false, sfx: false, battleRollAdvance: 'confirm' });
    await usePlay.getState().open('session');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(StrictMode, null, createElement(PlaySurface, { sessionId: 'session' }))); });
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    usePlay.getState().close();
    resetDice();
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it.each(['rolling', 'landed'] as const)('keeps the same initiative throw %s when the first fight starts, and on later fights', async phase => {
    for (const fight of ['first', 'second']) {
        const toolCallId = `${phase}-${fight}`;
        const prompt: InitiativePrompt = { id: `${toolCallId}-ready`, toolCallId, opening: [events[0]], entries: [
            { characterId: 'a', name: 'Aria', characterType: 'pc', playerId: 'alice', modifier: 2 },
        ] };
        await act(async () => {
            mocks.receive({ type: 'tool_start', id: toolCallId, name: 'start_combat', args: {} });
            mocks.receive({ type: 'initiative', prompt });
        });
        const button = [...container.querySelectorAll('button')].find(button => button.textContent === 'Roll dice');
        expect(button).toBeDefined();
        await act(async () => { button!.click(); });
        expect(mocks.send).toHaveBeenLastCalledWith({ type: 'roll_initiative', initiativeId: prompt.id, characterId: 'a' });
        await act(async () => {
            mocks.receive({ type: 'initiative', prompt: { ...prompt, entries: [{ ...prompt.entries[0], result }] } });
            await vi.dynamicImportSettled();
        });
        const count = mocks.renderer.mock.calls.length;
        expect(count).toBe(fight === 'first' ? 1 : 2);
        const canvas = container.querySelector('canvas');
        const card = container.querySelector('.battle-dice-card');
        const job = useDiceTray.getState().queue[0];
        expect(canvas).not.toBeNull();
        expect(card?.classList.contains('is-continuation')).toBe(true);
        expect(card?.querySelector('.battle-dice-need')?.textContent).toBe('1d20 +2');
        const land = mocks.renderer.mock.lastCall![1].onLanded as () => void;
        if (phase === 'landed') {
            await act(async () => { land(); });
            await act(async () => { await vi.advanceTimersByTimeAsync(640); });
        }

        // The server completes ready-up after 1600 ms, before the full throw/reveal ends.
        await act(async () => {
            mocks.receive({ type: 'tool_end', id: toolCallId, name: 'start_combat', result: 'Combat begins.', isError: false, events });
            await vi.dynamicImportSettled();
        });
        expect(usePlay.getState().initiative).toBeNull();
        expect(useAnimations.getState().queue).toEqual([toolCallId]);
        expect(useDiceTray.getState().queue).toEqual([job]);
        expect(mocks.renderer).toHaveBeenCalledTimes(count);
        expect(container.querySelector('canvas')).toBe(canvas);
        expect(mocks.dispose).toHaveBeenCalledTimes(count - 1);

        if (phase === 'rolling') {
            await act(async () => { land(); });
            await act(async () => { await vi.advanceTimersByTimeAsync(640); });
        }
        const next = [...container.querySelectorAll('button')].find(button => button.textContent?.startsWith('Continue '));
        expect(next).toBeDefined();
        await act(async () => { next!.click(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(useDiceTray.getState().queue).toEqual([]);
        expect(useAnimations.getState().queue).toEqual([]);
        expect(mocks.send).toHaveBeenCalledTimes(count);
    }
});
