import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import type { InitiativePrompt, PlayerRollPrompt } from '../src/lib/types';
import { diceBackgrounds, diceThemes } from '../src/dice/themes';
import type { DiceMode } from '../src/store/settings';
import type { ReactNode } from 'react';

// Inspect the portal contents without needing a browser DOM for these markup assertions.
vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }));

const state = vi.hoisted(() => ({
    playerRoll: null as PlayerRollPrompt | null,
    roll: vi.fn(),
    initiative: null as InitiativePrompt | null,
    rollInitiative: vi.fn(),
    party: [] as { id: string; dice_appearance?: DiceAppearance }[],
    dice: 'full' as DiceMode,
    trayQueue: [] as unknown[],
    animQueue: [] as string[],
    minimizedKey: null as string | null,
}));
vi.mock('../src/store/play', () => ({ usePlay: (selector: (value: typeof state) => unknown) => selector(state) }));
vi.mock('../src/store/settings', () => ({ useSettings: (selector: (value: { dice: DiceMode }) => unknown) => selector({ dice: state.dice }) }));
vi.mock('../src/store/animation', () => ({ useAnimations: (selector: (value: { queue: string[] }) => unknown) => selector({ queue: state.animQueue }) }));
vi.mock('../src/dice/presentation', () => ({
    initiativeThrowKey: (initiativeId: string, characterId: string) => `initiative:${initiativeId}:${characterId}`,
    reducedDiceMotion: () => false,
    rememberThrow: vi.fn(),
    minimizeRollPrompt: vi.fn(),
    minimizeDice: vi.fn(),
    useRollPrompt: (selector: (value: { minimizedKey: string | null }) => unknown) => selector(state),
    useDiceTray: (selector: (value: { queue: { source?: 'initiative'; characterId?: string }[] }) => unknown) => selector({ queue: state.trayQueue as { source?: 'initiative'; characterId?: string }[] }),
}));
vi.mock('../src/lib/socket', () => ({ socket: { playerId: 'alice' } }));
import { PendingRollCard } from '../src/dice/DiceRollCard';
import { InitiativeReady, MinimizedInitiativeRoll, PlayerRoll } from '../src/play/PlayerRoll';

beforeEach(() => {
    state.playerRoll = { id: 'check', toolCallId: 'tool', characterId: 'a', name: 'Aria', playerId: 'alice', label: 'Perception check', reason: 'Look for tracks near the well.', dice: '1d20 +2' };
    state.initiative = null;
    state.party = [{ id: 'a', dice_appearance: { color: 'emerald', background: 'forest' } }];
    state.dice = 'full';
    state.trayQueue = [];
    state.animQueue = [];
    state.minimizedKey = null;
});

it('offers initiative in the story only for the owning player and shows server results', () => {
    state.initiative = { id: 'ready', toolCallId: 'start', opening: [], entries: [
        { characterId: 'a', name: 'Aria', characterType: 'pc', playerId: 'alice' },
        { characterId: 'b', name: 'Bram', characterType: 'pc', playerId: 'bob' },
    ] };
    const pending = renderToStaticMarkup(createElement(InitiativeReady));
    expect(pending).toContain('aria-label="Roll initiative for Aria"');
    expect(pending).not.toContain('aria-label="Roll initiative for Bram"');
    expect(pending).toContain('Waiting to roll');
    state.initiative.entries[0].result = { name: 'Aria', characterType: 'pc', roll: 14, modifier: 2, total: 16 };
    const rolled = renderToStaticMarkup(createElement(InitiativeReady));
    expect(rolled).toContain('Aria rolled 14, modifier 2, initiative 16');
    expect(rolled).not.toContain('<button');
    state.initiative = null;
    expect(renderToStaticMarkup(createElement(InitiativeReady))).toBe('');
});

it('opens the swipeable dice modal with character style and an accessible roll button for its owner', () => {
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('dice-tray dice-tray-prompt is-mine');
    expect(html).toContain(`--dice-body:${diceThemes.emerald.body}`);
    expect(html).toContain(`--tray-rail:${diceBackgrounds.forest.rail}`);
    expect(html).toContain('dice-throw-surface');
    expect(html).toContain('Perception check');
    expect(html).toContain('<p class="dice-roll-reason">Look for tracks near the well.</p>');
    expect(html).toContain('1d20 +2');
    expect(html).not.toContain('Your roll');
    expect(html).not.toContain('Flick the dice');
    expect(html).not.toContain('dice-tray-session-footer');
    expect(html).toContain('aria-label="Minimize roll to chat"');
    expect(html).toContain('dice-ready-modifier">+2</span>');
    expect(html).toMatch(/<button[^>]*>Roll dice<\/button>/);
    expect(html).not.toContain('Roll needed to pass');
});

