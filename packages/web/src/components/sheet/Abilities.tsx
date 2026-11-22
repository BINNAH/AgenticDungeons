/**
 * Ability score pickers: standard array, point buy, or rolled (4d6 drop
 * lowest), plus a plain editor for adjusting scores later.
 */
import { useState } from 'react';
import {
    ABILITIES, modifier, POINT_BUY_BUDGET, pointCost, rollScores, signed, STANDARD_ARRAY, suggestStats, type Ability,
} from '../../lib/rules';
import type { CharacterStats } from '../../lib/types';
import { IconDice } from '../icons';
import { Button, cx } from '../ui';

export type Method = 'standard' | 'pointbuy' | 'roll';

function ModLabel({ score }: { score: number }) {
    const m = modifier(score);
    return <span className={cx('text-xs font-mono font-semibold', m >= 0 ? 'text-emerald-400' : 'text-red-400')}>{signed(m)}</span>;
}

/** Assign a fixed pool of scores (standard array or a roll) to abilities by swapping. */
function AssignPool({ stats, pool, onChange, priority }: { stats: CharacterStats; pool: number[]; onChange: (s: CharacterStats) => void; priority: Ability[] }) {
    // Each ability holds one score from the pool; picking a score another ability holds swaps them.
    const assign = (ability: Ability, score: number) => {
        const next = { ...stats };
        const other = ABILITIES.find(a => a.key !== ability && next[a.key] === score)?.key;
        if (other) next[other] = next[ability];
        next[ability] = score;
        onChange(next);
    };
    const sorted = [...pool].sort((a, b) => b - a);
    return (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {ABILITIES.map(a => (
                <label key={a.key} className={cx('flex flex-col gap-1 p-2.5 rounded-xl border bg-surface2', priority.slice(0, 2).includes(a.key) ? 'border-gold/40' : 'border-line')}>
                    <span className="flex items-center justify-between">
                        <span className="text-[10px] uppercase tracking-wider text-dim font-semibold">{a.label}</span>
                        <ModLabel score={stats[a.key]} />
                    </span>
                    <select value={stats[a.key]} onChange={e => assign(a.key, Number(e.target.value))}
                        className="bg-bg border border-line rounded-lg px-2 py-1.5 text-lg font-bold text-ink">
                        {[...new Set(sorted)].map(v => <option key={v} value={v}>{v}</option>)}
                    </select>
                </label>
            ))}
        </div>
    );
}

