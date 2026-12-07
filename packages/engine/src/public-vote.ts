/**
 * Genre-agnostic public voting primitive.
 *
 * Designed to work across any multiplayer game cartridge (5e party decisions,
 * town councils, ship articles, election debates, etc.). A host suspends an
 * action until every eligible voter casts a ballot (or disconnects past its
 * reconnect grace window), then hands the ballots back for deterministic
 * tallying and narration.
 */

export interface PublicVoteOption {
    /** Stable option identifier (e.g. "opt_1"). */
    id: string;
    /** Player-facing option text. */
    label: string;
    /** Optional short explanation shown below the label. */
    description?: string;
}

export interface PublicVoteVoter {
    /** Stable entity id (characterId, seat/role id, etc.). */
    voterId: string;
    name: string;
    /** Human-controlled seat vs AI-controlled participant (AI ally, councilor, etc.). */
    kind: 'human' | 'ai';
}

export interface PublicVoteBallot {
    voterId: string;
    name: string;
    kind: 'human' | 'ai';
    /** Chosen option id, or null when abstaining / away. */
    optionId: string | null;
    /** Optional brief reason for the vote (shown publicly on the vote card). */
    reason?: string;
}

export interface PublicVoteRequest {
    /** The question or decision being voted on. */
    question: string;
    /** Optional short framing or stakes shown under the question. */
    context?: string;
    options: PublicVoteOption[];
    voters: PublicVoteVoter[];
    /** Whether voters may abstain instead of choosing an option (default true). */
    allowAbstain?: boolean;
}

export interface PublicVoteResult {
    question: string;
    context?: string;
    options: PublicVoteOption[];
    votes: PublicVoteBallot[];
    /** Vote counts keyed by optionId. */
    tallies: Record<string, number>;
    abstainCount: number;
    /** Option IDs tied for the highest vote count (empty when nobody chose an option). */
    winnerOptionIds: string[];
    outcome: 'winner' | 'tie' | 'no_votes';
}

export interface PublicVoteHost {
    /**
     * Present a public vote to the table and wait for ballots.
     * Absent on non-interactive hosts (tests without a vote host, MCP stdio).
     */
    onPublicVote?: (request: PublicVoteRequest) => Promise<PublicVoteBallot[]>;
}

export const MIN_VOTE_OPTIONS = 2;
export const MAX_VOTE_OPTIONS = 6;
const MAX_QUESTION_CHARS = 240;
const MAX_CONTEXT_CHARS = 320;
const MAX_OPTION_LABEL_CHARS = 120;
const MAX_OPTION_DESC_CHARS = 180;
const MAX_REASON_CHARS = 180;

