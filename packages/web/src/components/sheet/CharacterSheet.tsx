/**
 * The full character sheet: Stats, Gear, Spells, Bio, Dice. Read-only unless
 * `editable` (then Bio and Dice can save portraits, voice, and dice styles).
 */
import { useEffect, useState } from 'react';
import {
    effectiveFightingStyle, featurePoolId, getClassFeatures, getFeatureMaxUses, getFightingStyleDef,
    isPreparedCaster, passivePerception, rageDamageBonus, saveModifier, SKILLS, skillModifier, sneakAttackDice,
    type ClassFeatureDef,
} from '@agentic-dungeons/engine/class-features';
import { xpProgress } from '@agentic-dungeons/engine/progression';
import { api } from '../../lib/api';
import { ABILITIES, modifier, proficiency, signed } from '../../lib/rules';
import type { CharacterView, DyingState, GameState, TtsVoice } from '../../lib/types';
import { attempt, useApp } from '../../store/app';
import { spellName, useSrd } from '../../store/srd';
import { IconShield, IconSkull } from '../icons';
import { Badge, Button, cx, HpBar, inputClass, SectionTitle } from '../ui';
import { LevelUpModal } from './LevelUpModal';
import { PortraitGallery, PortraitStudio, usePortraits } from './Portraits';
import { armorTip, spellTip, weaponTip } from './srdTips';
import { Tooltip } from './Tooltip';
import { DiceAppearanceSettings } from '../../dice/DiceAppearanceSettings';

export type SheetTab = 'stats' | 'gear' | 'spells' | 'bio' | 'dice';

const TABS: { id: SheetTab; label: string }[] = [
    { id: 'stats', label: 'Stats' },
    { id: 'gear', label: 'Gear' },
    { id: 'spells', label: 'Spells' },
    { id: 'bio', label: 'Bio' },
    { id: 'dice', label: 'Dice' },
];

export function CharacterSheet({ character, dying, gameState, campaignId, editable, tab: initialTab = 'stats', onChanged }: {
    character: CharacterView;
    dying?: DyingState;
    gameState?: GameState | null;
    campaignId?: string | null;
    editable?: boolean;
    tab?: SheetTab;
    onChanged?: (c: CharacterView) => void;
}) {
    const [tab, setTab] = useState<SheetTab>(initialTab);
    return (
        <div className="flex flex-col min-h-0">
            <div className="flex border-b border-line shrink-0 sticky top-0 bg-bg z-10" role="tablist">
                {TABS.map(t => (
                    <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                        className={cx('flex-1 py-2.5 text-[11px] font-semibold uppercase tracking-wider transition-colors border-b-2',
                            tab === t.id ? 'text-accent border-accent' : 'text-dim border-transparent hover:text-ink')}>
                        {t.label}
                    </button>
                ))}
            </div>
            <div className="p-4">
                {tab === 'stats' && <StatsTab c={character} dying={dying} gameState={gameState} campaignId={campaignId} onChanged={onChanged} />}
                {tab === 'gear' && <GearTab c={character} />}
                {tab === 'spells' && <SpellsTab c={character} />}
                {tab === 'bio' && <BioTab c={character} editable={editable} onChanged={onChanged} />}
                {tab === 'dice' && (
                    <div style={{ ['--dice-sticky-top' as string]: '37px', ['--dice-sticky-bg' as string]: 'var(--color-bg)' }}>
                        <DiceAppearanceSettings key={character.id} character={character} editable={editable} onChanged={onChanged} />
                    </div>
                )}
            </div>
        </div>
    );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
    return (
        <div className="flex flex-col items-center justify-center p-2 rounded-xl bg-surface2 border border-line min-w-0">
            <span className="text-[9px] uppercase tracking-wider text-dim font-semibold">{label}</span>
            <span className="text-xl font-bold text-ink leading-tight">{value}</span>
            {sub}
        </div>
    );
}

function featureSummary(f: ClassFeatureDef, level: number): string {
    if (f.id === 'rage') {
        return `+${rageDamageBonus(level)} melee STR damage, half physical damage taken, and advantage on STR checks & saves.`;
    }
    if (f.id === 'sneak_attack') {
        return `Once per turn, add +${sneakAttackDice(level)}d6 damage to a finesse or ranged weapon hit with advantage or an ally fighting alongside you.`;
    }
    return f.summary;
}

