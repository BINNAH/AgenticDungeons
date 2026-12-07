/**
 * Genre-agnostic public vote UI:
 * - `PublicVoteDock`: live interactive ballot pinned above the composer so
 *   players can discuss in table chat while voting without losing the card.
 * - `PendingPublicVoteCard`: compact inline transcript marker while voting.
 * - `ResolvedPublicVoteCard`: persisted tally card shown in the transcript
 *   (both live after resolution and on page reload).
 */
import { useEffect, useMemo, useState } from 'react';
import { cx, Spinner } from '../components/ui';
import { socket } from '../lib/socket';
import type { PublicVotePrompt, PublicVoteResult } from '../lib/types';
import { usePlay } from '../store/play';

function VoterChip({ name, kind, mine, away }: { name: string; kind: 'human' | 'ai'; mine?: boolean; away?: boolean }) {
    return (
        <span
            className={cx(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border',
                away
                    ? 'border-line/70 bg-surface2/50 text-dim'
                    : kind === 'ai'
                        ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                        : mine
                            ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                            : 'border-line bg-surface2/80 text-ink/85',
            )}
        >
            <span className="truncate max-w-32">{name}</span>
            {kind === 'ai' && <span className="text-[9px] uppercase tracking-wider text-emerald-300/80">AI</span>}
        </span>
    );
}

