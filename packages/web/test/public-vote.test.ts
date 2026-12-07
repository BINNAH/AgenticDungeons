import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { PublicVotePrompt, PublicVoteResult } from '../src/lib/types';

const state = vi.hoisted(() => ({
    publicVote: null as PublicVotePrompt | null,
    castVote: vi.fn(),
    dmReveal: null as { pendingTools?: string[] } | null,
    party: [] as Array<{ id: string; name: string; portraitUrl?: string | null }>,
    portraits: {} as Record<string, string>,
}));

vi.mock('../src/store/play', () => ({ usePlay: (selector: (value: typeof state) => unknown) => selector(state) }));
vi.mock('../src/lib/socket', () => ({ socket: { playerId: 'alice' } }));

import { PendingPublicVoteCard, PublicVoteDock, ResolvedPublicVoteCard } from '../src/play/PublicVoteCard';
import { groupStoryTiles, isStoryTile } from '../src/play/story-tiles';
import { applyLive, fromTranscript } from '../src/play/transcript';

beforeEach(() => {
    state.publicVote = null;
    state.castVote.mockReset();
    state.dmReveal = null;
    state.party = [
        { id: 'c1', name: 'Aria', portraitUrl: '/portraits/aria.png' },
        { id: 'c2', name: 'Mira', portraitUrl: '/portraits/mira.png' },
        { id: 'c3', name: 'Bram', portraitUrl: null },
    ];
    state.portraits = {};
});

it('renders the live public vote dock with interactive buttons for the seated player and AI voter badges', () => {
    state.publicVote = {
        id: 'vote-1',
        toolCallId: 'tool-1',
        question: 'Should Poop Man poop in the well again?',
        context: 'Elder Maren is glaring.',
        allowAbstain: true,
        options: [
            { id: 'opt_1', label: 'Yes, let him' },
            { id: 'opt_2', label: 'No, stop him' },
        ],
        entries: [
            { voterId: 'c1', name: 'Aria', kind: 'human', playerId: 'alice', voted: false, optionId: null },
            { voterId: 'c2', name: 'Mira', kind: 'ai', playerId: null, voted: true, optionId: 'opt_2', reason: 'We drink from that well.' },
        ],
    };

    const html = renderToStaticMarkup(createElement(PublicVoteDock));
    expect(html).toContain('Public Vote');
    expect(html).toContain('1 / 2 voted');
    expect(html).toContain('Should Poop Man poop in the well again?');
    expect(html).toContain('Elder Maren is glaring.');
    expect(html).toContain('Yes, let him');
    expect(html).toContain('No, stop him');
    expect(html).toContain('Mira');
    expect(html).toContain('AI');
    expect(html).toContain('We drink from that well.');
    expect(html).toContain('Abstain');
    expect(html).toContain('Waiting on Aria');
    expect(html).toContain('/portraits/aria.png');
    expect(html).toContain('/portraits/mira.png');

    const pendingHtml = renderToStaticMarkup(createElement(PendingPublicVoteCard, { prompt: state.publicVote }));
    expect(pendingHtml).toContain('Public vote open');
    expect(pendingHtml).toContain('1 / 2 voted');
    expect(pendingHtml).toContain('/portraits/mira.png');
});

it('renders resolved public vote results with portraits and never collapses them into StoryTiles', () => {
    const result: PublicVoteResult = {
        question: 'Accept Elder Maren\'s quest?',
        options: [
            { id: 'opt_1', label: 'Accept' },
            { id: 'opt_2', label: 'Decline' },
        ],
        votes: [
            { voterId: 'c1', name: 'Aria', kind: 'human', optionId: 'opt_1' },
            { voterId: 'c2', name: 'Mira', kind: 'ai', optionId: 'opt_1', reason: 'The village needs help.' },
            { voterId: 'c3', name: 'Bram', kind: 'human', optionId: null },
        ],
        tallies: { opt_1: 2, opt_2: 0 },
        abstainCount: 1,
        winnerOptionIds: ['opt_1'],
        outcome: 'winner',
    };

    const html = renderToStaticMarkup(createElement(ResolvedPublicVoteCard, { result }));
    expect(html).toContain('Decided');
    expect(html).toContain('★ Accept');
    expect(html).toContain('2 votes');
    expect(html).toContain('/portraits/aria.png');
    expect(html).toContain('/portraits/mira.png');
    expect(html).toContain('Abstained:');
    expect(html).toContain('Bram');
    expect(html).toContain('The village needs help.');

    // Saved history round-trip:
    const fromHistory = fromTranscript([{
        kind: 'tool',
        toolCallId: 'tool-1',
        name: 'call_vote',
        args: { question: result.question, options: ['Accept', 'Decline'] },
        result: 'Public vote: Accept Elder Maren\'s quest?',
        isError: false,
        details: { voteResult: result },
        timestamp: 1000,
    }]);
    expect(fromHistory[0]?.kind === 'tool' && fromHistory[0].voteResult).toEqual(result);
    expect(isStoryTile(fromHistory[0]!)).toBe(false);
    expect(groupStoryTiles(fromHistory)[0]?.kind).toBe('tool');

    // Live WebSocket round-trip:
    let live = applyLive([], { type: 'tool_start', id: 'tool-2', name: 'call_vote', args: {} });
    live = applyLive(live, { type: 'tool_end', id: 'tool-2', name: 'call_vote', isError: false, result: 'Done', voteResult: result });
    expect(live[0]?.kind === 'tool' && live[0].voteResult).toEqual(result);
    expect(isStoryTile(live[0]!)).toBe(false);
});
