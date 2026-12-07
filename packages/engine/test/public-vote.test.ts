import { expect, it, vi } from 'vitest';
import {
    buildAllyVotePrompt, callVote, dmActions, formatPublicVoteResult, isPublicVoteResult,
    normalizeVoteOptions, parseAllyVoteChoice, tallyPublicVote,
    type PublicVoteBallot, type PublicVoteRequest,
} from '../src';
import { addCharacter, FIGHTER, run, setup, WIZARD } from './helpers';

const CLERIC = {
    name: 'Mira', class: 'cleric', race: 'human',
    stats: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
};

it('exposes call_vote in dmActions', () => {
    expect(dmActions.some(a => a.name === 'call_vote')).toBe(true);
});

it('normalizes and deduplicates vote options cleanly', () => {
    const opts = normalizeVoteOptions(['  Yes, do it  ', 'yes, do it', '', 'No way']);
    expect(opts).toEqual([
        { id: 'opt_1', label: 'Yes, do it' },
        { id: 'opt_2', label: 'No way' },
    ]);
});

it('tallies winners, ties, abstentions, and invalid option IDs deterministically', () => {
    const request: PublicVoteRequest = {
        question: 'Should Poop Man poop in the well again?',
        options: [
            { id: 'opt_1', label: 'Yes' },
            { id: 'opt_2', label: 'No' },
        ],
        voters: [
            { voterId: 'p1', name: 'Poop Man', kind: 'human' },
            { voterId: 'p2', name: 'Aria', kind: 'human' },
            { voterId: 'p3', name: 'Mira', kind: 'ai' },
        ],
    };

    const decided = tallyPublicVote(request, [
        { voterId: 'p1', name: 'Poop Man', kind: 'human', optionId: 'opt_1' },
        { voterId: 'p2', name: 'Aria', kind: 'human', optionId: 'opt_2' },
        { voterId: 'p3', name: 'Mira', kind: 'ai', optionId: 'opt_2', reason: 'We drink from that well.' },
    ]);
    expect(decided.outcome).toBe('winner');
    expect(decided.winnerOptionIds).toEqual(['opt_2']);
    expect(decided.tallies).toEqual({ opt_1: 1, opt_2: 2 });
    expect(decided.abstainCount).toBe(0);
    expect(isPublicVoteResult(decided)).toBe(true);
    const text = formatPublicVoteResult(decided);
    expect(text).toContain('No wins (2 votes)');
    expect(text).toContain('Mira: "We drink from that well."');

    const tied = tallyPublicVote(request, [
        { voterId: 'p1', name: 'Poop Man', kind: 'human', optionId: 'opt_1' },
        { voterId: 'p2', name: 'Aria', kind: 'human', optionId: 'opt_2' },
        { voterId: 'p3', name: 'Mira', kind: 'ai', optionId: 'bogus_id' },
    ]);
    expect(tied.outcome).toBe('tie');
    expect(tied.winnerOptionIds).toEqual(['opt_1', 'opt_2']);
    expect(tied.abstainCount).toBe(1);
    expect(formatPublicVoteResult(tied)).toContain('Tie between Yes / No');

    const nobody = tallyPublicVote(request, []);
    expect(nobody.outcome).toBe('no_votes');
    expect(nobody.abstainCount).toBe(3);
});

it('refuses gracefully on non-interactive hosts without onPublicVote', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, FIGHTER);
    const res = await run(callVote, ctx, {
        question: 'Take the quest?',
        options: ['Yes', 'No'],
    });
    expect(res.text).toContain('unavailable in this host');
    db.close();
});

it('includes living humans by default and includes AI allies only when include_ai_allies is true', async () => {
    const { db, ctx, campaignId } = setup();
    const aria = addCharacter(db, campaignId, FIGHTER);
    const bram = addCharacter(db, campaignId, WIZARD);
    const mira = addCharacter(db, campaignId, CLERIC);
    db.setAutoCombat(campaignId, mira.id, true);
    db.markCharacterDead(bram.id);

    const seenRequests: PublicVoteRequest[] = [];
    const onPublicVote = vi.fn(async (req: PublicVoteRequest): Promise<PublicVoteBallot[]> => {
        seenRequests.push(req);
        return req.voters.map(v => ({
            voterId: v.voterId,
            name: v.name,
            kind: v.kind,
            optionId: v.kind === 'ai' ? 'opt_2' : 'opt_1',
            ...(v.kind === 'ai' ? { reason: 'Hard pass.' } : {}),
        }));
    });

    const humansOnly = await run(callVote, { ...ctx, onPublicVote }, {
        question: 'Poop in the well?',
        options: ['Yes', 'No'],
    });
    expect(seenRequests[0].voters).toEqual([{ voterId: aria.id, name: aria.name, kind: 'human' }]);
    expect(humansOnly.result.details.voteResult).toMatchObject({ outcome: 'winner', winnerOptionIds: ['opt_1'] });

    const withAllies = await run(callVote, { ...ctx, onPublicVote }, {
        question: 'Poop in the well?',
        context: 'Elder Maren is watching.',
        options: ['Yes', 'No'],
        include_ai_allies: true,
    });
    expect(seenRequests[1].voters).toEqual([
        { voterId: aria.id, name: aria.name, kind: 'human' },
        { voterId: mira.id, name: mira.name, kind: 'ai' },
    ]);
    expect(withAllies.result.details.voteResult).toMatchObject({ outcome: 'tie', winnerOptionIds: ['opt_1', 'opt_2'] });
    expect(withAllies.text).toContain('Hard pass.');
    db.close();
});

it('builds ally vote prompts and parses option IDs, labels, and abstentions', () => {
    const { db, campaignId } = setup();
    const mira = addCharacter(db, campaignId, CLERIC);
    const [member] = db.getCampaignCharacters(campaignId);
    const options = normalizeVoteOptions(['Accept quest', 'Decline quest']);
    const prompt = buildAllyVotePrompt({
        character: member,
        recentTranscript: ['[Aria]: Should we help Elder Maren?'],
        question: 'Accept Elder Maren\'s quest?',
        options,
        allowAbstain: true,
    });
    expect(prompt).toContain(mira.name);
    expect(prompt).toContain('opt_1: Accept quest');
    expect(prompt).toContain('opt_2: Decline quest');

    expect(parseAllyVoteChoice('cast_vote', { option_id: 'opt_1', reason: 'They need our help.' }, options, true))
        .toEqual({ optionId: 'opt_1', reason: 'They need our help.' });
    expect(parseAllyVoteChoice('cast_vote', { option_id: 'Decline quest' }, options, true))
        .toEqual({ optionId: 'opt_2' });
    expect(parseAllyVoteChoice('abstain_vote', { reason: 'Up to you all.' }, options, true))
        .toEqual({ optionId: null, reason: 'Up to you all.' });
    expect(parseAllyVoteChoice('abstain_vote', {}, options, false)).toBeNull();
    expect(parseAllyVoteChoice('cast_vote', { option_id: 'nonexistent' }, options, true)).toBeNull();
    db.close();
});
