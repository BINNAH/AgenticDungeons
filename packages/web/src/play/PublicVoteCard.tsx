/**
 * Genre-agnostic public vote UI (Faction Columns):
 * - `PublicVoteDock`: side-by-side option camps pinned above the composer where
 *   each voter's portrait card stands inside the option they back, with an
 *   uncommitted portrait bench below.
 * - `PendingPublicVoteCard`: compact inline transcript marker while voting.
 * - `ResolvedPublicVoteCard`: persisted camp-column card in the transcript
 *   showing the question, outcome, and portraits grouped by choice.
 */
import { useEffect, useMemo, useState } from 'react';
import { cx, Spinner } from '../components/ui';
import { socket } from '../lib/socket';
import type { PublicVotePrompt, PublicVoteResult } from '../lib/types';
import { usePlay } from '../store/play';
import { findEntityPortrait } from './cast';

/** Harmonious dark-tabletop header tints for up to 6 faction columns. */
const FACTION_TONES = [
    { tint: 'rgba(217, 173, 124, 0.12)', text: '#d9ad7c' }, // warm gold
    { tint: 'rgba(108, 158, 255, 0.12)', text: '#93b8ff' }, // sky accent
    { tint: 'rgba(143, 196, 163, 0.12)', text: '#8fc4a3' }, // sage ally
    { tint: 'rgba(229, 153, 131, 0.12)', text: '#e59983' }, // warm rose
    { tint: 'rgba(182, 156, 255, 0.12)', text: '#c4b0ff' }, // soft violet
    { tint: 'rgba(148, 163, 184, 0.12)', text: '#b5becb' }, // cool slate
] as const;

function factionTone(index: number) {
    return FACTION_TONES[index % FACTION_TONES.length];
}

function columnsGridClass(optionCount: number): string {
    if (optionCount <= 2) return 'grid-cols-1 sm:grid-cols-2';
    if (optionCount === 3) return 'grid-cols-1 sm:grid-cols-3';
    return 'grid-cols-1 sm:grid-cols-2';
}

function useVoterPortrait(): (voterId: string, name: string) => string | null {
    const party = usePlay(s => s.party);
    const portraits = usePlay(s => s.portraits);
    return useMemo(() => {
        const list = party ?? [];
        const map = portraits ?? {};
        const byId = new Map(list.map(c => [c.id, c.portraitUrl ?? null]));
        const byName = new Map(list.map(c => [c.name.toLowerCase(), c.portraitUrl ?? null]));
        return (voterId: string, name: string) =>
            byId.get(voterId)
            ?? byName.get(name.toLowerCase())
            ?? findEntityPortrait(name, map);
    }, [party, portraits]);
}

function VoterPortrait({
    name,
    url,
    kind,
    size = 36,
    rounded = 'rounded-xl',
    ringClass,
    dimmed,
    pulse,
    showAiBadge = false,
    title,
}: {
    name: string;
    url: string | null;
    kind: 'human' | 'ai';
    size?: number;
    rounded?: 'rounded-full' | 'rounded-md' | 'rounded-lg' | 'rounded-xl';
    ringClass?: string;
    dimmed?: boolean;
    pulse?: boolean;
    showAiBadge?: boolean;
    title?: string;
}) {
    const initial = name.trim().charAt(0).toUpperCase() || '?';
    const fallbackTone = kind === 'ai'
        ? 'bg-emerald-500/20 text-emerald-200'
        : 'bg-sky-500/20 text-sky-200';
    return (
        <span
            title={title ?? name}
            className={cx('relative inline-flex shrink-0', rounded, pulse && 'animate-pulse')}
            style={{ width: size, height: size }}
        >
            {url ? (
                <img
                    src={url}
                    alt={name}
                    draggable={false}
                    loading="lazy"
                    className={cx(
                        'w-full h-full object-cover bg-surface2 border',
                        rounded,
                        ringClass ?? (kind === 'ai' ? 'border-emerald-400/50' : 'border-line'),
                        dimmed && 'opacity-45 grayscale-[45%]',
                    )}
                />
            ) : (
                <span
                    aria-hidden="true"
                    className={cx(
                        'w-full h-full border flex items-center justify-center font-bold select-none leading-none',
                        rounded,
                        size <= 22 ? 'text-[9.5px]' : size <= 32 ? 'text-xs' : 'text-sm',
                        fallbackTone,
                        ringClass ?? (kind === 'ai' ? 'border-emerald-400/50' : 'border-sky-400/35'),
                        dimmed && 'opacity-45 grayscale-[45%]',
                    )}
                >
                    {initial}
                </span>
            )}
            {showAiBadge && kind === 'ai' && (
                <span
                    aria-hidden="true"
                    className="absolute -bottom-1 -right-1 px-1 py-px rounded text-[8.5px] font-bold uppercase tracking-wider leading-none bg-[#14261f] text-[#8fc4a3] border border-[#8fc4a3]/45"
                >
                    AI
                </span>
            )}
        </span>
    );
}