function cleanText(raw: unknown, maxLen: number): string {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.replace(/\s+/g, ' ').trim();
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1).trimEnd()}…` : trimmed;
}

export interface NormalizedOptionInput {
    label: string;
    description?: string;
}

/** Validate and normalize raw option inputs into stable `opt_1..opt_N` options. */
export function normalizeVoteOptions(rawOptions: readonly (string | NormalizedOptionInput)[]): PublicVoteOption[] {
    const out: PublicVoteOption[] = [];
    const seen = new Set<string>();
    for (const raw of rawOptions) {
        const label = cleanText(typeof raw === 'string' ? raw : raw?.label, MAX_OPTION_LABEL_CHARS);
        if (!label) continue;
        const key = label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const description = typeof raw === 'string' ? '' : cleanText(raw?.description, MAX_OPTION_DESC_CHARS);
        out.push({
            id: `opt_${out.length + 1}`,
            label,
            ...(description ? { description } : {}),
        });
    }
    return out;
}

/** Normalize a vote question and optional context string. */
export function normalizeVoteQuestion(question: string, context?: string): { question: string; context?: string } {
    const q = cleanText(question, MAX_QUESTION_CHARS);
    const ctx = cleanText(context, MAX_CONTEXT_CHARS);
    return { question: q, ...(ctx ? { context: ctx } : {}) };
}

/** Deterministically tally submitted ballots against a vote request. */
export function tallyPublicVote(request: PublicVoteRequest, ballots: readonly PublicVoteBallot[]): PublicVoteResult {
    const validOptions = new Set(request.options.map(o => o.id));
    const ballotByVoter = new Map<string, PublicVoteBallot>();
    for (const ballot of ballots) {
        if (!ballot?.voterId) continue;
        ballotByVoter.set(ballot.voterId, ballot);
    }

    const votes: PublicVoteBallot[] = request.voters.map(voter => {
        const raw = ballotByVoter.get(voter.voterId);
        const optionId = raw && typeof raw.optionId === 'string' && validOptions.has(raw.optionId)
            ? raw.optionId
            : null;
        const reason = cleanText(raw?.reason, MAX_REASON_CHARS);
        return {
            voterId: voter.voterId,
            name: voter.name,
            kind: voter.kind,
            optionId,
            ...(reason ? { reason } : {}),
        };
    });

    const tallies: Record<string, number> = {};
    for (const opt of request.options) tallies[opt.id] = 0;

    let abstainCount = 0;
    for (const v of votes) {
        if (v.optionId && validOptions.has(v.optionId)) {
            tallies[v.optionId] = (tallies[v.optionId] ?? 0) + 1;
        } else {
            abstainCount++;
        }
    }

    let maxVotes = 0;
    for (const opt of request.options) {
        const count = tallies[opt.id] ?? 0;
        if (count > maxVotes) maxVotes = count;
    }

    const winnerOptionIds = maxVotes > 0
        ? request.options.filter(o => (tallies[o.id] ?? 0) === maxVotes).map(o => o.id)
        : [];
    const outcome: PublicVoteResult['outcome'] = winnerOptionIds.length === 0
        ? 'no_votes'
        : winnerOptionIds.length === 1
            ? 'winner'
            : 'tie';

    return {
        question: request.question,
        ...(request.context ? { context: request.context } : {}),
        options: request.options.map(o => ({ ...o })),
        votes,
        tallies,
        abstainCount,
        winnerOptionIds,
        outcome,
    };
}

/** Readable summary returned to the GM model and saved in plain-text tool output. */
export function formatPublicVoteResult(result: PublicVoteResult): string {
    const labelById = new Map(result.options.map(o => [o.id, o.label]));
    const lines: string[] = [`Public vote: ${result.question}`];

    if (result.outcome === 'winner') {
        const winnerId = result.winnerOptionIds[0];
        const count = result.tallies[winnerId] ?? 0;
        lines.push(`Outcome: ${labelById.get(winnerId) ?? winnerId} wins (${count} ${count === 1 ? 'vote' : 'votes'}).`);
    } else if (result.outcome === 'tie') {
        const tied = result.winnerOptionIds.map(id => labelById.get(id) ?? id).join(' / ');
        const count = result.tallies[result.winnerOptionIds[0]] ?? 0;
        lines.push(`Outcome: Tie between ${tied} (${count} ${count === 1 ? 'vote' : 'votes'} each).`);
    } else {
        lines.push('Outcome: No votes cast (everyone abstained or was away).');
    }

    lines.push('Breakdown:');
    for (const opt of result.options) {
        const voters = result.votes.filter(v => v.optionId === opt.id).map(v => v.name);
        const count = result.tallies[opt.id] ?? 0;
        const who = voters.length ? ` — ${voters.join(', ')}` : '';
        lines.push(`- ${opt.label}: ${count}${who}`);
    }
    if (result.abstainCount > 0) {
        const abstainers = result.votes.filter(v => v.optionId === null).map(v => v.name);
        lines.push(`- Abstained: ${result.abstainCount} — ${abstainers.join(', ')}`);
    }

    const notes = result.votes.filter(v => v.reason);
    if (notes.length > 0) {
        lines.push('Voter notes:');
        for (const v of notes) {
            lines.push(`- ${v.name}: "${v.reason}"`);
        }
    }

    return lines.join('\n');
}

/** Runtime type guard for persisted or streamed `details.voteResult` payloads. */
export function isPublicVoteResult(value: unknown): value is PublicVoteResult {
    if (!value || typeof value !== 'object') return false;
    const v = value as Partial<PublicVoteResult>;
    return typeof v.question === 'string'
        && Array.isArray(v.options)
        && Array.isArray(v.votes)
        && typeof v.tallies === 'object' && v.tallies !== null
        && typeof v.abstainCount === 'number'
        && Array.isArray(v.winnerOptionIds)
        && (v.outcome === 'winner' || v.outcome === 'tie' || v.outcome === 'no_votes');
}