/** Live interactive public vote pinned above the composer. */
export function PublicVoteDock() {
    const prompt = usePlay(s => s.publicVote);
    const castVote = usePlay(s => s.castVote);
    const narrationPending = usePlay(s => !!s.publicVote && !!s.dmReveal?.pendingTools?.includes(s.publicVote.toolCallId));
    const myVoters = useMemo(
        () => (prompt ? prompt.entries.filter(e => e.kind === 'human' && !!e.playerId && e.playerId === socket.playerId) : []),
        [prompt],
    );
    const [selectedVoterId, setSelectedVoterId] = useState<string | null>(null);

    useEffect(() => {
        if (!myVoters.length) {
            setSelectedVoterId(null);
            return;
        }
        // Keep the user's chosen voter if still valid, otherwise focus the first unvoted one.
        if (selectedVoterId && myVoters.some(v => v.voterId === selectedVoterId)) return;
        const nextPending = myVoters.find(v => !v.voted) ?? myVoters[0];
        setSelectedVoterId(nextPending.voterId);
    }, [myVoters, selectedVoterId]);

    if (!prompt || narrationPending) return null;

    const activeVoter = myVoters.find(v => v.voterId === selectedVoterId) ?? myVoters[0] ?? null;
    const activeTotal = prompt.entries.filter(e => !e.away).length;
    const votedCount = prompt.entries.filter(e => e.voted && !e.away).length;
    const castBallotCount = prompt.entries.filter(e => e.voted && e.optionId !== null).length;
    const pendingEntries = prompt.entries.filter(e => !e.voted);
    const awayEntries = prompt.entries.filter(e => e.away);
    const abstainedEntries = prompt.entries.filter(e => e.voted && !e.away && e.optionId === null);
    const voterNotes = prompt.entries.filter(e => e.voted && e.reason && !e.away);

    return (
        <section
            aria-label="Public vote"
            className="shrink-0 max-h-[55vh] overflow-y-auto border-t border-gold/35 bg-surface/95 backdrop-blur px-3 py-3 shadow-lg shadow-black/30"
        >
            <div className="max-w-3xl mx-auto space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-gold font-semibold">
                            <span>Public Vote</span>
                            <span className="rounded-full bg-gold/15 border border-gold/30 px-2 py-0.5 text-[10px] tracking-normal normal-case text-gold">
                                {votedCount} / {activeTotal} voted
                            </span>
                        </div>
                        <p className="mt-0.5 text-[15px] font-display font-semibold text-ink leading-snug">
                            {prompt.question}
                        </p>
                        {prompt.context && (
                            <p className="mt-0.5 text-xs text-dim leading-relaxed">{prompt.context}</p>
                        )}
                    </div>

                    {myVoters.length > 1 && (
                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Choose character to vote as">
                            <span className="text-[11px] text-dim mr-1">Voting as:</span>
                            {myVoters.map(v => (
                                <button
                                    key={v.voterId}
                                    type="button"
                                    onClick={() => setSelectedVoterId(v.voterId)}
                                    className={cx(
                                        'rounded-lg px-2 py-1 text-xs font-medium border transition-colors',
                                        activeVoter?.voterId === v.voterId
                                            ? 'border-gold/60 bg-gold/15 text-gold'
                                            : 'border-line bg-surface2 text-dim hover:text-ink',
                                    )}
                                >
                                    {v.name}{v.voted ? ' ✓' : ''}
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                    {prompt.options.map(option => {
                        const supporters = prompt.entries.filter(e => e.voted && e.optionId === option.id);
                        const pct = castBallotCount > 0 ? Math.round((supporters.length / castBallotCount) * 100) : 0;
                        const pickedByMe = !!activeVoter && activeVoter.voted && activeVoter.optionId === option.id;
                        const canClick = !!activeVoter;

                        return (
                            <button
                                key={option.id}
                                type="button"
                                disabled={!canClick}
                                aria-pressed={pickedByMe}
                                onClick={() => {
                                    if (!activeVoter) return;
                                    castVote(prompt.id, activeVoter.voterId, option.id);
                                }}
                                className={cx(
                                    'relative overflow-hidden rounded-xl border px-3 py-2.5 text-left transition-colors',
                                    pickedByMe
                                        ? 'border-gold/70 bg-gold/15 ring-1 ring-gold/40'
                                        : canClick
                                            ? 'border-line bg-surface2/75 hover:border-gold/50 hover:bg-surface2 cursor-pointer'
                                            : 'border-line/70 bg-surface2/45 cursor-default',
                                )}
                            >
                                <div
                                    aria-hidden="true"
                                    className={cx(
                                        'absolute inset-y-0 left-0 transition-all duration-300',
                                        pickedByMe ? 'bg-gold/15' : 'bg-ink/[0.05]',
                                    )}
                                    style={{ width: `${pct}%` }}
                                />
                                <div className="relative flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <span className={cx('block text-[13.5px] font-medium leading-snug', pickedByMe ? 'text-gold' : 'text-ink')}>
                                            {option.label}
                                        </span>
                                        {option.description && (
                                            <span className="mt-0.5 block text-[11.5px] text-dim leading-snug">
                                                {option.description}
                                            </span>
                                        )}
                                    </div>
                                    <span className={cx(
                                        'shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
                                        pickedByMe ? 'bg-gold/25 text-gold' : 'bg-bg/70 text-ink/80',
                                    )}>
                                        {supporters.length}
                                    </span>
                                </div>
                                {supporters.length > 0 && (
                                    <div className="relative mt-2 flex flex-wrap gap-1">
                                        {supporters.map(s => (
                                            <VoterChip
                                                key={s.voterId}
                                                name={s.name}
                                                kind={s.kind}
                                                mine={!!s.playerId && s.playerId === socket.playerId}
                                            />
                                        ))}
                                    </div>
                                )}
                            </button>
                        );
                    })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-dim">
                        {pendingEntries.length > 0 && (
                            <span className="inline-flex items-center gap-1.5">
                                <Spinner size={12} className="text-gold" />
                                <span>
                                    Waiting on {pendingEntries.map(e => `${e.name}${e.thinking ? ' (AI)' : ''}`).join(', ')}
                                </span>
                            </span>
                        )}
                        {abstainedEntries.length > 0 && (
                            <span>Abstained: {abstainedEntries.map(e => e.name).join(', ')}</span>
                        )}
                        {awayEntries.length > 0 && (
                            <span>Away: {awayEntries.map(e => e.name).join(', ')}</span>
                        )}
                        {!activeVoter && (
                            <span>Sit as a character to cast a vote.</span>
                        )}
                    </div>

                    {prompt.allowAbstain && activeVoter && (
                        <button
                            type="button"
                            aria-pressed={activeVoter.voted && activeVoter.optionId === null}
                            onClick={() => castVote(prompt.id, activeVoter.voterId, null)}
                            className={cx(
                                'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                                activeVoter.voted && activeVoter.optionId === null
                                    ? 'border-gold/60 bg-gold/15 text-gold'
                                    : 'border-line bg-surface2/70 text-dim hover:text-ink hover:border-ink/30',
                            )}
                        >
                            Abstain
                        </button>
                    )}
                </div>

                {voterNotes.length > 0 && (
                    <div className="border-t border-line/60 pt-2 space-y-1">
                        {voterNotes.map(entry => (
                            <p key={entry.voterId} className="text-xs text-ink/85 leading-snug">
                                <strong className={cx('font-medium', entry.kind === 'ai' ? 'text-emerald-300' : 'text-ink')}>
                                    {entry.name}
                                </strong>
                                {': '}
                                <span className="italic text-dim">&ldquo;{entry.reason}&rdquo;</span>
                            </p>
                        ))}
                    </div>
                )}
            </div>
        </section>
    );
}

/** Compact inline transcript indicator while the vote is still open in the dock. */
export function PendingPublicVoteCard({ prompt }: { prompt: PublicVotePrompt }) {
    const activeTotal = prompt.entries.filter(e => !e.away).length;
    const votedCount = prompt.entries.filter(e => e.voted && !e.away).length;
    return (
        <div className="rounded-xl border border-gold/30 bg-gold/[0.07] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-gold">
                    <Spinner size={12} className="text-gold" />
                    <span>Public vote open</span>
                </span>
                <span className="text-dim tabular-nums">{votedCount} / {activeTotal} voted</span>
            </div>
            <p className="mt-1 text-[13.5px] font-medium text-ink">{prompt.question}</p>
        </div>
    );
}

/** Completed public vote card rendered in the transcript (live and after reload). */
export function ResolvedPublicVoteCard({ result }: { result: PublicVoteResult }) {
    const winners = new Set(result.winnerOptionIds);
    const totalCast = Object.values(result.tallies).reduce((sum, n) => sum + n, 0);
    const abstainers = result.votes.filter(v => v.optionId === null);
    const notes = result.votes.filter(v => v.reason && v.reason !== 'Away');

    const outcomeBadge = result.outcome === 'winner'
        ? { label: 'Decided', tone: 'border-gold/45 bg-gold/15 text-gold' }
        : result.outcome === 'tie'
            ? { label: 'Tie', tone: 'border-amber-400/45 bg-amber-500/15 text-amber-200' }
            : { label: 'No votes', tone: 'border-line bg-surface2 text-dim' };

    return (
        <div className="rounded-2xl border border-line/90 bg-surface/85 px-4 py-3 shadow-sm shadow-black/25 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="text-[10.5px] uppercase tracking-wider text-dim font-semibold">Public Vote</div>
                    <p className="mt-0.5 text-[14.5px] font-display font-semibold text-ink leading-snug">
                        {result.question}
                    </p>
                    {result.context && (
                        <p className="mt-0.5 text-xs text-dim leading-snug">{result.context}</p>
                    )}
                </div>
                <span className={cx('shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold', outcomeBadge.tone)}>
                    {outcomeBadge.label}
                </span>
            </div>

            <div className="space-y-1.5">
                {result.options.map(option => {
                    const count = result.tallies[option.id] ?? 0;
                    const pct = totalCast > 0 ? Math.round((count / totalCast) * 100) : 0;
                    const isWinner = winners.has(option.id);
                    const voters = result.votes.filter(v => v.optionId === option.id);

                    return (
                        <div
                            key={option.id}
                            className={cx(
                                'relative overflow-hidden rounded-xl border px-3 py-2',
                                isWinner
                                    ? 'border-gold/55 bg-gold/10'
                                    : 'border-line/70 bg-surface2/45',
                            )}
                        >
                            <div
                                aria-hidden="true"
                                className={cx(
                                    'absolute inset-y-0 left-0',
                                    isWinner ? 'bg-gold/15' : 'bg-ink/[0.04]',
                                )}
                                style={{ width: `${pct}%` }}
                            />
                            <div className="relative flex items-center justify-between gap-2">
                                <span className={cx('text-[13px] font-medium', isWinner ? 'text-gold' : 'text-ink/90')}>
                                    {isWinner && result.outcome === 'winner' ? '★ ' : ''}{option.label}
                                </span>
                                <span className={cx('shrink-0 text-xs font-semibold tabular-nums', isWinner ? 'text-gold' : 'text-dim')}>
                                    {count} {count === 1 ? 'vote' : 'votes'}
                                </span>
                            </div>
                            {voters.length > 0 && (
                                <div className="relative mt-1.5 flex flex-wrap gap-1">
                                    {voters.map(v => (
                                        <VoterChip key={v.voterId} name={v.name} kind={v.kind} />
                                    ))}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            {abstainers.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-dim">
                    <span>Abstained:</span>
                    {abstainers.map(v => (
                        <VoterChip key={v.voterId} name={v.name} kind={v.kind} away={v.reason === 'Away'} />
                    ))}
                </div>
            )}

            {notes.length > 0 && (
                <div className="border-t border-line/60 pt-2 space-y-1">
                    {notes.map(v => (
                        <p key={v.voterId} className="text-xs text-ink/85 leading-snug">
                            <strong className={cx('font-medium', v.kind === 'ai' ? 'text-emerald-300' : 'text-ink')}>
                                {v.name}
                            </strong>
                            {': '}
                            <span className="italic text-dim">&ldquo;{v.reason}&rdquo;</span>
                        </p>
                    ))}
                </div>
            )}
        </div>
    );
}
