/**
 * Interactive 5e level-up modal: choose average vs rolled HP, allocate Ability
 * Score Improvement points on ASI levels, optionally pick new SRD spells, and
 * preview newly unlocked features & spell slots before confirming.
 */
import { useMemo, useState } from 'react';
import {
    averageHpGainPerLevel, describeLevelGains, fixedHitDieValue, hitDieSize,
    maxSpellLevelForClass,
} from '@agentic-dungeons/engine/progression';
import { playSfx } from '../../audio/sfx';
import { api } from '../../lib/api';
import { ABILITIES, modifier, signed, type Ability } from '../../lib/rules';
import type { CharacterStats, CharacterView } from '../../lib/types';
import { attempt, useApp } from '../../store/app';
import { useSrd } from '../../store/srd';
import { Badge, Button, cx, Modal } from '../ui';

const DEFAULT_STATS: CharacterStats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };

export function LevelUpModal({ character: c, campaignId, onClose, onLeveledUp }: {
    character: CharacterView;
    campaignId?: string | null;
    onClose: () => void;
    onLeveledUp?: (updated: CharacterView) => void;
}) {
    const toast = useApp(s => s.toast);
    const srd = useSrd();

    const fromLevel = Math.max(1, c.level || 1);
    const toLevel = fromLevel + 1;
    const cls = (c.class ?? '').trim().toLowerCase();
    const baseStats = c.stats ?? DEFAULT_STATS;

    const gains = useMemo(() => describeLevelGains(c.class, fromLevel, toLevel), [c.class, fromLevel, toLevel]);
    const die = hitDieSize(c.class);
    const fixedDie = fixedHitDieValue(c.class);

    const [hpMethod, setHpMethod] = useState<'average' | 'roll'>('average');
    const [asi, setAsi] = useState<Partial<Record<Ability, number>>>({});
    const [pickedSpells, setPickedSpells] = useState<string[]>([]);
    const [pickedCantrips, setPickedCantrips] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    // ASI budget (normally 2, or less if nearly every score is already 20)
    const asiBudget = useMemo(() => {
        if (!gains.isAsi || !c.stats) return 0;
        const headroom = ABILITIES.reduce((sum, a) => sum + Math.max(0, 20 - baseStats[a.key]), 0);
        return Math.min(2, headroom);
    }, [gains.isAsi, c.stats, baseStats]);

    const asiSpent = Object.values(asi).reduce((sum, v) => sum + (v ?? 0), 0);
    const asiRemaining = asiBudget - asiSpent;

    const adjustAsi = (ability: Ability, delta: 1 | -1) => {
        setAsi(prev => {
            const cur = prev[ability] ?? 0;
            const next = cur + delta;
            if (next < 0 || next > 2) return prev;
            if (delta > 0 && (asiRemaining <= 0 || baseStats[ability] + next > 20)) return prev;
            const copy = { ...prev };
            if (next === 0) delete copy[ability];
            else copy[ability] = next;
            return copy;
        });
    };

    const oldConMod = c.stats ? modifier(baseStats.con) : 0;
    const newConMod = c.stats ? modifier(baseStats.con + (asi.con ?? 0)) : 0;
    const retroHp = Math.max(0, newConMod - oldConMod) * fromLevel;
    const avgGain = averageHpGainPerLevel(c.class, newConMod) + retroHp;

    // Available unlearned class spells in SRD up to the newly unlocked max spell level
    const maxSpellLvl = maxSpellLevelForClass(c.class, toLevel);
    const { availableSpells, availableCantrips } = useMemo(() => {
        if (!srd || !cls || maxSpellLvl === 0) return { availableSpells: [], availableCantrips: [] };
        const known = new Set(c.spell_state?.knownSpells ?? []);
        const cantrips = new Set(c.spell_state?.cantrips ?? []);
        const all = [...srd.spells.values()].filter(s => s.classes.includes(cls));
        return {
            availableSpells: all
                .filter(s => s.level > 0 && s.level <= maxSpellLvl && !known.has(s.index))
                .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name)),
            availableCantrips: all
                .filter(s => s.level === 0 && !cantrips.has(s.index))
                .sort((a, b) => a.name.localeCompare(b.name)),
        };
    }, [srd, cls, maxSpellLvl, c.spell_state]);

    const toggleSpell = (idx: string, isCantrip: boolean) => {
        const setter = isCantrip ? setPickedCantrips : setPickedSpells;
        setter(prev => (prev.includes(idx) ? prev.filter(x => x !== idx) : [...prev, idx]));
    };

    const canSubmit = !busy && (asiBudget === 0 || asiRemaining === 0);

    const submit = async () => {
        if (!canSubmit) return;
        setBusy(true);
        const res = await attempt(() => api.levelUp(c.id, {
            hp_method: hpMethod,
            ability_increases: asiSpent > 0 ? asi : undefined,
            new_spells: pickedSpells.length > 0 ? pickedSpells : undefined,
            new_cantrips: pickedCantrips.length > 0 ? pickedCantrips : undefined,
            campaign_id: campaignId ?? undefined,
        }));
        setBusy(false);
        if (!res) return;

        playSfx('victory');
        const s = res.summary;
        const hpRollNote = s.hpMethod === 'roll' && s.hpRoll != null ? ` (rolled ${s.hpRoll} on d${s.hpDie})` : '';
        toast(`${c.name} reached Level ${s.toLevel}! +${s.hpGained} HP${hpRollNote} → ${s.hpCurrent}/${s.hpMax} HP.`, 'success');
        onLeveledUp?.(res.character);
        onClose();
    };

    return (
        <Modal
            title={
                <span className="inline-flex items-center gap-2">
                    <span>Level Up · {c.name}</span>
                    <Badge tone="amber">Lv {fromLevel} → {toLevel}</Badge>
                </span>
            }
            onClose={onClose}
            wide
            footer={
                <>
                    <Button tone="ghost" onClick={onClose}>Later</Button>
                    <Button tone="amber" busy={busy} disabled={!canSubmit} onClick={submit}>
                        Level up to Lv {toLevel}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <div className="text-xs text-dim">
                    {[c.race, c.class].filter(Boolean).join(' ') || 'Adventurer'} · Hit Die d{die}
                    {gains.proficiencyChange && (
                        <> · <span className="text-emerald-300 font-semibold">Proficiency +{gains.proficiencyChange.from} → +{gains.proficiencyChange.to}</span></>
                    )}
                </div>

                {/* Hit Points choice */}
                <div>
                    <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Hit points</div>
                    <div className="grid grid-cols-2 gap-2">
                        <button
                            type="button"
                            onClick={() => setHpMethod('average')}
                            className={cx(
                                'rounded-xl border p-3 text-left transition-colors',
                                hpMethod === 'average'
                                    ? 'bg-amber-500/15 border-amber-400/60 text-ink'
                                    : 'bg-surface2 border-line text-dim hover:text-ink',
                            )}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-sm font-semibold">Take average</span>
                                <span className="text-sm font-mono font-bold text-emerald-300">+{avgGain} HP</span>
                            </div>
                            <div className="text-[11px] text-dim mt-0.5">
                                Fixed {fixedDie} {signed(newConMod)} CON{retroHp > 0 ? ` + ${retroHp} retro` : ''}
                            </div>
                        </button>
                        <button
                            type="button"
                            onClick={() => setHpMethod('roll')}
                            className={cx(
                                'rounded-xl border p-3 text-left transition-colors',
                                hpMethod === 'roll'
                                    ? 'bg-amber-500/15 border-amber-400/60 text-ink'
                                    : 'bg-surface2 border-line text-dim hover:text-ink',
                            )}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-sm font-semibold">Roll hit die</span>
                                <span className="text-sm font-mono font-bold text-amber-300">1d{die}{signed(newConMod)}</span>
                            </div>
                            <div className="text-[11px] text-dim mt-0.5">
                                Rolled by the engine (min +1{retroHp > 0 ? `, +${retroHp} retro` : ''})
                            </div>
                        </button>
                    </div>
                </div>

                {/* Ability Score Improvement */}
                {asiBudget > 0 && (
                    <div>
                        <div className="flex items-center justify-between mb-1.5">
                            <span className="text-[11px] font-semibold text-dim uppercase tracking-wider">Ability Score Improvement</span>
                            <Badge tone={asiRemaining === 0 ? 'green' : 'amber'}>
                                {asiRemaining === 0 ? 'All points allocated' : `${asiRemaining} point${asiRemaining === 1 ? '' : 's'} left`}
                            </Badge>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {ABILITIES.map(a => {
                                const base = baseStats[a.key];
                                const inc = asi[a.key] ?? 0;
                                const next = base + inc;
                                const modBefore = modifier(base);
                                const modAfter = modifier(next);
                                return (
                                    <div key={a.key} className={cx(
                                        'rounded-xl border p-2.5 flex flex-col gap-1.5',
                                        inc > 0 ? 'bg-violet-500/10 border-violet-400/45' : 'bg-surface2 border-line',
                                    )}>
                                        <div className="flex items-center justify-between">
                                            <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">{a.abbr}</span>
                                            <span className={cx('text-xs font-mono font-semibold', modAfter > modBefore ? 'text-emerald-300' : 'text-dim')}>
                                                {signed(modAfter)}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between gap-1">
                                            <button
                                                type="button"
                                                disabled={inc === 0}
                                                onClick={() => adjustAsi(a.key, -1)}
                                                aria-label={`Decrease ${a.label}`}
                                                className="w-7 h-7 rounded-lg bg-surface border border-line text-sm font-bold text-ink disabled:opacity-30 hover:bg-raised"
                                            >−</button>
                                            <span className="text-base font-bold font-mono text-ink">
                                                {next}
                                                {inc > 0 && <span className="text-[11px] text-violet-300 ml-1">+{inc}</span>}
                                            </span>
                                            <button
                                                type="button"
                                                disabled={asiRemaining === 0 || next >= 20 || inc >= 2}
                                                onClick={() => adjustAsi(a.key, 1)}
                                                aria-label={`Increase ${a.label}`}
                                                className="w-7 h-7 rounded-lg bg-surface border border-line text-sm font-bold text-ink disabled:opacity-30 hover:bg-raised"
                                            >+</button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                        {retroHp > 0 && (
                            <p className="text-[11px] text-emerald-300 mt-1.5">
                                Raising CON increases your modifier to {signed(newConMod)}, granting +{retroHp} retroactive HP from earlier levels!
                            </p>
                        )}
                    </div>
                )}

                {/* Unlocked features, scaling, and spell slots */}
                {(gains.newFeatures.length > 0 || gains.scalingNotes.length > 0 || gains.slotChanges.length > 0 || gains.proficiencyChange) && (
                    <div className="rounded-xl bg-surface2 border border-line p-3 space-y-2">
                        <div className="text-[11px] font-semibold text-dim uppercase tracking-wider">What you gain at Level {toLevel}</div>
                        {gains.proficiencyChange && (
                            <div className="text-xs text-ink">
                                <span className="font-semibold text-emerald-300">Proficiency Bonus:</span> +{gains.proficiencyChange.from} → +{gains.proficiencyChange.to}
                            </div>
                        )}
                        {gains.newFeatures.map(f => (
                            <div key={f.id} className="text-xs">
                                <span className="font-semibold text-amber-200">{f.name}:</span>{' '}
                                <span className="text-dim">{f.summary}</span>
                            </div>
                        ))}
                        {gains.scalingNotes.map((note, i) => (
                            <div key={i} className="text-xs text-ink">
                                <span className="text-violet-300 font-semibold">Upgrade:</span> {note}
                            </div>
                        ))}
                        {gains.slotChanges.length > 0 && (
                            <div className="text-xs text-ink">
                                <span className="text-sky-300 font-semibold">Spell Slots:</span>{' '}
                                {gains.slotChanges
                                    .map(sc => (sc.from === 0 ? `Lv ${sc.spellLevel}: ${sc.to} new` : `Lv ${sc.spellLevel}: ${sc.from} → ${sc.to}`))
                                    .join(' · ')}
                            </div>
                        )}
                        <div className="text-[11px] text-dim">
                            +1 Hit Die (now {toLevel}d{die} for short rests)
                        </div>
                    </div>
                )}

                {/* Optional spell learning for casters */}
                {(availableSpells.length > 0 || availableCantrips.length > 0) && (
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-dim uppercase tracking-wider">Learn new spells (optional)</span>
                            {(pickedSpells.length > 0 || pickedCantrips.length > 0) && (
                                <span className="text-[11px] text-violet-300">{pickedSpells.length + pickedCantrips.length} selected</span>
                            )}
                        </div>
                        {availableSpells.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {availableSpells.map(s => {
                                    const active = pickedSpells.includes(s.index);
                                    return (
                                        <button
                                            key={s.index}
                                            type="button"
                                            onClick={() => toggleSpell(s.index, false)}
                                            title={s.desc}
                                            className={cx(
                                                'px-2.5 py-1 rounded-lg border text-xs transition-colors',
                                                active
                                                    ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                                    : 'bg-surface2 border-line text-dim hover:text-ink',
                                            )}
                                        >
                                            {s.name} <span className="text-[10px] opacity-70">Lv {s.level}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                        {availableCantrips.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {availableCantrips.map(s => {
                                    const active = pickedCantrips.includes(s.index);
                                    return (
                                        <button
                                            key={s.index}
                                            type="button"
                                            onClick={() => toggleSpell(s.index, true)}
                                            title={s.desc}
                                            className={cx(
                                                'px-2.5 py-1 rounded-lg border text-xs transition-colors',
                                                active
                                                    ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                                                    : 'bg-surface2 border-line text-dim hover:text-ink',
                                            )}
                                        >
                                            {s.name} <span className="text-[10px] opacity-70">Cantrip</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                        <p className="text-[11px] text-dim">
                            Leave blank to automatically learn your class's newly unlocked spells when reaching a new spell tier.
                        </p>
                    </div>
                )}
            </div>
        </Modal>
    );
}
