import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InitiativeRequest } from '@agentic-dungeons/engine';
import { InitiativeGate, INITIATIVE_RECONNECT_MS, INITIATIVE_REVEAL_MS } from '../src/initiative';

afterEach(() => vi.useRealTimers());

function setup() {
    vi.useFakeTimers();
    const owners = new Map([['a', 'alice'], ['b', 'bob']]);
    const participants: InitiativeRequest['participants'] = [
        { id: 'a', name: 'Aria', characterType: 'pc', modifier: 2 },
        { id: 'b', name: 'Bram', characterType: 'pc', modifier: 1 },
        { id: 'c', name: 'Cora', characterType: 'pc', modifier: 1 },
        { id: 'g', name: 'Goblin', characterType: 'npc', modifier: 2 },
    ];
    const roll = vi.fn((id: string) => { const p = participants.find(p => p.id === id)!; return { name: p.name, characterType: p.characterType, roll: 12, modifier: p.modifier, total: 12 + p.modifier }; });
    const changed = vi.fn();
    const gate = new InitiativeGate('tool-1', { participants, opening: [{ type: 'combat_start', round: 1 }], roll }, id => owners.get(id) ?? null, changed);
    return { gate, owners, roll, changed };
}

describe('shared initiative readiness', () => {
    it('waits indefinitely for connected players, rolls absent participants automatically, and accepts independent clicks once', async () => {
        const { gate, roll } = setup();
        const done = vi.fn(); void gate.done.then(done);
        expect(roll.mock.calls.map(c => c[0])).toEqual(['c', 'g']);
        expect(gate.snapshot().entries.slice(0, 2).every(e => !e.result)).toBe(true);
        expect(gate.snapshot().entries.map(e => e.modifier)).toEqual([2, 1, 1, 2]);
        await vi.advanceTimersByTimeAsync(180_000);
        expect(done).not.toHaveBeenCalled();
        gate.roll('bob', 'b'); gate.roll('bob', 'b');
        expect(roll.mock.calls.map(c => c[0])).toEqual(['c', 'g', 'b']);
        expect(gate.snapshot().entries[0].result).toBeUndefined();
        gate.roll('alice', 'a');
        await vi.advanceTimersByTimeAsync(INITIATIVE_REVEAL_MS - 1);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await gate.done;
        expect(done).toHaveBeenCalledOnce();
    });

    it('rejects spectators and rolls for someone else, including after results exist', async () => {
        const { gate, roll } = setup();
        expect(() => gate.roll('alice', 'b')).toThrow('own character');
        expect(() => gate.roll('spectator', 'a')).toThrow('own character');
        expect(() => gate.roll('alice', 'g')).toThrow('own character');
        expect(() => gate.roll('alice', 'missing')).toThrow('own character');
        expect(roll).toHaveBeenCalledTimes(2);
        gate.roll('alice', 'a');
        expect(() => gate.roll('bob', 'a')).toThrow('own character');
        const canceled = expect(gate.done).rejects.toThrow('canceled'); gate.cancel(); await canceled;
    });

    it('preserves a pending roll across reconnect and does not reset a completed one', async () => {
        const { gate, owners, roll } = setup();
        gate.roll('bob', 'b');
        owners.delete('a'); gate.refresh();
        await vi.advanceTimersByTimeAsync(INITIATIVE_RECONNECT_MS - 1);
        expect(gate.snapshot().entries[0].result).toBeUndefined();
        owners.set('a', 'alice'); gate.refresh();
        await vi.advanceTimersByTimeAsync(INITIATIVE_RECONNECT_MS * 2);
        expect(gate.snapshot().entries[0].result).toBeUndefined();
        expect(roll.mock.calls.filter(c => c[0] === 'b')).toHaveLength(1);
        gate.roll('alice', 'a'); await vi.advanceTimersByTimeAsync(INITIATIVE_REVEAL_MS); await gate.done;
    });

    it('releases disconnected players after the grace period and cancels cleanly', async () => {
        const { gate, owners } = setup();
        owners.clear(); gate.refresh();
        await vi.advanceTimersByTimeAsync(INITIATIVE_RECONNECT_MS);
        expect(gate.snapshot().entries.every(e => e.result)).toBe(true);
        await vi.advanceTimersByTimeAsync(INITIATIVE_REVEAL_MS); await gate.done;
        expect(vi.getTimerCount()).toBe(0);
        const second = setup().gate;
        const canceled = expect(second.done).rejects.toThrow('canceled');
        second.cancel(); await canceled;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('follows a legitimate seat transfer without accepting the former owner’s click', async () => {
        const { gate, owners } = setup();
        owners.set('a', 'new-alice'); gate.refresh();
        expect(gate.snapshot().entries[0].playerId).toBe('new-alice');
        expect(() => gate.roll('alice', 'a')).toThrow('own character');
        gate.roll('new-alice', 'a'); gate.roll('bob', 'b');
        await vi.advanceTimersByTimeAsync(INITIATIVE_REVEAL_MS); await gate.done;
    });
});