/** Live interactive Faction Columns vote pinned above the composer. */
export function PublicVoteDock() {
    const prompt = usePlay(s => s.publicVote);
    const castVote = usePlay(s => s.castVote);
    const narrationPending = usePlay(s => !!s.publicVote && !!s.dmReveal?.pendingTools?.includes(s.publicVote.toolCallId));
    const portraitFor = useVoterPortrait();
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
    const pendingEntries = prompt.entries.filter(e => !e.voted);
    const awayEntries = prompt.entries.filter(e => e.away);
    const abstainedEntries = prompt.entries.filter(e => e.voted && !e.away && e.optionId === null);

    return (
        <section
            aria-label="Public vote"
            className="shrink-0 max-h-[56vh] overflow-y-auto border-t border-gold/35 bg-[#141418]/95 backdrop-blur px-3 sm:px-4 py-3 shadow-lg shadow-black/35"
        >
            <div className="max-w-3xl mx-auto space-y-2.5">
                {/* Header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                        <div className="text-[10.5px] font-bold uppercase tracking-[0.11em] text-gold">
                            Public Vote
                        </div>
                        <p className="mt-0.5 font-display text-[15.5px] sm:text-[16.5px] font-semibold text-ink leading-snug">
                            {prompt.question}
                        </p>
                        {prompt.context && (
                            <p className="mt-0.5 text-xs text-dim leading-snug">{prompt.context}</p>
                        )}
                    </div>

                    <span className="shrink-0 rounded-full border border-line bg-surface2 px-2.5 py-0.5 text-xs font-mono tabular-nums text-gold">
                        {votedCount} / {activeTotal} voted
                    </span>
                </div>

                {/* Multi-character seat selector */}
                {myVoters.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Choose character to vote as">
                        <span className="text-[11px] text-dim">Voting as:</span>
                        {myVoters.map(v => {
                            const active = activeVoter?.voterId === v.voterId;
                            return (
                                <button
                                    key={v.voterId}
                                    type="button"
                                    onClick={() => setSelectedVoterId(v.voterId)}
                                    className={cx(
                                        'inline-flex items-center gap-1.5 rounded-full pl-0.5 pr-2.5 py-0.5 text-xs font-medium border transition-colors',
                                        active
                                            ? 'border-gold/65 bg-gold/15 text-gold'
                                            : 'border-line bg-surface2 text-dim hover:text-ink',
                                    )}
                                >
                                    <VoterPortrait name={v.name} url={portraitFor(v.voterId, v.name)} kind={v.kind} size={20} rounded="rounded-full" ringClass="border-transparent" />
                                    <span>{v.name}{v.voted ? ' ✓' : ''}</span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {/* Side-by-side Faction Columns */}
                <div className={cx('grid gap-2.5', columnsGridClass(prompt.options.length))}>
                    {prompt.options.map((option, idx) => {
                        const supporters = prompt.entries.filter(e => e.voted && e.optionId === option.id);
                        const pickedByMe = !!activeVoter && activeVoter.voted && activeVoter.optionId === option.id;
                        const canClick = !!activeVoter;
                        const tone = factionTone(idx);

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
                                    'flex flex-col rounded-xl border text-left overflow-hidden transition-all touch-manipulation',
                                    pickedByMe
                                        ? 'border-gold bg-[#1d1a16] ring-1 ring-gold/35 shadow-md shadow-black/25'
                                        : canClick
                                            ? 'border-line bg-surface/90 hover:border-gold/50 hover:bg-surface2/75 cursor-pointer'
                                            : 'border-line/70 bg-surface/60 cursor-default',
                                )}
                            >
                                {/* Camp header */}
                                <div
                                    className={cx(
                                        'w-full px-3 py-2 border-b flex items-start justify-between gap-2',
                                        pickedByMe ? 'border-gold/25' : 'border-line/80',
                                    )}
                                    style={{ backgroundColor: pickedByMe ? 'rgba(217, 173, 124, 0.14)' : tone.tint }}
                                >
                                    <div className="min-w-0">
                                        <span
                                            className="block text-[13px] font-semibold leading-snug"
                                            style={{ color: pickedByMe ? 'var(--color-gold)' : tone.text }}
                                        >
                                            {option.label}
                                        </span>
                                        {option.description && (
                                            <span className="block text-[11px] text-dim leading-snug mt-0.5">
                                                {option.description}
                                            </span>
                                        )}
                                    </div>
                                    <span className={cx(
                                        'shrink-0 min-w-6 text-center rounded-full px-1.5 py-0.5 text-xs font-mono font-bold tabular-nums',
                                        pickedByMe ? 'bg-gold/25 text-gold' : 'bg-bg/75 text-ink/90',
                                    )}>
                                        {supporters.length}
                                    </span>
                                </div>

                                {/* Voter cards standing in this camp */}
                                <div className="w-full p-2 flex-1 space-y-1.5">
                                    {supporters.map(s => {
                                        const isMine = !!s.playerId && s.playerId === socket.playerId;
                                        return (
                                            <div
                                                key={s.voterId}
                                                className={cx(
                                                    'anim-pop-in flex items-start gap-2 rounded-lg p-1.5 border',
                                                    isMine
                                                        ? 'bg-sky-500/10 border-sky-400/35'
                                                        : s.kind === 'ai'
                                                            ? 'bg-emerald-500/[0.08] border-emerald-400/25'
                                                            : 'bg-bg/65 border-line/80',
                                                )}
                                            >
                                                <VoterPortrait
                                                    name={s.name}
                                                    url={portraitFor(s.voterId, s.name)}
                                                    kind={s.kind}
                                                    size={32}
                                                    rounded="rounded-lg"
                                                    ringClass={isMine ? 'border-gold/80' : s.kind === 'ai' ? 'border-emerald-400/55' : 'border-line'}
                                                    showAiBadge
                                                />
                                                <div className="min-w-0 pt-0.5">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className={cx('text-xs font-medium truncate', s.kind === 'ai' ? 'text-emerald-200' : 'text-ink')}>
                                                            {s.name}
                                                        </span>
                                                        {s.kind === 'ai' && (
                                                            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-emerald-300/80">AI</span>
                                                        )}
                                                    </div>
                                                    {s.reason && (
                                                        <p className="text-[11px] italic text-dim leading-snug mt-0.5">
                                                            &ldquo;{s.reason}&rdquo;
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}

                                    {canClick && !pickedByMe && (
                                        <div className="rounded-lg border border-dashed border-line/90 py-1.5 px-2 text-center text-[11px] text-dim/80">
                                            + Stand here as {activeVoter.name}
                                        </div>
                                    )}
                                    {!canClick && supporters.length === 0 && (
                                        <div className="py-2 text-center text-[11px] italic text-dim/60">
                                            No votes yet
                                        </div>
                                    )}
                                </div>
                            </button>
                        );
                    })}
                </div>

                {/* Uncommitted bench + abstain */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bg/75 border border-line/80 px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-dim min-w-0">
                        {pendingEntries.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center gap-1.5">
                                    <Spinner size={11} className="text-gold" />
                                    <span className="sr-only">
                                        Waiting on {pendingEntries.map(e => `${e.name}${e.thinking ? ' (AI)' : ''}`).join(', ')}
                                    </span>
                                    <span aria-hidden="true">Waiting on</span>
                                </span>
                                {pendingEntries.map(entry => {
                                    const isMine = !!entry.playerId && entry.playerId === socket.playerId;
                                    return (
                                        <span key={entry.voterId} className="inline-flex items-center gap-1.5">
                                            <VoterPortrait
                                                name={entry.name}
                                                url={portraitFor(entry.voterId, entry.name)}
                                                kind={entry.kind}
                                                size={22}
                                                rounded="rounded-md"
                                                pulse={isMine || !!entry.thinking}
                                                ringClass={isMine ? 'border-gold' : entry.thinking ? 'border-emerald-400/75' : 'border-line'}
                                            />
                                            <span className={cx(isMine ? 'text-gold font-medium' : 'text-dim')}>
                                                {entry.name}{entry.thinking ? ' (AI)' : ''}
                                            </span>
                                        </span>
                                    );
                                })}
                            </div>
                        ) : (
                            <span className="text-[#8fc4a3]">All active voters have cast a ballot.</span>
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
                                'shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors touch-manipulation',
                                activeVoter.voted && activeVoter.optionId === null
                                    ? 'border-gold/65 bg-gold/15 text-gold'
                                    : 'border-line bg-surface2/70 text-dim hover:text-ink hover:border-ink/30',
                            )}
                        >
                            {activeVoter.voted && activeVoter.optionId === null ? 'Abstained ✓' : 'Abstain'}
                        </button>
                    )}
                </div>
            </div>
        </section>
    );
}

/** Compact inline transcript indicator while the vote is still open in the dock. */
export function PendingPublicVoteCard({ prompt }: { prompt: PublicVotePrompt }) {
    const portraitFor = useVoterPortrait();
    const activeTotal = prompt.entries.filter(e => !e.away).length;
    const votedEntries = prompt.entries.filter(e => e.voted && !e.away);

    return (
        <div className="rounded-xl border border-gold/30 bg-gold/[0.07] px-3.5 py-2.5 max-w-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-semibold text-gold">
                    <Spinner size={12} className="text-gold" />
                    <span>Public vote open</span>
                </span>
                <div className="flex items-center gap-2">
                    {votedEntries.length > 0 && (
                        <span className="inline-flex -space-x-1.5">
                            {votedEntries.map(e => (
                                <span key={e.voterId} className="ring-2 ring-surface rounded-md">
                                    <VoterPortrait
                                        name={e.name}
                                        url={portraitFor(e.voterId, e.name)}
                                        kind={e.kind}
                                        size={20}
                                        rounded="rounded-md"
                                        ringClass="border-transparent"
                                    />
                                </span>
                            ))}
                        </span>
                    )}
                    <span className="text-dim font-mono tabular-nums">{votedEntries.length} / {activeTotal} voted</span>
                </div>
            </div>
            <p className="mt-1 font-display text-[14.5px] font-semibold text-ink leading-snug">{prompt.question}</p>
        </div>
    );
}

/** Completed public vote card rendered as side-by-side Faction Columns in the transcript. */
export function ResolvedPublicVoteCard({ result }: { result: PublicVoteResult }) {
    const portraitFor = useVoterPortrait();
    const winners = new Set(result.winnerOptionIds);
    const abstainers = result.votes.filter(v => v.optionId === null);

    const outcomeBadge = result.outcome === 'winner'
        ? { label: 'Decided', tone: 'border-gold/45 bg-gold/15 text-gold' }
        : result.outcome === 'tie'
            ? { label: 'Tie', tone: 'border-amber-400/45 bg-amber-500/15 text-amber-200' }
            : { label: 'No votes', tone: 'border-line bg-surface2 text-dim' };

    return (
        <div className="rounded-2xl border border-line/90 bg-surface/90 p-3.5 sm:p-4 shadow-sm shadow-black/30 space-y-3 max-w-2xl">
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="text-[10.5px] font-bold uppercase tracking-[0.11em] text-dim">
                        Public Vote
                    </div>
                    <p className="mt-0.5 font-display text-[15.5px] sm:text-[16px] font-semibold text-ink leading-snug">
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

            {/* Final Camp Columns */}
            <div className={cx('grid gap-2.5', columnsGridClass(result.options.length))}>
                {result.options.map((option, idx) => {
                    const count = result.tallies[option.id] ?? 0;
                    const isWinner = winners.has(option.id);
                    const voters = result.votes.filter(v => v.optionId === option.id);
                    const tone = factionTone(idx);

                    return (
                        <div
                            key={option.id}
                            className={cx(
                                'rounded-xl border overflow-hidden flex flex-col',
                                isWinner
                                    ? 'border-gold/60 bg-gradient-to-b from-gold/[0.11] via-surface to-surface'
                                    : 'border-line bg-bg/55 opacity-85',
                            )}
                        >
                            {/* Column header */}
                            <div
                                className={cx(
                                    'px-3 py-2 border-b flex items-center justify-between gap-2',
                                    isWinner ? 'border-gold/25' : 'border-line/70',
                                )}
                                style={!isWinner && count > 0 ? { backgroundColor: tone.tint } : undefined}
                            >
                                <span className={cx('text-[12.5px] font-semibold leading-snug', isWinner ? 'text-gold' : 'text-ink/80')}>
                                    {isWinner && result.outcome === 'winner' ? '★ ' : ''}{option.label}
                                </span>
                                <span className={cx('shrink-0 text-xs font-mono font-bold tabular-nums', isWinner ? 'text-gold' : 'text-dim')}>
                                    {count} {count === 1 ? 'vote' : 'votes'}
                                </span>
                            </div>

                            {/* Voter portraits inside this camp */}
                            <div className="p-2.5 space-y-2 flex-1">
                                {voters.length > 0 ? (
                                    voters.map(v => (
                                        <div key={v.voterId} className="flex items-start gap-2.5">
                                            <VoterPortrait
                                                name={v.name}
                                                url={portraitFor(v.voterId, v.name)}
                                                kind={v.kind}
                                                size={isWinner ? 40 : 34}
                                                rounded="rounded-xl"
                                                ringClass={isWinner ? 'border-gold/65' : v.kind === 'ai' ? 'border-emerald-400/45' : 'border-line'}
                                                showAiBadge
                                            />
                                            <div className="min-w-0 pt-0.5">
                                                <div className="flex items-center gap-1.5">
                                                    <span className={cx('text-xs font-semibold truncate', v.kind === 'ai' ? 'text-emerald-300' : 'text-ink')}>
                                                        {v.name}
                                                    </span>
                                                </div>
                                                {v.reason && v.reason !== 'Away' && (
                                                    <p className="mt-0.5 text-xs italic text-dim leading-snug">
                                                        &ldquo;{v.reason}&rdquo;
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    ))
                                ) : (
                                    <p className="text-xs italic text-dim/55 py-1">No votes</p>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Abstained / Away row */}
            {abstainers.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-dim">
                    <span>Abstained:</span>
                    {abstainers.map(v => {
                        const away = v.reason === 'Away';
                        return (
                            <span
                                key={v.voterId}
                                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface2/70 pl-0.5 pr-2 py-0.5 text-[11.5px] text-dim"
                            >
                                <VoterPortrait
                                    name={v.name}
                                    url={portraitFor(v.voterId, v.name)}
                                    kind={v.kind}
                                    size={18}
                                    rounded="rounded-full"
                                    dimmed
                                    ringClass="border-transparent"
                                />
                                <span>{v.name}</span>
                                {away && <span className="text-[10px]">(away)</span>}
                            </span>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
