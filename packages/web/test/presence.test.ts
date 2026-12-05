import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DraftPresence, presenceText } from '../src/play/presence';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('throttles keystrokes, refreshes continued typing, and idles a paused or cleared draft', () => {
    const send = vi.fn(); const presence = new DraftPresence(send);
    presence.type(true);
    for (let i = 0; i < 20; i++) { vi.advanceTimersByTime(100); presence.type(true); }
    expect(send.mock.calls).toEqual([['typing'], ['typing']]);
    vi.advanceTimersByTime(3999);
    expect(send).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenLastCalledWith('idle');
    presence.type(true); presence.type(false);
    expect(send).toHaveBeenLastCalledWith('idle');
    expect(vi.getTimerCount()).toBe(0);
});

it('keeps speaking alive until dictation stops and clears timers when sent, hidden, or unmounted', () => {
    const send = vi.fn(); const presence = new DraftPresence(send);
    presence.type(true); presence.speak(true);
    presence.type(true); // dictation text cannot downgrade the microphone state
    vi.advanceTimersByTime(10_000);
    expect(send.mock.calls.slice(1)).toEqual(Array.from({ length: 6 }, () => ['speaking']));
    presence.speak(false);
    expect(send).toHaveBeenLastCalledWith('idle');
    expect(vi.getTimerCount()).toBe(0);
    presence.speak(true); presence.clear();
    const count = send.mock.calls.length;
    vi.advanceTimersByTime(10_000);
    expect(send).toHaveBeenCalledTimes(count);
    expect(send).toHaveBeenLastCalledWith('idle');
    expect(vi.getTimerCount()).toBe(0);
});

it('shows only other online seated players with their correct activity', () => {
    const players = ['aria', 'bram', 'cora'].map(id => ({ id, name: id, online: id !== 'cora', characterIds: [] }));
    const presence = [
        { playerId: 'aria', speaker: 'Aria', state: 'typing' as const, expiresAt: 6000 },
        { playerId: 'bram', speaker: 'Bram', state: 'speaking' as const, expiresAt: 6000 },
        { playerId: 'cora', speaker: 'Cora', state: 'typing' as const, expiresAt: 6000 },
        { playerId: 'unknown', speaker: 'Unknown', state: 'typing' as const, expiresAt: 6000 },
    ];
    expect(presenceText(presence, players, 'aria')).toBe('Bram is speaking…');
    expect(presenceText(presence, players, 'bram')).toBe('Aria is typing…');
    expect(presenceText(presence.map(p => ({ ...p, state: 'idle' })), players, 'aria')).toBe('');
});