it('uses the shared battlefield frame for our roll and keeps other players from rolling it', () => {
    const battleHost = {} as HTMLElement;
    const html = renderToStaticMarkup(createElement(PlayerRoll, { battleHost }));
    expect(html).toContain('battle-dice-card is-mine');
    expect(html).toContain('Your roll');
    expect(html).toContain('Roll dice');
    expect(html).toContain('dice-throw-surface');
    expect(html).not.toContain('dice-tray-prompt');
    state.dice = 'off';
    const instant = renderToStaticMarkup(createElement(PlayerRoll, { battleHost }));
    expect(instant).toContain('Roll dice');
    expect(instant).not.toContain('dice-throw-surface');
    state.playerRoll!.playerId = 'bob';
    expect(renderToStaticMarkup(createElement(PlayerRoll, { battleHost }))).toBe('');
});

it('keeps the roll button accessible without a 3D throw stage when dice animations are off', () => {
    state.dice = 'off';
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('dice-tray dice-tray-prompt is-mine');
    expect(html).not.toContain('dice-throw-surface');
    expect(html).toMatch(/<button[^>]*>Roll dice<\/button>/);
});

it('hides only the closed prompt and leaves its own inline card available', () => {
    state.minimizedKey = 'tool';
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toMatch(/<section[^>]*hidden=""/);
    expect(renderToStaticMarkup(createElement(PendingRollCard, { prompt: state.playerRoll! }))).toContain('Open dice roll for Aria');
    state.playerRoll!.toolCallId = 'next-tool';
    expect(renderToStaticMarkup(createElement(PlayerRoll))).not.toContain('hidden=""');
});

it('retains non-d20 formulas and advantage information without inventing a modifier', () => {
    state.playerRoll!.dice = '2d4 +2';
    let html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('class="dice-tray-formula">2d4 +2');
    expect(html.match(/data-sides="4"/g)).toHaveLength(2);
    expect(html).not.toContain('data-sides="20"');
    expect(html).not.toContain('<text');
    state.playerRoll!.dice = '2d20 (disadvantage) -2';
    html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('class="dice-tray-formula">2d20 (disadvantage) -2');
    expect(html).toContain('dice-ready-modifier">−2</span>');
    expect(html.match(/data-sides="20"/g)).toHaveLength(2);
});

it('previews bonus dice and the check roll mode in both story and battle prompts', () => {
    state.playerRoll!.check = { dc: 15, modifier: 2, rollMode: 'advantage', bonus: { dice: '1d4', label: 'Guidance' } };
    for (const battleHost of [undefined, {} as HTMLElement]) {
        const html = renderToStaticMarkup(createElement(PlayerRoll, { battleHost }));
        expect(html.match(/data-sides="20"/g)).toHaveLength(2);
        expect(html.match(/data-sides="4"/g)).toHaveLength(1);
        expect(html).toContain('Grab &amp; flick to roll');
    }
});

it('provides a chat launcher for a minimized initiative roll belonging to this player', () => {
    state.initiative = { id: 'ready', toolCallId: 'start', opening: [], entries: [
        { characterId: 'a', name: 'Aria', modifier: 3, characterType: 'pc', playerId: 'alice' },
        { characterId: 'b', name: 'Bram', modifier: 1, characterType: 'pc', playerId: 'bob' },
    ] };
    expect(renderToStaticMarkup(createElement(MinimizedInitiativeRoll))).toBe('');
    state.minimizedKey = 'initiative:ready:a';
    expect(renderToStaticMarkup(createElement(MinimizedInitiativeRoll))).toContain('Open dice roll for Aria: Initiative');
    state.minimizedKey = 'initiative:ready:b';
    expect(renderToStaticMarkup(createElement(MinimizedInitiativeRoll))).toBe('');
});

it('waits until any currently animating dice roll finishes before popping up the next prompt', () => {
    state.animQueue = ['previous-roll'];
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
    state.animQueue = [];
    state.trayQueue = [{ id: 1 }];
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
    state.trayQueue = [];
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toContain('dice-tray-prompt');
});

it.each([
    [15, 2, 'Roll 13+ on the d20'],
    [15, -2, 'Roll 17+ on the d20'],
    [15, 14, 'Any d20 roll passes'],
    [25, 2, 'Even a 20 falls short'],
])('shows DC %s and modifier %s before the player rolls', (dc, modifier, requirement) => {
    state.playerRoll!.check = { dc, modifier };
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain(`DC ${dc}`);
    expect(html).toContain(requirement);
    expect(html).not.toContain('modifier included');
    expect(html).toContain(`dice-ready-modifier">${modifier >= 0 ? '+' : '−'}${Math.abs(modifier)}</span>`);
    expect(html).toContain('Roll dice');
});

it('does not pop up the floating modal for other players and renders an inline waiting card in chat instead', () => {
    state.playerRoll!.playerId = 'bob';
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
    const html = renderToStaticMarkup(createElement(PendingRollCard, {
        prompt: state.playerRoll!,
        appearance: { color: 'emerald', background: 'forest' },
    }));
    expect(html).toContain('dice-roll-card');
    expect(html).toContain(`--dice-body:${diceThemes.emerald.body}`);
    expect(html).toContain('Waiting for Aria to roll');
    expect(html).toContain('Look for tracks near the well.');
    expect(html).not.toContain('dice-throw-surface');
    expect(html).not.toContain('<button');
});

