/**
 * Public vote action — lets the GM put a group decision to an open table vote.
 *
 * Uses the engine's genre-agnostic `PublicVoteHost` (`ctx.onPublicVote`) so
 * the exact same flow works in 5e campaigns and any future game cartridge.
 */
import { Type } from '@sinclair/typebox';
import {
    formatPublicVoteResult,
    MAX_VOTE_OPTIONS,
    MIN_VOTE_OPTIONS,
    normalizeVoteOptions,
    normalizeVoteQuestion,
    tallyPublicVote,
    type PublicVoteVoter,
} from '../public-vote';
import { defineAction, NO_CAMPAIGN, textResult } from './types';

export const callVote = defineAction({
    name: 'call_vote',
    label: 'Call Public Vote',
    description: 'Put a group decision to an open public vote at the table. Every eligible player sees the options and casts a visible ballot; optionally includes living AI-controlled allies too.',
    parameters: Type.Object({
        question: Type.String({
            description: 'Clear, short question the group is voting on (e.g. "Accept Elder Maren\'s goblin cave quest?").',
        }),
        options: Type.Array(
            Type.String({ description: 'One concise option label.' }),
            {
                minItems: MIN_VOTE_OPTIONS,
                maxItems: MAX_VOTE_OPTIONS,
                description: `2 to ${MAX_VOTE_OPTIONS} distinct choices for voters to pick from.`,
            },
        ),
        context: Type.Optional(Type.String({
            description: 'Optional brief 1-sentence framing or stakes shown under the question.',
        })),
        include_ai_allies: Type.Optional(Type.Boolean({
            description: 'Whether living AI-controlled party allies also weigh in and cast a vote (default: false). Set true when AI companions naturally have a say in the group decision.',
        })),
        allow_abstain: Type.Optional(Type.Boolean({
            description: 'Whether voters can choose to abstain instead of picking an option (default: true).',
        })),
    }),
    async execute(ctx, params) {
        if (!ctx.campaignId) return NO_CAMPAIGN;
        if (!ctx.onPublicVote) {
            return textResult('Interactive public voting is unavailable in this host. Ask the players directly in chat and wait for their responses.');
        }

        const { question, context } = normalizeVoteQuestion(params.question, params.context);
        if (!question) {
            return textResult('A public vote needs a non-empty question. Provide a short question and 2-6 options.');
        }

        const options = normalizeVoteOptions(params.options);
        if (options.length < MIN_VOTE_OPTIONS) {
            return textResult(`A public vote needs at least ${MIN_VOTE_OPTIONS} distinct non-empty options.`);
        }
        if (options.length > MAX_VOTE_OPTIONS) {
            return textResult(`A public vote can have at most ${MAX_VOTE_OPTIONS} options.`);
        }

        const includeAiAllies = params.include_ai_allies === true;
        const allowAbstain = params.allow_abstain !== false;
        const party = ctx.db.getCampaignCharacters(ctx.campaignId)
            .filter(c => c.is_active && c.died_at == null);

        const voters: PublicVoteVoter[] = party
            .filter(c => !c.auto_combat || includeAiAllies)
            .map(c => ({
                voterId: c.id,
                name: c.name,
                kind: c.auto_combat ? 'ai' : 'human',
            }));

        if (voters.length === 0) {
            return textResult("Can't start a vote: there are no living party members eligible to vote.");
        }

        const request = {
            question,
            ...(context ? { context } : {}),
            options,
            voters,
            allowAbstain,
        };
        const ballots = await ctx.onPublicVote(request);
        const voteResult = tallyPublicVote(request, ballots);
        return textResult(formatPublicVoteResult(voteResult), { voteResult });
    },
});
