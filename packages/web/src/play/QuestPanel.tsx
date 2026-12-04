/** Quest log panel: active quests with live objective tracking and a collapsible archive for finished quests. */
import { useState } from 'react';
import { IconCheck, IconChevronDown, IconChevronRight, IconScroll, IconSparkle } from '../components/icons';
import { Badge, cx, SectionTitle } from '../components/ui';
import type { QuestEntry, QuestRewardSummary } from '../lib/types';
import { usePlay } from '../store/play';

function rewardText(rewards?: QuestRewardSummary): string | null {
    if (!rewards) return null;
    const parts: string[] = [];
    if (rewards.gold && rewards.gold > 0) parts.push(`${rewards.gold}gp`);
    if (rewards.xp && rewards.xp > 0) parts.push(`${rewards.xp} XP`);
    if (rewards.items?.length) parts.push(...rewards.items);
    if (parts.length > 0) return parts.join(' · ');
    return rewards.description?.trim() || null;
}

function ActiveQuestCard({ quest }: { quest: QuestEntry }) {
    const total = quest.objectives.length;
    const done = quest.objectives.filter(o => o.done).length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const reward = rewardText(quest.rewards);

    return (
        <article className="rounded-2xl bg-surface border border-line p-3.5 space-y-2.5">
            <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                    <h3 className="font-display text-[17px] text-gold leading-snug">{quest.name}</h3>
                    {quest.giver && (
                        <div className="text-[11px] text-dim mt-0.5">From {quest.giver}</div>
                    )}
                </div>
                {total > 0 && (
                    <Badge tone={done === total ? 'green' : 'amber'} className="shrink-0 mt-0.5">
                        {done}/{total}
                    </Badge>
                )}
            </div>

            {quest.description && quest.description !== quest.name && (
                <p className="text-xs text-dim leading-relaxed">{quest.description}</p>
            )}

            {total > 0 && (
                <div className="space-y-2 pt-0.5">
                    <div className="h-1 rounded-full bg-surface2 overflow-hidden" aria-hidden="true">
                        <div
                            className={cx('h-full rounded-full transition-all duration-300', done === total ? 'bg-emerald-400' : 'bg-gold/80')}
                            style={{ width: `${pct}%` }}
                        />
                    </div>
                    <ul className="space-y-1.5" aria-label={`Objectives for ${quest.name}`}>
                        {quest.objectives.map(obj => (
                            <li key={obj.id} className="flex items-start gap-2 text-[12.5px] leading-snug">
                                <span
                                    aria-hidden="true"
                                    className={cx(
                                        'mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors',
                                        obj.done
                                            ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300'
                                            : 'border-line bg-surface2/50',
                                    )}
                                >
                                    {obj.done && <IconCheck size={10} />}
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className={cx(obj.done ? 'line-through text-dim' : 'text-ink')}>
                                        {obj.description}
                                    </span>
                                    {obj.note && (
                                        <span className="block text-[11px] text-emerald-300/80 mt-0.5">{obj.note}</span>
                                    )}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {reward && (
                <div className="pt-2 border-t border-line/70 flex items-center gap-1.5 text-[11px] text-dim">
                    <IconSparkle size={12} className="text-gold/80 shrink-0" />
                    <span className="truncate" title={quest.rewards?.description ?? reward}>Reward: {reward}</span>
                </div>
            )}
        </article>
    );
}

function ArchivedQuestCard({ quest }: { quest: QuestEntry }) {
    const [open, setOpen] = useState(false);
    const done = quest.objectives.filter(o => o.done).length;
    const total = quest.objectives.length;
    const hasDetails = total > 0 || !!quest.outcome || (!!quest.description && quest.description !== quest.name);

    return (
        <article className="rounded-xl bg-surface/70 border border-line/80 overflow-hidden">
            <button
                type="button"
                onClick={() => hasDetails && setOpen(v => !v)}
                aria-expanded={hasDetails ? open : undefined}
                className={cx(
                    'w-full flex items-center gap-2 px-3 py-2.5 text-left transition-colors',
                    hasDetails ? 'hover:bg-surface2/50 cursor-pointer' : 'cursor-default',
                )}
            >
                {hasDetails && (open
                    ? <IconChevronDown size={13} className="text-dim shrink-0" />
                    : <IconChevronRight size={13} className="text-dim shrink-0" />)}
                <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-medium text-ink/85 truncate">{quest.name}</div>
                    {quest.giver && <div className="text-[11px] text-dim truncate">From {quest.giver}</div>}
                </div>
                <Badge tone={quest.status === 'completed' ? 'green' : 'red'} className="shrink-0">
                    {quest.status === 'completed' ? 'Completed' : 'Failed'}
                </Badge>
            </button>
            {open && hasDetails && (
                <div className="px-3 pb-3 pt-2 border-t border-line/60 space-y-2">
                    {quest.outcome && (
                        <p className="text-xs text-ink/90 leading-relaxed">{quest.outcome}</p>
                    )}
                    {quest.description && quest.description !== quest.name && (
                        <p className="text-xs text-dim leading-relaxed">{quest.description}</p>
                    )}
                    {total > 0 && (
                        <ul className="space-y-1">
                            {quest.objectives.map(obj => (
                                <li key={obj.id} className="flex items-start gap-1.5 text-[11.5px] leading-snug text-dim">
                                    <span aria-hidden="true" className={cx('shrink-0 mt-0.5', obj.done ? 'text-emerald-400' : 'text-dim/50')}>
                                        {obj.done ? '✓' : '○'}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                        <span>{obj.description}</span>
                                        {obj.note && <span className="text-dim/80"> — {obj.note}</span>}
                                    </span>
                                </li>
                            ))}
                            <li className="sr-only">{done} of {total} objectives completed</li>
                        </ul>
                    )}
                </div>
            )}
        </article>
    );
}

export function QuestPanel() {
    const quests = usePlay(s => s.gameState?.quests) ?? [];
    const [archiveOpen, setArchiveOpen] = useState(false);

    const active = quests.filter(q => q.status === 'active');
    const archived = quests
        .filter(q => q.status !== 'active')
        .slice()
        .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt));

    return (
        <div className="space-y-4">
            <section className="space-y-2.5">
                <SectionTitle>
                    <span className="inline-flex items-center gap-1.5">
                        <IconScroll size={13} /> Active Quests{active.length > 0 ? ` (${active.length})` : ''}
                    </span>
                </SectionTitle>
                {active.length > 0 ? (
                    <div className="space-y-2.5">
                        {active.map(q => <ActiveQuestCard key={q.id} quest={q} />)}
                    </div>
                ) : (
                    <div className="rounded-2xl bg-surface border border-line px-3.5 py-4 text-xs text-dim leading-relaxed">
                        No active quests yet. Talk to locals or explore to pick up leads — accepted quests will track here automatically.
                    </div>
                )}
            </section>

            {archived.length > 0 && (
                <section className="space-y-2">
                    <button
                        type="button"
                        onClick={() => setArchiveOpen(v => !v)}
                        aria-expanded={archiveOpen}
                        className="w-full flex items-center gap-1.5 py-1 text-[10px] uppercase tracking-wider text-dim hover:text-ink font-semibold transition-colors"
                    >
                        {archiveOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
                        <span>Completed &amp; Past ({archived.length})</span>
                    </button>
                    {archiveOpen && (
                        <div className="space-y-2">
                            {archived.map(q => <ArchivedQuestCard key={q.id} quest={q} />)}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}
