import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { PlayerRollPrompt } from '../src/lib/types';

const state = vi.hoisted(() => ({ playerRoll: null as PlayerRollPrompt | null, roll: vi.fn() }));
vi.mock('../src/store/play', () => ({ usePlay: (selector: (value: typeof state) => unknown) => selector(state) }));
vi.mock('../src/lib/socket', () => ({ socket: { playerId: 'alice' } }));
import { PlayerRoll } from '../src/play/PlayerRoll';

beforeEach(() => {
    state.playerRoll = { id: 'check', toolCallId: 'tool', characterId: 'a', name: 'Aria', playerId: 'alice', label: 'Perception check', dice: '1d20 +2' };
});

it('shows the requested check, dice, and an accessible roll button to its owner', () => {
    const html = renderToStaticMarkup(createElement(PlayerRoll));
    expect(html).toContain('Perception check');
    expect(html).toContain('1d20 +2');
    expect(html).toContain('Your roll. The DM is waiting for you.');
    expect(html).toMatch(/<button[^>]*>Roll dice<\/button>/);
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