it('shows the combined roll bar with tick-anchored chance below the tray and in battle, including with animations off', () => {
    state.playerRoll!.check = { dc: 18, modifier: 0 };
    state.playerRoll!.dice = '1d20';
    for (const dice of ['full', 'off'] as const) {
        state.dice = dice;
        for (const battleHost of [undefined, {} as HTMLElement]) {
            const html = renderToStaticMarkup(createElement(PlayerRoll, { battleHost }));
            expect(html).toContain('15% chance of success. Show roll breakdown');
            expect(html).toContain('aria-expanded="false"');
            expect(html).toContain('left:90%;transform:translateX(-90%)');
            expect(html).toContain('roll-result-track');
            expect(html).not.toContain('roll-chance-track');
        }
    }
});

it('includes bonus dice in the chance and does not claim a bare d20 is enough', () => {
    state.playerRoll!.check = { dc: 18, modifier: 0, bonus: { dice: '1d4', label: 'Guidance' } };
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('27.5% chance of success');
    expect(html).toContain('Total 18+ with Guidance');
    expect(html).not.toContain('Roll 18+ on the d20');
    state.playerRoll!.check = undefined;
    expect(renderToStaticMarkup(createElement(PlayerRoll))).not.toContain('roll-chance');
});

it('shows a text placeholder for the owning player with a keyboard-accessible modal launcher', () => {
    state.playerRoll!.check = { dc: 15, modifier: 2 };
    const html = renderToStaticMarkup(createElement(PendingRollCard, { prompt: state.playerRoll! }));
    expect(html).toContain('Waiting for roll…');
    expect(html).toContain('Look for tracks near the well.');
    expect(html).toContain('Aria');
    expect(html).toContain('Perception check');
    expect(html).not.toContain('dice-roll-card');
    expect(html).not.toContain('roll-table');
    expect(html).not.toContain('dice-ready');
    expect(html).not.toContain('dice-throw-surface');
    expect(html).toContain('<button');
    expect(html).toContain('aria-label="Open dice roll for Aria: Perception check"');
});

it('does not pop up the floating modal when a player is away and shows reconnect status inline', () => {
    state.playerRoll!.playerId = null;
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
    expect(renderToStaticMarkup(createElement(PendingRollCard, { prompt: state.playerRoll! }))).toContain('Waiting for Aria to reconnect');
    state.playerRoll = null;
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
});

it('opens the swipeable dice roller modal for a pending player initiative roll', () => {
    state.playerRoll = null;
    state.initiative = { id: 'ready', toolCallId: 'start', opening: [], entries: [
        { characterId: 'a', name: 'Aria', modifier: 3, characterType: 'pc', playerId: 'alice', diceAppearance: { color: 'emerald', background: 'forest' } },
        { characterId: 'b', name: 'Bram', modifier: 1, characterType: 'pc', playerId: 'bob' },
    ] };
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('dice-tray dice-tray-prompt is-mine');
    expect(html).toContain(`--dice-body:${diceThemes.emerald.body}`);
    expect(html).toContain(`--tray-rail:${diceBackgrounds.forest.rail}`);
    expect(html).toContain('dice-throw-surface');
    expect(html).not.toContain('Your roll');
    expect(html).toContain('Initiative');
    expect(html).toContain('1d20 +3');
    expect(html).toContain('dice-ready-modifier">+3</span>');
    expect(html).toMatch(/<button[^>]*>Roll dice<\/button>/);

    // Keeps the roll button accessible without a 3D throw stage when dice animations are off.
    state.dice = 'off';
    const noAnim = renderToStaticMarkup(createElement(PlayerRoll));
    expect(noAnim).toContain('dice-tray dice-tray-prompt is-mine');
    expect(noAnim).not.toContain('dice-throw-surface');
    expect(noAnim).toMatch(/<button[^>]*>Roll dice<\/button>/);

    // Hides once the player's own initiative roll has landed (even while waiting for others).
    state.dice = 'full';
    state.initiative.entries[0].result = { name: 'Aria', characterType: 'pc', roll: 14, modifier: 3, total: 17 };
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
});

it('does not spoil an initiative result in the story bar while its 3D tray roll is still playing', () => {
    state.initiative = { id: 'ready', toolCallId: 'start', opening: [], entries: [
        { characterId: 'a', name: 'Aria', modifier: 2, characterType: 'pc', playerId: 'alice', result: { name: 'Aria', characterType: 'pc', roll: 14, modifier: 2, total: 16 } },
    ] };
    state.trayQueue = [{ source: 'initiative', characterId: 'a' }];
    const rolling = renderToStaticMarkup(createElement(InitiativeReady));
    expect(rolling).toContain('Rolling…');
    expect(rolling).not.toContain('Aria rolled 14');

    state.trayQueue = [];
    const landed = renderToStaticMarkup(createElement(InitiativeReady));
    expect(landed).toContain('Aria rolled 14, modifier 2, initiative 16');
});
