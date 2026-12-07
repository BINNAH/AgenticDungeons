/**
 * Genre-agnostic public vote UI (slim chat-native & StoryTile hybrid):
 * - `PublicVoteDock`: compact interactive ballot pinned above the composer so
 *   players on both mobile and desktop keep plenty of room for story & table chat.
 * - `PendingPublicVoteCard`: compact inline transcript marker while voting.
 * - `ResolvedPublicVoteCard`: persisted portrait-backed tally card shown in the
 *   transcript (both live after resolution and on page reload).
 */
import { useEffect, useMemo, useState } from 'react';
import { cx, Spinner } from '../components/ui';
import { socket } from '../lib/socket';
import type { PublicVotePrompt, PublicVoteResult } from '../lib/types';
import { usePlay } from '../store/play';
import { findEntityPortrait } from './cast';

/** Curated accent colors matching the dark tabletop palette for up to 6 vote options. */
const OPTION_ACCENTS = [
    '#d9ad7c', // warm gold
    '#6c9eff', // sky accent
    '#8fc4a3', // sage ally
    '#e59983', // warm rose
    '#b69cff', // soft violet
    '#94a3b8', // cool slate
] as const;

function optionAccent(index: number): string {
    return OPTION_ACCENTS[index % OPTION_ACCENTS.length];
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

function VoterAvatar({
    name,
    url,
    kind,
    size = 22,
    ringClass,
    dimmed,
    pulse,
    statusPip,
    title,
}: {
    name: string;
    url: string | null;
    kind: 'human' | 'ai';
    size?: number;
    ringClass?: string;
    dimmed?: boolean;
    pulse?: boolean;
    statusPip?: 'voted' | 'abstained' | 'needs-me';
    title?: string;
}) {
    const initial = name.trim().charAt(0).toUpperCase() || '?';
    const fallbackTone = kind === 'ai'
        ? 'bg-emerald-500/20 text-emerald-200'
        : 'bg-sky-500/20 text-sky-200';
    return (
        <span
            title={title ?? name}
            className={cx('relative inline-flex shrink-0 rounded-full', pulse && 'animate-pulse')}
            style={{ width: size, height: size }}
        >
            {url ? (
                <img
                    src={url}
                    alt={name}
                    draggable={false}
                    loading="lazy"
                    className={cx(
                        'w-full h-full rounded-full object-cover bg-surface2 border',
                        ringClass ?? (kind === 'ai' ? 'border-emerald-400/50' : 'border-line'),
                        dimmed && 'opacity-45 grayscale-[45%]',
                    )}
                />
            ) : (
                <span
                    aria-hidden="true"
                    className={cx(
                        'w-full h-full rounded-full border flex items-center justify-center font-bold select-none leading-none',
                        size <= 20 ? 'text-[9px]' : 'text-[10px]',
                        fallbackTone,
                        ringClass ?? (kind === 'ai' ? 'border-emerald-400/50' : 'border-sky-400/35'),
                        dimmed && 'opacity-45 grayscale-[45%]',
                    )}
                >
                    {initial}
                </span>
            )}
            {statusPip === 'voted' && (
                <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#8fc4a3] text-[#0f0f11] border border-surface flex items-center justify-center text-[8px] font-bold leading-none"
                >
                    ✓
                </span>
            )}
            {statusPip === 'abstained' && (
                <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-surface2 text-dim border border-line flex items-center justify-center text-[8px] font-bold leading-none"
                >
                    –
                </span>
            )}
            {statusPip === 'needs-me' && (
                <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-gold text-[#0f0f11] border border-surface flex items-center justify-center text-[8px] font-bold leading-none"
                >
                    !
                </span>
            )}
        </span>
    );
}

function VoterPill({
    name,
    url,
    kind,
    mine,
    winner,
    away,
    compact,
}: {
    name: string;
    url: string | null;
    kind: 'human' | 'ai';
    mine?: boolean;
    winner?: boolean;
    away?: boolean;
    compact?: boolean;
}) {
    return (
        <span
            className={cx(
                'inline-flex items-center gap-1.5 rounded-full border pl-0.5 pr-2 py-0.5 text-[11.5px] font-medium leading-tight',
                away
                    ? 'border-line/70 bg-surface2/50 text-dim'
                    : winner
                        ? 'border-gold/40 bg-surface2/90 text-ink'
                        : mine
                            ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                            : kind === 'ai'
                                ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                                : 'border-line bg-surface2/80 text-ink/90',
            )}
        >
            <VoterAvatar
                name={name}
                url={url}
                kind={kind}
                size={compact ? 18 : 22}
                dimmed={away}
                ringClass="border-transparent"
            />
            <span className="truncate max-w-28">{name}</span>
            {kind === 'ai' && (
                <span className="text-[9px] font-semibold uppercase tracking-wider text-emerald-300/85">AI</span>
            )}
            {away && (
                <span className="text-[10px] text-dim">(away)</span>
            )}
        </span>
    );
}

/** Live interactive public vote pinned cleanly above the composer. */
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
    const voterNotes = prompt.entries.filter(e => e.voted && e.reason && !e.away);
    const hasDescriptions = prompt.options.some(o => !!o.description);

    return (
        <section
            aria-label="Public vote"
            className="shrink-0 max-h-[48vh] overflow-y-auto border-t border-gold/35 bg-surface/95 backdrop-blur px-3 sm:px-4 py-2.5 shadow-lg shadow-black/30"
        >
            <div className="max-w-3xl mx-auto space-y-2">
                {/* Compact header + live portrait roster */}
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                        <span aria-hidden="true" className="mt-1 shrink-0 w-1 h-4 rounded-full bg-gold" />
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] font-bold uppercase tracking-[0.11em] text-gold">Public Vote</span>
                                <span className="text-[11px] font-mono tabular-nums text-dim">
                                    {votedCount} / {activeTotal} voted
                                </span>
                            </div>
                            <p className="font-display text-[15px] font-semibold text-ink leading-snug">
                                {prompt.question}
                            </p>
                            {prompt.context && (
                                <p className="mt-0.5 text-xs text-dim leading-snug">{prompt.context}</p>
                            )}
                        </div>
                    </div>

                    {/* Live party voter portraits */}
                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5" aria-label="Voter status">
                        {prompt.entries.map(entry => {
                            const isMine = !!entry.playerId && entry.playerId === socket.playerId;
                            const statusLabel = entry.away
                                ? 'away'
                                : entry.voted
                                    ? (entry.optionId === null ? 'abstained' : 'voted')
                                    : entry.thinking
                                        ? 'thinking'
                                        : isMine
                                            ? 'your vote'
                                            : 'deciding';
                            const pip = entry.voted && !entry.away
                                ? (entry.optionId === null ? 'abstained' : 'voted')
                                : (!entry.voted && isMine ? 'needs-me' : undefined);
                            return (
                                <VoterAvatar
                                    key={entry.voterId}
                                    name={entry.name}
                                    url={portraitFor(entry.voterId, entry.name)}
                                    kind={entry.kind}
                                    size={26}
                                    dimmed={entry.away || (!entry.voted && !isMine && !entry.thinking)}
                                    pulse={!!entry.thinking || (!entry.voted && isMine)}
                                    ringClass={
                                        entry.voted && !entry.away
                                            ? 'border-[#8fc4a3]/75'
                                            : isMine && !entry.voted
                                                ? 'border-gold'
                                                : entry.thinking
                                                    ? 'border-emerald-400/75'
                                                    : 'border-line'
                                    }
                                    statusPip={pip}
                                    title={`${entry.name} (${statusLabel})`}
                                />
                            );
                        })}
                    </div>
                </div>

                {/* Multi-character seat selector (only when controlling 2+ characters) */}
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
                                    <VoterAvatar name={v.name} url={portraitFor(v.voterId, v.name)} kind={v.kind} size={20} ringClass="border-transparent" />
                                    <span>{v.name}{v.voted ? ' ✓' : ''}</span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {/* Slim option pills with inline voter portrait bubbles */}
                <div className="flex flex-wrap items-stretch gap-2">
                    {prompt.options.map((option, idx) => {
                        const supporters = prompt.entries.filter(e => e.voted && e.optionId === option.id);
                        const pickedByMe = !!activeVoter && activeVoter.voted && activeVoter.optionId === option.id;
                        const canClick = !!activeVoter;
                        const accent = optionAccent(idx);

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
                                    'inline-flex items-center gap-2 border text-left transition-all touch-manipulation',
                                    hasDescriptions ? 'rounded-2xl px-3 py-2' : 'rounded-full pl-3 pr-2 py-1.5 min-h-[36px]',
                                    pickedByMe
                                        ? 'border-gold bg-gold/18 text-gold ring-1 ring-gold/35'
                                        : canClick
                                            ? 'border-line bg-surface2/85 text-ink hover:border-gold/55 hover:bg-surface2 cursor-pointer'
                                            : 'border-line/70 bg-surface2/45 text-ink/75 cursor-default',
                                )}
                            >
                                <span
                                    aria-hidden="true"
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: pickedByMe ? 'var(--color-gold)' : accent }}
                                />
                                <span className="min-w-0">
                                    <span className={cx('block text-[13px] font-medium leading-snug', pickedByMe ? 'text-gold' : 'text-ink')}>
                                        {option.label}
                                    </span>
                                    {option.description && (
                                        <span className="block text-[11px] text-dim leading-snug mt-0.5">
                                            {option.description}
                                        </span>
                                    )}
                                </span>

                                {supporters.length > 0 ? (
                                    <span className="inline-flex items-center -space-x-1.5 pl-1 shrink-0" aria-label={`${supporters.length} ${supporters.length === 1 ? 'vote' : 'votes'}`}>
                                        {supporters.map(s => (
                                            <span key={s.voterId} className="ring-2 ring-surface rounded-full anim-pop-in">
                                                <VoterAvatar
                                                    name={s.name}
                                                    url={portraitFor(s.voterId, s.name)}
                                                    kind={s.kind}
                                                    size={22}
                                                    ringClass="border-transparent"
                                                    title={`${s.name}${s.kind === 'ai' ? ' (AI)' : ''}`}
                                                />
                                            </span>
                                        ))}
                                    </span>
                                ) : (
                                    <span className="shrink-0 min-w-5 h-5 px-1 rounded-full bg-bg/65 text-dim inline-flex items-center justify-center text-[11px] font-mono tabular-nums">
                                        0
                                    </span>
                                )}
                            </button>
                        );
                    })}

                    {prompt.allowAbstain && activeVoter && (
                        <button
                            type="button"
                            aria-pressed={activeVoter.voted && activeVoter.optionId === null}
                            onClick={() => castVote(prompt.id, activeVoter.voterId, null)}
                            className={cx(
                                'inline-flex items-center rounded-full border px-3 py-1.5 min-h-[36px] text-xs font-medium transition-colors touch-manipulation',
                                activeVoter.voted && activeVoter.optionId === null
                                    ? 'border-gold/65 bg-gold/15 text-gold'
                                    : 'border-line bg-surface2/55 text-dim hover:text-ink hover:border-ink/30',
                            )}
                        >
                            Abstain
                        </button>
                    )}
                </div>

                {/* Compact waiting / abstain / away / seat notice */}
                {(pendingEntries.length > 0 || abstainedEntries.length > 0 || awayEntries.length > 0 || !activeVoter) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-dim">
                        {pendingEntries.length > 0 && (
                            <span className="inline-flex items-center gap-1.5">
                                <Spinner size={11} className="text-gold" />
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
                )}

                {/* Compact voter quotes (e.g. AI allies explaining their ballot) */}
                {voterNotes.length > 0 && (
                    <div className="border-t border-line/60 pt-1.5 space-y-1">
                        {voterNotes.map(entry => (
                            <div key={entry.voterId} className="flex items-start gap-2 text-xs text-ink/85 leading-snug">
                                <VoterAvatar
                                    name={entry.name}
                                    url={portraitFor(entry.voterId, entry.name)}
                                    kind={entry.kind}
                                    size={18}
                                    ringClass="border-transparent"
                                />
                                <p className="min-w-0">
                                    <strong className={cx('font-medium', entry.kind === 'ai' ? 'text-emerald-300' : 'text-ink')}>
                                        {entry.name}
                                    </strong>
                                    {entry.kind === 'ai' && (
                                        <span className="ml-1 text-[9.5px] uppercase tracking-wider text-emerald-300/80 font-semibold">AI</span>
                                    )}
                                    {': '}
                                    <span className="italic text-dim">&ldquo;{entry.reason}&rdquo;</span>
                                </p>
                            </div>
                        ))}
                    </div>
                )}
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
        <div className="relative max-w-xl rounded-[14px] border border-gold/30 bg-gradient-to-br from-gold/[0.08] via-surface to-surface px-3.5 py-2.5">
            <div aria-hidden="true" className="absolute left-[-1px] top-3 bottom-3 w-[2px] rounded bg-gold/80" />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-semibold text-gold">
                    <Spinner size={12} className="text-gold" />
                    <span>Public vote open</span>
                </span>
                <div className="flex items-center gap-2">
                    {votedEntries.length > 0 && (
                        <span className="inline-flex -space-x-1.5">
                            {votedEntries.map(e => (
                                <span key={e.voterId} className="ring-2 ring-surface rounded-full">
                                    <VoterAvatar
                                        name={e.name}
                                        url={portraitFor(e.voterId, e.name)}
                                        kind={e.kind}
                                        size={20}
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

/** Completed public vote card rendered in the transcript (live and after reload). */
export function ResolvedPublicVoteCard({ result }: { result: PublicVoteResult }) {
    const portraitFor = useVoterPortrait();
    const winners = new Set(result.winnerOptionIds);
    const totalCast = Object.values(result.tallies).reduce((sum, n) => sum + n, 0);
    const abstainers = result.votes.filter(v => v.optionId === null);
    const notes = result.votes.filter(v => v.reason && v.reason !== 'Away');

    const outcomeStyle = result.outcome === 'winner'
        ? {
            label: 'Decided',
            badge: 'border-gold/45 bg-gold/15 text-gold',
            card: 'border-gold/30 from-gold/[0.06]',
            rail: 'bg-gold/80',
        }
        : result.outcome === 'tie'
            ? {
                label: 'Tie',
                badge: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
                card: 'border-amber-400/30 from-amber-500/[0.06]',
                rail: 'bg-amber-300/80',
            }
            : {
                label: 'No votes',
                badge: 'border-line bg-surface2 text-dim',
                card: 'border-line/90 from-surface2/40',
                rail: 'bg-dim/60',
            };

    return (
        <div className={cx(
            'relative max-w-xl rounded-[14px] border bg-gradient-to-br via-surface to-surface px-3.5 sm:px-4 py-3 shadow-sm shadow-black/25 space-y-2.5',
            outcomeStyle.card,
        )}>
            <div aria-hidden="true" className={cx('absolute left-[-1px] top-5 bottom-5 w-[2px] rounded', outcomeStyle.rail)} />

            {/* StoryTile-style header */}
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-[0.11em] text-gold">Public Vote</div>
                    <p className="mt-0.5 font-display text-[15px] sm:text-[15.5px] font-semibold text-ink leading-snug">
                        {result.question}
                    </p>
                    {result.context && (
                        <p className="mt-0.5 text-xs text-dim leading-snug">{result.context}</p>
                    )}
                </div>
                <span className={cx('shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold', outcomeStyle.badge)}>
                    {outcomeStyle.label}
                </span>
            </div>

            {/* Segmented proportional tally bar */}
            {totalCast > 0 && (
                <div aria-hidden="true" className="h-2 rounded-full overflow-hidden bg-surface2 flex gap-0.5">
                    {result.options.map((option, idx) => {
                        const count = result.tallies[option.id] ?? 0;
                        if (count <= 0) return null;
                        const pct = (count / totalCast) * 100;
                        const isWinner = winners.has(option.id);
                        return (
                            <div
                                key={option.id}
                                className="h-full transition-all duration-300"
                                style={{
                                    width: `${pct}%`,
                                    backgroundColor: isWinner ? 'var(--color-gold)' : optionAccent(idx),
                                    opacity: isWinner ? 1 : 0.65,
                                }}
                            />
                        );
                    })}
                </div>
            )}

            {/* Grouped portrait strip rows */}
            <div className="space-y-1.5">
                {result.options.map((option, idx) => {
                    const count = result.tallies[option.id] ?? 0;
                    const isWinner = winners.has(option.id);
                    const voters = result.votes.filter(v => v.optionId === option.id);
                    const dotColor = isWinner ? 'var(--color-gold)' : optionAccent(idx);

                    return (
                        <div
                            key={option.id}
                            className={cx(
                                'flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-xl px-2.5 py-1.5 border',
                                isWinner
                                    ? 'border-gold/30 bg-gold/[0.07]'
                                    : count > 0
                                        ? 'border-line/60 bg-surface2/35'
                                        : 'border-transparent bg-transparent opacity-60',
                            )}
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <span
                                    aria-hidden="true"
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: dotColor }}
                                />
                                <span className={cx('text-[13px] font-medium leading-snug', isWinner ? 'text-gold' : 'text-ink/90')}>
                                    {isWinner && result.outcome === 'winner' ? '★ ' : ''}{option.label}
                                </span>
                                <span className={cx('shrink-0 text-[11.5px] font-mono tabular-nums', isWinner ? 'text-gold/90' : 'text-dim')}>
                                    {count} {count === 1 ? 'vote' : 'votes'}
                                </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                                {voters.length > 0 ? (
                                    voters.map(v => (
                                        <VoterPill
                                            key={v.voterId}
                                            name={v.name}
                                            url={portraitFor(v.voterId, v.name)}
                                            kind={v.kind}
                                            winner={isWinner}
                                        />
                                    ))
                                ) : (
                                    <span className="text-xs text-dim/70 px-1">—</span>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Abstained / away + collapsible voter remarks */}
            {(abstainers.length > 0 || notes.length > 0) && (
                <div className="border-t border-line/60 pt-2 space-y-2">
                    {abstainers.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-dim">
                            <span>Abstained:</span>
                            {abstainers.map(v => (
                                <VoterPill
                                    key={v.voterId}
                                    name={v.name}
                                    url={portraitFor(v.voterId, v.name)}
                                    kind={v.kind}
                                    away={v.reason === 'Away'}
                                    compact
                                />
                            ))}
                        </div>
                    )}

                    {notes.length > 0 && (
                        <details open className="text-xs text-dim">
                            <summary className="cursor-pointer select-none font-medium text-dim hover:text-ink transition-colors w-fit">
                                Voter remarks ({notes.length})
                            </summary>
                            <div className="mt-1.5 space-y-1.5 pl-2 border-l border-line">
                                {notes.map(v => (
                                    <div key={v.voterId} className="flex items-start gap-2 text-xs text-ink/85 leading-snug">
                                        <VoterAvatar
                                            name={v.name}
                                            url={portraitFor(v.voterId, v.name)}
                                            kind={v.kind}
                                            size={18}
                                            ringClass="border-transparent"
                                        />
                                        <p className="min-w-0">
                                            <strong className={cx('font-medium', v.kind === 'ai' ? 'text-emerald-300' : 'text-ink')}>
                                                {v.name}
                                            </strong>
                                            {': '}
                                            <span className="italic text-dim">&ldquo;{v.reason}&rdquo;</span>
                                        </p>
                                    </div>
                                ))}
                            </div>
                        </details>
                    )}
                </div>
            )}
        </div>
    );
}
