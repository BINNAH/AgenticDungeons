import { randomUUID } from 'node:crypto';
import type { PublicVoteBallot, PublicVoteRequest, PublicVoteVoter } from '@agentic-dungeons/engine';
import type { PublicVotePrompt } from './protocol';

/** Gives a disconnected player time to reclaim their seat; online players never time out. */
export const PUBLIC_VOTE_RECONNECT_MS = 30_000;

export type AiVoteDecider = (
    voter: PublicVoteVoter,
    request: PublicVoteRequest,
) => Promise<{ optionId: string | null; reason?: string } | null>;

/**
 * Genre-agnostic gate that suspends a `call_vote`-style action until every
 * eligible online voter (plus any participating AI voters) casts a ballot.
 */
export class PublicVoteGate {
    readonly id = randomUUID();
    readonly done: Promise<PublicVoteBallot[]>;
    private readonly entries: PublicVotePrompt['entries'];
    private readonly validOptions: Set<string>;
    private readonly allowAbstain: boolean;
    private readonly away = new Map<string, ReturnType<typeof setTimeout>>();
    private resolve!: (ballots: PublicVoteBallot[]) => void;
    private reject!: (error: Error) => void;
    private ended = false;
    private started = false;

    constructor(
        readonly toolCallId: string,
        private readonly request: PublicVoteRequest,
        private readonly ownerOf: (voterId: string) => string | null,
        private readonly changed: (prompt: PublicVotePrompt) => void,
        private readonly aiDecider?: AiVoteDecider,
    ) {
        this.validOptions = new Set(request.options.map(o => o.id));
        this.allowAbstain = request.allowAbstain !== false;
        this.done = new Promise<PublicVoteBallot[]>((resolve, reject) => {
            this.resolve = resolve;
            this.reject = reject;
        });

        this.entries = request.voters.map(voter => {
            if (voter.kind === 'ai') {
                return {
                    voterId: voter.voterId,
                    name: voter.name,
                    kind: 'ai',
                    playerId: null,
                    voted: !aiDecider,
                    optionId: null,
                    ...(aiDecider ? { thinking: true } : {}),
                };
            }
            const playerId = ownerOf(voter.voterId);
            if (!playerId) {
                return {
                    voterId: voter.voterId,
                    name: voter.name,
                    kind: 'human',
                    playerId: null,
                    voted: true,
                    optionId: null,
                    away: true,
                    reason: 'Away',
                };
            }
            return {
                voterId: voter.voterId,
                name: voter.name,
                kind: 'human',
                playerId,
                voted: false,
                optionId: null,
            };
        });
    }

    /** Kick off any AI voters and resolve immediately if no ballots remain pending. */
    start(): void {
        if (this.started || this.ended) return;
        this.started = true;
        if (this.aiDecider) {
            for (const voter of this.request.voters) {
                if (voter.kind !== 'ai') continue;
                void this.resolveAiVoter(voter);
            }
        }
        this.maybeFinish();
    }

    snapshot(): PublicVotePrompt {
        return {
            id: this.id,
            toolCallId: this.toolCallId,
            question: this.request.question,
            ...(this.request.context ? { context: this.request.context } : {}),
            options: this.request.options.map(o => ({ ...o })),
            allowAbstain: this.allowAbstain,
            entries: this.entries.map(e => ({ ...e })),
        };
    }

    /** Record (or update, while voting is still open) a human voter's ballot. */
    vote(playerId: string, voterId: string, optionId: string | null): void {
        const entry = this.entries.find(e => e.voterId === voterId);
        if (!entry || entry.kind !== 'human' || this.ownerOf(voterId) !== playerId) {
            throw new Error('Vote for your own character. Choose your character at this table first.');
        }
        if (this.ended) return;
        if (optionId === null) {
            if (!this.allowAbstain) {
                throw new Error('Abstaining is not allowed on this vote. Choose one of the options.');
            }
        } else if (!this.validOptions.has(optionId)) {
            throw new Error('Choose one of the listed vote options.');
        }

        const timer = this.away.get(voterId);
        if (timer) {
            clearTimeout(timer);
            this.away.delete(voterId);
        }

        entry.playerId = playerId;
        entry.voted = true;
        entry.optionId = optionId;
        entry.away = false;
        entry.reason = undefined;
        this.publish();
    }

    /** Reconnects and claim changes retain ballots; absent voters eventually auto-abstain. */
    refresh(): void {
        if (this.ended) return;
        for (const entry of this.entries) {
            if (entry.kind !== 'human' || entry.voted) continue;
            entry.playerId = this.ownerOf(entry.voterId);
            if (entry.playerId) {
                clearTimeout(this.away.get(entry.voterId));
                this.away.delete(entry.voterId);
            } else if (!this.away.has(entry.voterId)) {
                const timer = setTimeout(() => {
                    this.away.delete(entry.voterId);
                    if (!this.ended && !entry.voted && !this.ownerOf(entry.voterId)) {
                        entry.voted = true;
                        entry.optionId = null;
                        entry.away = true;
                        entry.reason = 'Away';
                        this.publish();
                    }
                }, PUBLIC_VOTE_RECONNECT_MS);
                timer.unref();
                this.away.set(entry.voterId, timer);
            }
        }
        this.publish();
    }

    cancel(): void {
        if (this.ended) return;
        this.ended = true;
        this.clearTimers();
        this.reject(new Error('Vote canceled. Call a vote again when the group is ready.'));
    }

    private async resolveAiVoter(voter: PublicVoteVoter): Promise<void> {
        let choice: { optionId: string | null; reason?: string } | null = null;
        try {
            choice = await this.aiDecider!(voter, this.request);
        } catch (err) {
            console.warn(`[vote] AI vote failed for ${voter.name}: ${(err as Error).message}`);
        }
        if (this.ended) return;
        const entry = this.entries.find(e => e.voterId === voter.voterId);
        if (!entry) return;

        const optionId = choice?.optionId && this.validOptions.has(choice.optionId)
            ? choice.optionId
            : null;
        entry.thinking = false;
        entry.voted = true;
        entry.optionId = optionId;
        entry.reason = choice?.reason?.trim() ? choice.reason.trim() : undefined;
        this.publish();
    }

    private publish(): void {
        if (this.ended) return;
        this.changed(this.snapshot());
        this.maybeFinish();
    }

    private maybeFinish(): void {
        if (this.ended || !this.entries.every(e => e.voted)) return;
        this.ended = true;
        this.clearTimers();
        this.resolve(this.entries.map(e => ({
            voterId: e.voterId,
            name: e.name,
            kind: e.kind,
            optionId: e.optionId,
            ...(e.reason ? { reason: e.reason } : {}),
        })));
    }

    private clearTimers(): void {
        for (const timer of this.away.values()) clearTimeout(timer);
        this.away.clear();
    }
}
