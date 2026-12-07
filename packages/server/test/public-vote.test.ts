import { afterEach, expect, it, vi } from 'vitest';
import type { PublicVoteRequest } from '@agentic-dungeons/engine';
import { PUBLIC_VOTE_RECONNECT_MS, PublicVoteGate } from '../src/vote';

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const baseRequest: PublicVoteRequest = {
    question: 'Take the goblin cave quest?',
    options: [
        { id: 'opt_1', label: 'Accept' },
        { id: 'opt_2', label: 'Decline' },
    ],
    voters: [
        { voterId: 'c1', name: 'Aria', kind: 'human' },
        { voterId: 'c2', name: 'Bram', kind: 'human' },
    ],
    allowAbstain: true,
};

it('lets players switch votes until everyone has voted and resolves with final ballots', async () => {
    const owners = new Map<string, string>([['c1', 'alice'], ['c2', 'bob']]);
    const updates: unknown[] = [];
    const gate = new PublicVoteGate('tool-1', baseRequest, id => owners.get(id) ?? null, p => updates.push(p));
    gate.start();

    gate.vote('alice', 'c1', 'opt_1');
    gate.vote('alice', 'c1', 'opt_2'); // switch before Bob votes
    gate.vote('bob', 'c2', null); // abstain

    const ballots = await gate.done;
    expect(ballots).toEqual([
        { voterId: 'c1', name: 'Aria', kind: 'human', optionId: 'opt_2' },
        { voterId: 'c2', name: 'Bram', kind: 'human', optionId: null },
    ]);
    expect(updates.length).toBe(3);
});

it('rejects invalid options and abstentions when allowAbstain is false', () => {
    const owners = new Map<string, string>([['c1', 'alice']]);
    const gate = new PublicVoteGate(
        'tool-2',
        { ...baseRequest, voters: [baseRequest.voters[0]], allowAbstain: false },
        id => owners.get(id) ?? null,
        () => {},
    );
    gate.start();
    expect(() => gate.vote('alice', 'c1', null)).toThrow('Abstaining is not allowed');
    expect(() => gate.vote('alice', 'c1', 'opt_99')).toThrow('listed vote options');
    expect(() => gate.vote('bob', 'c1', 'opt_1')).toThrow('own character');
});

it('auto-abstains a player who disconnects past the reconnect grace window', async () => {
    vi.useFakeTimers();
    const owners = new Map<string, string | null>([['c1', 'alice'], ['c2', 'bob']]);
    const gate = new PublicVoteGate('tool-3', baseRequest, id => owners.get(id) ?? null, () => {});
    gate.start();

    gate.vote('alice', 'c1', 'opt_1');
    owners.set('c2', null);
    gate.refresh();

    await vi.advanceTimersByTimeAsync(PUBLIC_VOTE_RECONNECT_MS);
    const ballots = await gate.done;
    expect(ballots).toEqual([
        { voterId: 'c1', name: 'Aria', kind: 'human', optionId: 'opt_1' },
        { voterId: 'c2', name: 'Bram', kind: 'human', optionId: null, reason: 'Away' },
    ]);
});

it('falls back to abstaining if an AI voter decider fails or returns null', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const req: PublicVoteRequest = {
        ...baseRequest,
        voters: [{ voterId: 'mira', name: 'Mira', kind: 'ai' }],
    };
    const gate = new PublicVoteGate(
        'tool-4',
        req,
        () => null,
        () => {},
        async () => { throw new Error('model timeout'); },
    );
    gate.start();
    const ballots = await gate.done;
    expect(ballots).toEqual([{ voterId: 'mira', name: 'Mira', kind: 'ai', optionId: null }]);
    expect(warn).toHaveBeenCalled();
});
