import { afterEach, expect, it, vi } from 'vitest';
import { PlayerRollGate, PLAYER_ROLL_RECONNECT_MS } from '../src/player-roll';

afterEach(() => vi.useRealTimers());

function setup() {
    vi.useFakeTimers();
    const owners = new Map([['a', 'alice']]);
    const changed = vi.fn();
    const gate = new PlayerRollGate('check', { characterId: 'a', name: 'Aria', label: 'Perception check', dice: '1d20 +2' },
        id => owners.get(id) ?? null, changed);
    const done = vi.fn();
    void gate.done.then(done, () => {});
    return { gate, owners, changed, done };
}

it('waits indefinitely for an online player, rejects other seats, and accepts the click once', async () => {
    const { gate, done } = setup();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(done).not.toHaveBeenCalled();
    expect(() => gate.roll('bob')).toThrow('own character');
    gate.roll('alice'); gate.roll('alice');
    await gate.done;
    expect(done).toHaveBeenCalledOnce();
    expect(() => gate.roll('bob')).toThrow('own character');
});

it('retains a roll on reconnect, follows ownership changes, and gives absent players a grace period', async () => {
    const { gate, owners, done } = setup();
    owners.clear(); gate.refresh();
    await vi.advanceTimersByTimeAsync(PLAYER_ROLL_RECONNECT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    owners.set('a', 'new-alice'); gate.refresh();
    await vi.advanceTimersByTimeAsync(PLAYER_ROLL_RECONNECT_MS * 2);
    expect(done).not.toHaveBeenCalled();
    expect(gate.snapshot().playerId).toBe('new-alice');
    expect(() => gate.roll('alice')).toThrow('own character');
    owners.clear(); gate.refresh();
    await vi.advanceTimersByTimeAsync(PLAYER_ROLL_RECONNECT_MS);
    await gate.done;
    expect(done).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
});

it('cancels without releasing the engine roll or leaving reconnect timers', async () => {
    const { gate, owners, done } = setup();
    owners.clear(); gate.refresh();
    const canceled = expect(gate.done).rejects.toThrow('canceled');
    gate.cancel(); gate.cancel();
    await canceled;
    expect(done).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
});
