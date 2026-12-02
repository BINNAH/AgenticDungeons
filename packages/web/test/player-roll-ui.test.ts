import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { InitiativePrompt, PlayerRollPrompt } from '../src/lib/types';

const state = vi.hoisted(() => ({ playerRoll: null as PlayerRollPrompt | null, roll: vi.fn(), initiative: null as InitiativePrompt | null, rollInitiative: vi.fn() }));
vi.mock('../src/store/play', () => ({ usePlay: (selector: (value: typeof state) => unknown) => selector(state) }));
vi.mock('../src/lib/socket', () => ({ socket: { playerId: 'alice' } }));
import { InitiativeReady, PlayerRoll } from '../src/play/PlayerRoll';

beforeEach(() => {
    state.playerRoll = { id: 'check', toolCallId: 'tool', characterId: 'a', name: 'Aria', playerId: 'alice', label: 'Perception check', dice: '1d20 +2' };
    state.initiative = null;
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

it('shows the requested check, dice, and an accessible roll button to its owner', () => {
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('Perception check');
    expect(html).toContain('1d20 +2');
    expect(html).toContain('Your roll. The DM is waiting for you.');
    expect(html).toMatch(/<button[^>]*>Roll dice<\/button>/);
    expect(html).not.toContain('Roll needed to pass');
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
    expect(html).toContain(`total ${dc}+ to pass`);
    expect(html).toContain('Roll dice');
});

it('shows spectators who is rolling without exposing a roll button', () => {
    state.playerRoll!.playerId = 'bob';
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('Waiting for Aria to roll');
    expect(html).not.toContain('<button');
});

it('shows reconnect status and disappears when the request clears', () => {
    state.playerRoll!.playerId = null;
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toContain('Waiting for Aria to reconnect');
    state.playerRoll = null;
    expect(renderToStaticMarkup(createElement(PlayerRoll))).toBe('');
});