function PointBuy({ stats, onChange }: { stats: CharacterStats; onChange: (s: CharacterStats) => void }) {
    const spent = pointCost(stats);
    const left = POINT_BUY_BUDGET - spent;
    const step = (a: Ability, d: number) => {
        const v = stats[a] + d;
        if (v < 8 || v > 15) return;
        const next = { ...stats, [a]: v };
        if (pointCost(next) <= POINT_BUY_BUDGET) onChange(next);
    };
    return (
        <div>
            <div className={cx('text-sm mb-2', left < 0 ? 'text-red-300' : 'text-dim')}>Points left: <b className="text-ink">{left}</b> of {POINT_BUY_BUDGET}</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {ABILITIES.map(a => (
                    <div key={a.key} className="p-2.5 rounded-xl border border-line bg-surface2">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase tracking-wider text-dim font-semibold">{a.label}</span>
                            <ModLabel score={stats[a.key]} />
                        </div>
                        <div className="flex items-center justify-between mt-1">
                            <button type="button" aria-label={`Lower ${a.label}`} onClick={() => step(a.key, -1)} disabled={stats[a.key] <= 8}
                                className="w-9 h-9 rounded-lg bg-bg border border-line text-lg text-ink disabled:opacity-30">−</button>
                            <span className="text-xl font-bold text-ink">{stats[a.key]}</span>
                            <button type="button" aria-label={`Raise ${a.label}`} onClick={() => step(a.key, 1)} disabled={stats[a.key] >= 15}
                                className="w-9 h-9 rounded-lg bg-bg border border-line text-lg text-ink disabled:opacity-30">+</button>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function AbilityPicker({ className, stats, onChange, method, onMethod, rolled, onRoll }: {
    className: string;
    stats: CharacterStats;
    onChange: (s: CharacterStats) => void;
    method: Method;
    onMethod: (m: Method) => void;
    rolled: { total: number; dice: number[] }[] | null;
    onRoll: (r: { total: number; dice: number[] }[]) => void;
}) {
    const priority = suggestStats(className) as CharacterStats;
    const order = (Object.keys(priority) as Ability[]).sort((a, b) => priority[b] - priority[a]);
    const methods: { id: Method; label: string; hint: string }[] = [
        { id: 'standard', label: 'Standard', hint: '15, 14, 13, 12, 10, 8' },
        { id: 'pointbuy', label: 'Point buy', hint: '27 points, 8–15' },
        { id: 'roll', label: 'Roll', hint: '4d6, drop lowest' },
    ];
    const pick = (m: Method) => {
        onMethod(m);
        if (m === 'standard') onChange(suggestStats(className));
        if (m === 'pointbuy') onChange({ str: 8, dex: 8, con: 8, int: 8, wis: 8, cha: 8 });
        if (m === 'roll') {
            const r = rolled ?? rollScores();
            onRoll(r);
            onChange(suggestStats(className, r.map(x => x.total)));
        }
    };
    return (
        <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
                {methods.map(m => (
                    <button key={m.id} type="button" onClick={() => pick(m.id)}
                        className={cx('px-2 py-2.5 rounded-xl border text-left transition-colors', method === m.id ? 'bg-sky-500/15 border-sky-400/50' : 'bg-surface2 border-line hover:border-dim/50')}>
                        <div className="text-sm font-medium text-ink">{m.label}</div>
                        <div className="text-[10px] text-dim">{m.hint}</div>
                    </button>
                ))}
            </div>

            {method === 'roll' && rolled && (
                <div className="flex items-center gap-2 flex-wrap">
                    {rolled.map((r, i) => (
                        <span key={i} className="px-2 py-1 rounded-lg bg-surface2 border border-line text-xs" title={`Rolled ${r.dice.join(', ')}`}>
                            <b className="text-ink">{r.total}</b> <span className="text-dim">({r.dice.join(' ')})</span>
                        </span>
                    ))}
                    <Button size="sm" tone="amber" onClick={() => { const r = rollScores(); onRoll(r); onChange(suggestStats(className, r.map(x => x.total))); }}>
                        <IconDice size={13} /> Reroll
                    </Button>
                </div>
            )}

            {method === 'pointbuy'
                ? <PointBuy stats={stats} onChange={onChange} />
                : <AssignPool stats={stats} pool={method === 'roll' && rolled ? rolled.map(r => r.total) : STANDARD_ARRAY} onChange={onChange} priority={order} />}

            {method !== 'pointbuy' && (
                <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] text-dim">Gold borders: what a {className || 'character'} needs most. Pick a score to swap it with another ability.</p>
                    <Button size="sm" tone="ghost" onClick={() => onChange(suggestStats(className, method === 'roll' && rolled ? rolled.map(r => r.total) : STANDARD_ARRAY))}>Suggest</Button>
                </div>
            )}
        </div>
    );
}

/** Free-form score editor (1–30) for adjusting an existing character. */
export function AbilityEditor({ stats, onChange }: { stats: CharacterStats; onChange: (s: CharacterStats) => void }) {
    const [draft, setDraft] = useState<Record<Ability, string>>(() =>
        Object.fromEntries(ABILITIES.map(a => [a.key, String(stats[a.key])])) as Record<Ability, string>);
    return (
        <div className="grid grid-cols-3 gap-2">
            {ABILITIES.map(a => (
                <label key={a.key} className="flex flex-col items-center p-2 rounded-xl bg-surface2 border border-line">
                    <span className="text-[10px] uppercase tracking-wider text-dim font-semibold">{a.abbr}</span>
                    <input inputMode="numeric" value={draft[a.key]}
                        onChange={e => {
                            const v = e.target.value.replace(/\D/g, '').slice(0, 2);
                            setDraft(d => ({ ...d, [a.key]: v }));
                            const n = Number(v);
                            if (n >= 1 && n <= 30) onChange({ ...stats, [a.key]: n });
                        }}
                        className="w-14 text-center bg-bg border border-line rounded-lg py-1 text-lg font-bold text-ink" />
                    <ModLabel score={stats[a.key]} />
                </label>
            ))}
        </div>
    );
}