function featureCostLabel(f: ClassFeatureDef): string {
    if (f.kind === 'passive') return 'Passive';
    switch (f.actionCost) {
        case 'bonus': return 'Bonus action';
        case 'action': return 'Action';
        case 'reaction': return 'Reaction';
        case 'out_of_combat': return 'Out of combat';
        default: return 'Free';
    }
}

function StatsTab({ c, dying, gameState, campaignId, onChanged }: {
    c: CharacterView;
    dying?: DyingState;
    gameState?: GameState | null;
    campaignId?: string | null;
    onChanged?: (c: CharacterView) => void;
}) {
    const [leveling, setLeveling] = useState(false);
    const hp = c.hp_current ?? c.hp_max ?? 0;
    const max = c.hp_max ?? 0;
    const dead = c.died_at != null;
    const raging = !!gameState?.raging?.includes(c.id);
    const inCombat = !!gameState?.combat?.active;
    const level = c.level || 1;
    const xp = xpProgress(level, c.xp ?? 0);
    const features = getClassFeatures(c.class, level);
    const usedMap = gameState?.featureUses?.[c.id] ?? {};
    const skills = c.stats ? SKILLS.map(sk => ({ sk, ...skillModifier(c.class, level, c.stats!, sk) })) : [];
    const profCount = skills.filter(s => s.proficient).length;
    const pp = c.stats ? passivePerception(c.class, level, c.stats) : null;
    const conditions = gameState?.conditions?.[c.id] ?? [];
    const concentration = gameState?.concentration?.[c.id];
    const activeEffects = gameState?.activeEffects?.[c.id] ?? [];
    const fightingStyle = getFightingStyleDef(effectiveFightingStyle(c.class, c.fighting_style));

    // Compute live effective AC if active effects modify AC
    const baseAc = c.ac ?? null;
    let effectiveAc = baseAc;
    if (baseAc != null && activeEffects.length > 0) {
        let ac = baseAc;
        const hasArmor = !!c.inventory?.equipped?.armor;
        const hasShield = !!c.inventory?.equipped?.shield;
        if (!hasArmor && c.stats) {
            const dexMod = modifier(c.stats.dex);
            for (const eff of activeEffects) {
                if (eff.acBase != null) ac = Math.max(ac, eff.acBase + dexMod + (hasShield ? 2 : 0));
            }
        }
        for (const eff of activeEffects) {
            if (eff.acBonus) ac += eff.acBonus;
        }
        effectiveAc = ac;
    }

    return (
        <div className="space-y-4">
            <div className="flex items-center gap-3">
                {c.portraitUrl
                    ? <img src={c.portraitUrl} alt={c.name} className={cx('w-20 h-20 rounded-xl object-cover border-2 border-line', dead && 'grayscale')} />
                    : <div className="w-20 h-20 rounded-xl bg-surface2 border border-line flex items-center justify-center text-3xl font-display text-dim">{c.name.charAt(0)}</div>}
                <div className="min-w-0">
                    <h2 className="font-display text-xl text-ink truncate">{c.name}</h2>
                    <div className="text-xs text-dim">{[c.gender, c.race, c.class, `Level ${c.level}`].filter(Boolean).join(' · ')}</div>
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {dead && <Badge tone="red"><IconSkull size={10} /> Dead</Badge>}
                        {dying && !dead && <Badge tone="red">{dying.stable ? 'Unconscious, stable' : `Dying: ${dying.successes}✓ ${dying.failures}✗`}</Badge>}
                        {raging && !dead && <Badge tone="red">🔥 Raging</Badge>}
                        {concentration && !dead && <Badge tone="violet">✦ Conc: {concentration.spellName}</Badge>}
                        {conditions.map(cond => (
                            <Badge key={cond.condition} tone={cond.condition === 'invisible' || cond.condition === 'hidden' ? 'blue' : 'amber'}>
                                {cond.condition}
                            </Badge>
                        ))}
                        {activeEffects.filter(e => e.spell !== concentration?.spell).map(eff => (
                            <Badge key={eff.id} tone="blue">{eff.spellName}</Badge>
                        ))}
                        {xp.canLevelUp && !dead && <Badge tone="amber">★ Level {level + 1} Ready</Badge>}
                    </div>
                </div>
            </div>

            <div className="flex items-stretch gap-2">
                <div className="flex-1 p-2.5 rounded-xl bg-surface2 border border-line">
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[9px] uppercase tracking-wider text-dim font-semibold">Hit points</span>
                        <span className="text-sm font-mono font-bold text-ink">{hp} / {max}</span>
                    </div>
                    <HpBar hp={hp} max={max} height="h-2.5" />
                </div>
                <Stat
                    label="AC"
                    value={<span className="inline-flex items-center gap-1"><IconShield size={14} className="text-dim" />{effectiveAc ?? '—'}</span>}
                    sub={effectiveAc != null && baseAc != null && effectiveAc !== baseAc ? <span className="text-[9px] text-sky-300">base {baseAc}</span> : undefined}
                />
                <Stat label="Prof" value={signed(proficiency(c.level))} />
            </div>

            <div className={cx(
                'p-2.5 rounded-xl border',
                xp.canLevelUp && !dead ? 'bg-amber-500/10 border-amber-400/40' : 'bg-surface2 border-line',
            )}>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-[9px] uppercase tracking-wider text-dim font-semibold">Experience</span>
                    <span className="text-xs font-mono text-ink">
                        {xp.nextThreshold != null
                            ? <>{xp.current.toLocaleString()} <span className="text-dim">/ {xp.nextThreshold.toLocaleString()} XP</span></>
                            : <>{xp.current.toLocaleString()} XP <span className="text-dim">· Max level</span></>}
                    </span>
                </div>
                <div className="h-2 rounded-full bg-surface overflow-hidden">
                    <div
                        className={cx('h-full rounded-full transition-[width] duration-700', xp.canLevelUp && !dead ? 'bg-amber-400' : 'bg-violet-400/80')}
                        style={{ width: `${xp.pct}%` }}
                    />
                </div>
                {xp.canLevelUp && !dead && (
                    <div className="flex items-center justify-between gap-2 mt-2">
                        <span className="text-[11px] text-amber-200/90">
                            {inCombat ? 'Finish combat to level up.' : `Ready to advance to Level ${level + 1}!`}
                        </span>
                        <Button tone="amber" size="sm" disabled={inCombat} onClick={() => setLeveling(true)}>
                            Level up to Lv {level + 1}
                        </Button>
                    </div>
                )}
            </div>

            {leveling && (
                <LevelUpModal
                    character={c}
                    campaignId={campaignId}
                    onClose={() => setLeveling(false)}
                    onLeveledUp={onChanged}
                />
            )}

            {c.stats ? (
                <>
                    <div>
                        <SectionTitle>Ability scores</SectionTitle>
                        <div className="grid grid-cols-3 gap-2">
                            {ABILITIES.map(a => {
                                const score = c.stats![a.key];
                                const mod = modifier(score);
                                return (
                                    <div key={a.key} className="flex flex-col items-center p-2 rounded-xl bg-surface2 border border-line">
                                        <span className="text-[9px] uppercase tracking-wider text-dim font-semibold">{a.abbr}</span>
                                        <span className="text-xl font-bold text-ink">{score}</span>
                                        <span className={cx('text-xs font-mono font-semibold', mod >= 0 ? 'text-emerald-400' : 'text-red-400')}>{signed(mod)}</span>
                                        <span className="text-[9px] text-dim mt-0.5">{a.label}</span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {features.length > 0 && (
                        <div>
                            <SectionTitle>Class features</SectionTitle>
                            <div className="space-y-2">
                                {features.map(f => {
                                    const maxUses = getFeatureMaxUses(f, level);
                                    const pool = featurePoolId(f.id);
                                    const used = usedMap[pool] ?? usedMap[f.id] ?? 0;
                                    const left = maxUses != null ? Math.max(0, maxUses - used) : null;
                                    const active = f.id === 'rage' && raging;
                                    const desc = f.id === 'fighting_style' && fightingStyle
                                        ? `${fightingStyle.name}: ${fightingStyle.summary}`
                                        : featureSummary(f, level);
                                    return (
                                        <div key={f.id} className={cx(
                                            'rounded-xl border px-3 py-2.5 space-y-1',
                                            active ? 'bg-red-500/10 border-red-500/35' : 'bg-surface2 border-line',
                                        )}>
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="text-sm font-semibold text-ink">{f.name}</span>
                                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface border border-line text-dim">{featureCostLabel(f)}</span>
                                                {active && <Badge tone="red">Active</Badge>}
                                                {maxUses != null && left != null && (
                                                    <span className="ml-auto inline-flex items-center gap-1.5">
                                                        <span className="inline-flex gap-1" title={`${left}/${maxUses} uses remaining (${f.recharge === 'short' ? 'short or long rest' : 'long rest'})`}>
                                                            {Array.from({ length: maxUses }, (_, i) => (
                                                                <span key={i} className={cx(
                                                                    'w-2.5 h-2.5 rounded-full border',
                                                                    i < left
                                                                        ? (f.id === 'rage' ? 'bg-red-400 border-red-300' : 'bg-amber-400 border-amber-300')
                                                                        : 'border-dim/40',
                                                                )} />
                                                            ))}
                                                        </span>
                                                        <span className="text-[10px] font-mono text-dim">{left}/{maxUses}</span>
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-dim leading-snug">{desc}</p>
                                            {f.recharge && (
                                                <div className="text-[10px] text-dim/75">
                                                    Recharges on {f.recharge === 'short' ? 'short or long rest' : 'long rest'}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    <div>
                        <SectionTitle>Saving throws</SectionTitle>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                            {ABILITIES.map(a => {
                                const save = saveModifier(c.class, level, c.stats!, a.key);
                                return (
                                    <div key={a.key} className={cx(
                                        'flex flex-col items-center py-1.5 px-1 rounded-xl border',
                                        save.proficient ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-surface2 border-line',
                                    )}>
                                        <span className="inline-flex items-center gap-1 text-[9px] uppercase tracking-wider font-semibold text-dim">
                                            <span className={cx('w-1.5 h-1.5 rounded-full', save.proficient ? 'bg-emerald-400' : 'border border-dim/40')} />
                                            {a.abbr}
                                        </span>
                                        <span className={cx('text-xs font-mono font-semibold mt-0.5', save.proficient ? 'text-emerald-300' : 'text-ink/80')}>
                                            {signed(save.total)}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div>
                        <SectionTitle action={
                            <span className="text-[10px] font-normal normal-case text-dim">
                                {[pp != null && `Passive Perception ${pp}`, profCount > 0 && `${profCount} proficient`].filter(Boolean).join(' · ')}
                            </span>
                        }>
                            Skills
                        </SectionTitle>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                            {skills.map(({ sk, total, proficient, expertise }) => (
                                <div key={sk.key} className={cx(
                                    'flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs',
                                    expertise
                                        ? 'bg-amber-500/10 border-amber-500/25'
                                        : proficient
                                            ? 'bg-emerald-500/[0.08] border-emerald-500/20'
                                            : 'bg-surface/60 border-line/60',
                                )}>
                                    <span
                                        title={expertise ? 'Expertise (double proficiency)' : proficient ? 'Proficient' : 'Not proficient'}
                                        className={cx(
                                            'w-2 h-2 rounded-full shrink-0',
                                            expertise
                                                ? 'bg-amber-400 ring-2 ring-amber-400/40'
                                                : proficient
                                                    ? 'bg-emerald-400'
                                                    : 'border border-dim/40',
                                        )}
                                    />
                                    <span className={cx('truncate', proficient ? 'text-ink font-medium' : 'text-dim')}>
                                        {sk.name}
                                    </span>
                                    {expertise && <span className="text-[9px] uppercase tracking-wider font-semibold text-amber-300 shrink-0">2×</span>}
                                    <span className="text-[9px] font-mono uppercase text-dim/70 ml-auto shrink-0">{sk.ability}</span>
                                    <span className={cx(
                                        'font-mono font-semibold w-7 text-right shrink-0',
                                        expertise ? 'text-amber-300' : proficient ? 'text-emerald-300' : 'text-dim',
                                    )}>
                                        {signed(total)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                </>
            ) : <p className="text-sm text-dim italic">No ability scores set.</p>}
        </div>
    );
}

function GearTab({ c }: { c: CharacterView }) {
    const srd = useSrd();
    const inv = c.inventory;
    if (!inv) return <p className="text-sm text-dim italic">No equipment yet.</p>;
    const { weapon, armor, shield } = inv.equipped;
    const named = (index: string) => inv.items.find(i => i.index === index)?.name ?? index;
    const rest = inv.items.filter(i =>
        !(i.type === 'weapon' && i.index === weapon) && !(i.type === 'armor' && i.index === armor) && !(i.type === 'shield' && shield));
    const tipFor = (item: { index: string; type: string }) => {
        if (item.type === 'weapon') { const w = srd?.weapons.get(item.index); return w ? weaponTip(w) : null; }
        if (item.type === 'armor') { const a = srd?.armor.get(item.index); return a ? armorTip(a) : null; }
        return null;
    };
    const slot = (icon: string, label: string, tip: React.ReactNode | null, hover: string) => (
        <Tooltip content={tip}>
            <div className={cx('flex items-center gap-2.5 px-3 py-2 rounded-xl bg-surface2 border border-line transition-colors', hover)}>
                <span className="text-base">{icon}</span>
                <span className="text-sm font-medium text-ink truncate">{label}</span>
            </div>
        </Tooltip>
    );
    return (
        <div className="space-y-4">
            <div>
                <SectionTitle>Equipped</SectionTitle>
                <div className="space-y-1.5">
                    {weapon && slot('⚔️', named(weapon), srd?.weapons.get(weapon) ? weaponTip(srd.weapons.get(weapon)!) : null, 'hover:border-orange-500/30')}
                    {armor && slot('🛡️', named(armor), srd?.armor.get(armor) ? armorTip(srd.armor.get(armor)!) : null, 'hover:border-sky-500/30')}
                    {shield && slot('🛡️', 'Shield (+2 AC)', null, '')}
                    {!weapon && !armor && !shield && <p className="text-xs text-dim italic">Nothing equipped.</p>}
                </div>
            </div>
            <div>
                <SectionTitle>Pack</SectionTitle>
                {rest.length ? (
                    <div className="space-y-1">
                        {rest.map((item, i) => (
                            <Tooltip key={i} content={tipFor(item)}>
                                <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-surface border border-line text-sm hover:border-dim/40 transition-colors">
                                    <span className="text-ink truncate">{item.name}</span>
                                    {item.quantity > 1 && <span className="text-dim text-xs ml-2">×{item.quantity}</span>}
                                </div>
                            </Tooltip>
                        ))}
                    </div>
                ) : <p className="text-xs text-dim italic">Empty.</p>}
            </div>
            <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/20">
                <span>🪙</span><span className="text-sm font-medium text-amber-300">{inv.gold} gp</span>
            </div>
        </div>
    );
}

function SpellsTab({ c }: { c: CharacterView }) {
    const srd = useSrd();
    const ss = c.spell_state;
    if (!ss) return <p className="text-sm text-dim italic">{c.name} doesn't cast spells{c.class && /paladin|ranger/i.test(c.class) && c.level < 2 ? ' yet (from level 2)' : ''}.</p>;
    const tip = (index: string) => { const s = srd?.spells.get(index); return s ? spellTip(s) : null; };
    const preparedCaster = isPreparedCaster(c.class);
    const prepared = ss.preparedSpells.length ? ss.preparedSpells : ss.knownSpells;
    const preparedSet = new Set(prepared);
    const unprepared = preparedCaster ? ss.knownSpells.filter(idx => !preparedSet.has(idx)) : [];
    const preparedHeading = preparedCaster ? 'Prepared spells' : 'Known spells';
    const unpreparedHeading = (c.class ?? '').toLowerCase() === 'wizard' ? 'Spellbook (unprepared)' : 'Available (unprepared)';
    return (
        <div className="space-y-4">
            {Object.keys(ss.slots).length > 0 && (
                <div>
                    <SectionTitle>Spell slots</SectionTitle>
                    <div className="space-y-2">
                        {Object.entries(ss.slots).map(([level, slot]) => {
                            const left = slot.max - slot.used;
                            return (
                                <div key={level} className="flex items-center gap-2.5">
                                    <span className="text-xs text-dim w-12 shrink-0">Level {level}</span>
                                    <div className="flex gap-1">
                                        {Array.from({ length: slot.max }, (_, i) => (
                                            <span key={i} className={cx('w-4.5 h-4.5 rounded-full border-2', i < left ? 'bg-sky-500 border-sky-400' : 'border-line')} />
                                        ))}
                                    </div>
                                    <span className="text-xs text-dim ml-auto">{left}/{slot.max}</span>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
            {ss.cantrips.length > 0 && (
                <div>
                    <SectionTitle>Cantrips</SectionTitle>
                    <div className="flex flex-wrap gap-1.5">
                        {ss.cantrips.map(idx => (
                            <Tooltip key={idx} content={tip(idx)} className="inline-block">
                                <span className="inline-block px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/25 hover:border-emerald-400/50 text-xs text-emerald-300 font-medium">{spellName(idx, srd)}</span>
                            </Tooltip>
                        ))}
                    </div>
                </div>
            )}
            {prepared.length > 0 && (
                <div>
                    <SectionTitle>{preparedHeading}</SectionTitle>
                    <div className="space-y-1">
                        {prepared.map(idx => (
                            <Tooltip key={idx} content={tip(idx)}>
                                <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-sky-500/10 border border-sky-500/20 hover:border-sky-400/40 text-sm text-sky-200 font-medium">
                                    <span>{spellName(idx, srd)}</span>
                                    {srd?.spells.get(idx) && <span className="text-[10px] text-dim">Lv {srd.spells.get(idx)!.level}</span>}
                                </div>
                            </Tooltip>
                        ))}
                    </div>
                </div>
            )}
            {unprepared.length > 0 && (
                <div>
                    <SectionTitle>{unpreparedHeading}</SectionTitle>
                    <div className="space-y-1">
                        {unprepared.map(idx => (
                            <Tooltip key={idx} content={tip(idx)}>
                                <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-surface2/70 border border-line/70 hover:border-dim/50 text-sm text-dim">
                                    <span>{spellName(idx, srd)}</span>
                                    {srd?.spells.get(idx) && <span className="text-[10px] text-dim/70">Lv {srd.spells.get(idx)!.level}</span>}
                                </div>
                            </Tooltip>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

export function VoicePicker({ c, onChanged }: { c: CharacterView; onChanged?: (c: CharacterView) => void }) {
    const tts = useApp(s => s.status?.tts);
    const [voices, setVoices] = useState<TtsVoice[]>([]);
    const [value, setValue] = useState(c.voice_id ?? '');
    useEffect(() => { if (tts?.enabled) api.voices().then(r => setVoices(r.voices)).catch(() => {}); }, [tts?.enabled]);
    useEffect(() => setValue(c.voice_id ?? ''), [c.voice_id]);
    if (!tts?.enabled) return null;
    return (
        <label className="block">
            <span className="block text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Voice</span>
            <select value={value} className={inputClass}
                onChange={async e => {
                    setValue(e.target.value);
                    const updated = await attempt(() => api.setVoice(c.id, e.target.value || null));
                    if (updated) onChanged?.(updated);
                }}>
                <option value="">Default</option>
                {voices.map(v => <option key={v.id} value={v.id}>{v.name}{v.accent ? ` (${v.accent})` : ''}</option>)}
            </select>
            <span className="block text-[11px] text-dim mt-1">Used for this character’s spoken dialogue. Choose dialogue-only or whole-message playback in the session’s device settings.</span>
        </label>
    );
}

function BioTab({ c, editable, onChanged }: { c: CharacterView; editable?: boolean; onChanged?: (c: CharacterView) => void }) {
    const portraits = usePortraits(c.id);
    return (
        <div className="space-y-5">
            <PortraitGallery character={c} portraits={portraits} />
            {editable ? <PortraitStudio character={c} onSaved={onChanged} /> : c.appearance && (
                <div>
                    <SectionTitle>Appearance</SectionTitle>
                    <p className="text-sm text-ink/90 leading-relaxed whitespace-pre-wrap">{c.appearance}</p>
                </div>
            )}
            {editable && <VoicePicker c={c} onChanged={onChanged} />}
            <div>
                <SectionTitle>Backstory</SectionTitle>
                {c.backstory
                    ? <p className="text-sm text-ink/90 leading-relaxed whitespace-pre-wrap">{c.backstory}</p>
                    : <p className="text-sm text-dim italic">No backstory written yet.</p>}
            </div>
        </div>
    );
}
