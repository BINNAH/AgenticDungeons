/** Battles panel: live combat status, completed encounter log with one-click replays, and encountered foes. */
import { useMemo, useState } from 'react';
import { IconPlay, IconShield, IconSkull, IconSparkle, IconSword } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { Avatar, Badge, Button, cx, HpBar, SectionTitle } from '../components/ui';
import type { PortraitInfo } from '../lib/types';
import { usePlay } from '../store/play';
import { findEntityPortrait } from './cast';
import type { Encounter } from './encounters';

export interface EncounterEnemySummary {
    name: string;
    ac?: number;
    hpMax?: number;
    defeated: boolean;
}

export interface EncounterSummary {
    title: string;
    rounds: number;
    reason: 'victory' | 'tpk';
    xpTotal: number;
    xpEach?: number;
    crits: number;
    fumbles: number;
    defeatedCount: number;
    topDamager: { name: string; damage: number } | null;
    enemies: EncounterEnemySummary[];
    openingToolKey: string | null;
    toolKeys: string[];
}

function baseFoeName(name: string): string {
    return name.trim().replace(/\s+\d+$/, '');
}

function formatEncounterTitle(enemyNames: string[]): string {
    if (enemyNames.length === 0) return 'Skirmish';
    const counts = new Map<string, number>();
    for (const raw of enemyNames) {
        const base = baseFoeName(raw) || raw;
        counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    const parts = [...counts.entries()].map(([name, count]) => (count > 1 ? `${count}× ${name}` : name));
    if (parts.length <= 2) return parts.join(' & ');
    return `${parts.slice(0, 2).join(', ')} +${parts.length - 2} more`;
}

export function summarizeEncounter(encounter: Encounter): EncounterSummary {
    const enemyMap = new Map<string, EncounterEnemySummary>();
    const partyNames = new Set<string>();
    const damageByAttacker = new Map<string, number>();

    let rounds = 1;
    let crits = 0;
    let fumbles = 0;

    for (const ev of encounter.events) {
        switch (ev.type) {
            case 'combat_start':
                if (ev.round > rounds) rounds = ev.round;
                break;
            case 'round':
                if (ev.number > rounds) rounds = ev.number;
                break;
            case 'initiative':
                for (const entry of ev.entries) {
                    if (entry.characterType === 'npc') {
                        if (!enemyMap.has(entry.name)) {
                            enemyMap.set(entry.name, { name: entry.name, defeated: false });
                        }
                    } else {
                        partyNames.add(entry.name);
                    }
                }
                break;
            case 'party_status':
                for (const m of ev.members) partyNames.add(m.name);
                break;
            case 'enemy_status':
                for (const e of ev.enemies) {
                    const prev = enemyMap.get(e.name);
                    enemyMap.set(e.name, {
                        name: e.name,
                        ac: e.ac ?? prev?.ac,
                        hpMax: e.hp_max ?? prev?.hpMax,
                        defeated: prev?.defeated || e.hp <= 0,
                    });
                }
                break;
            case 'attack':
                if (ev.crit) crits++;
                if (ev.fumble) fumbles++;
                break;
            case 'damage': {
                const targetEnemy = enemyMap.get(ev.target);
                if (targetEnemy) {
                    if (ev.killed || ev.hp <= 0) targetEnemy.defeated = true;
                    if (!targetEnemy.hpMax && ev.hp_max) targetEnemy.hpMax = ev.hp_max;
                }
                if (partyNames.has(ev.attacker) || (targetEnemy && !enemyMap.has(ev.attacker))) {
                    damageByAttacker.set(ev.attacker, (damageByAttacker.get(ev.attacker) ?? 0) + ev.amount);
                }
                break;
            }
        }
    }

    const enemies = [...enemyMap.values()];
    const defeatedCount = encounter.outcome.reason === 'victory'
        ? Math.max(enemies.filter(e => e.defeated).length, enemies.length)
        : enemies.filter(e => e.defeated).length;

    let topDamager: { name: string; damage: number } | null = null;
    for (const [name, damage] of damageByAttacker) {
        if (!topDamager || damage > topDamager.damage) topDamager = { name, damage };
    }

    const toolKeys = encounter.items
        .filter((item): item is Extract<typeof item, { kind: 'tool' }> => item.kind === 'tool')
        .map(item => item.key);

    return {
        title: formatEncounterTitle(enemies.map(e => e.name)),
        rounds,
        reason: encounter.outcome.reason,
        xpTotal: encounter.outcome.xp_total ?? 0,
        xpEach: encounter.outcome.xp_each,
        crits,
        fumbles,
        defeatedCount,
        topDamager,
        enemies,
        openingToolKey: toolKeys[0] ?? null,
        toolKeys,
    };
}

export function BattlesPanel({ encounters, onOpenEncounter, onOpenLiveBattle }: {
    encounters: readonly Encounter[];
    onOpenEncounter?: (encounter: Encounter) => void;
    onOpenLiveBattle?: () => void;
}) {
    const combat = usePlay(s => s.gameState?.combat);
    const portraits = usePlay(s => s.portraits);
    const arenaBackgrounds = usePlay(s => s.arenaBackgrounds);
    const combatPictures = usePlay(s => s.combatPictures);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);

    const activeEnemies = combat?.active ? combat.enemies.filter(e => e.hp > 0) : [];
    const inCombat = !!combat?.active;

    const summarized = useMemo(
        () => encounters.map((encounter, index) => ({
            encounter,
            number: index + 1,
            summary: summarizeEncounter(encounter),
        })),
        [encounters],
    );

    const totals = useMemo(() => {
        let victories = 0;
        let foesDefeated = 0;
        let xpEarned = 0;
        let crits = 0;
        for (const { summary } of summarized) {
            if (summary.reason === 'victory') victories++;
            foesDefeated += summary.defeatedCount;
            xpEarned += summary.xpTotal;
            crits += summary.crits;
        }
        return { victories, foesDefeated, xpEarned, crits };
    }, [summarized]);

    const bestiary = useMemo(() => {
        const byKind = new Map<string, { name: string; count: number; ac?: number; portraitUrl?: string }>();
        const record = (rawName: string, ac?: number, srdIndex?: string) => {
            const name = baseFoeName(rawName) || rawName;
            const key = name.toLowerCase();
            const existing = byKind.get(key);
            const url = existing?.portraitUrl
                ?? findEntityPortrait(rawName, portraits, srdIndex)
                ?? findEntityPortrait(name, portraits, srdIndex)
                ?? undefined;
            if (existing) {
                existing.count += 1;
                if (existing.ac == null && ac != null) existing.ac = ac;
                if (!existing.portraitUrl && url) existing.portraitUrl = url;
            } else {
                byKind.set(key, { name, count: 1, ac, portraitUrl: url });
            }
        };
        for (const { summary } of summarized) {
            for (const enemy of summary.enemies) record(enemy.name, enemy.ac);
        }
        for (const enemy of activeEnemies) {
            record(enemy.name, enemy.ac, enemy.srd_index);
        }
        return [...byKind.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }, [summarized, activeEnemies, portraits]);

    const findPreviewUrl = (summary: EncounterSummary): string | null => {
        for (const pic of Object.values(combatPictures)) {
            if (pic.status === 'ready' && pic.url && summary.toolKeys.includes(pic.toolCallId)) {
                return pic.url;
            }
        }
        if (summary.openingToolKey) {
            const bg = arenaBackgrounds[summary.openingToolKey];
            if (bg?.status === 'ready' && bg.url) return bg.url;
        }
        return null;
    };

    return (
        <div className="space-y-4">
            {/* Live combat banner */}
            {inCombat && (
                <section className="rounded-2xl bg-red-950/25 border border-red-500/35 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse shrink-0" aria-hidden="true" />
                            <h3 className="font-display text-base text-red-200 leading-tight">Battle in Progress</h3>
                        </div>
                        <Badge tone="red">Round {combat?.round ?? 1}</Badge>
                    </div>

                    {activeEnemies.length > 0 && (
                        <div className="space-y-1.5">
                            {activeEnemies.map(e => {
                                const url = findEntityPortrait(e.name, portraits, e.srd_index);
                                return (
                                    <div key={e.id} className="flex items-center gap-2">
                                        <Avatar name={e.name} url={url} size="sm" tone="npc" />
                                        <span className="text-xs text-red-100 flex-1 truncate">{e.name}</span>
                                        <HpBar hp={e.hp} max={e.hp_max} className="w-20" />
                                        <span className="text-[10px] font-mono text-dim w-10 text-right">{e.hp}/{e.hp_max}</span>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {onOpenLiveBattle && (
                        <Button size="sm" tone="red" className="w-full" onClick={onOpenLiveBattle}>
                            <IconSword size={14} /> Watch live battle
                        </Button>
                    )}
                </section>
            )}

            {/* Empty state */}
            {!inCombat && summarized.length === 0 && (
                <div className="rounded-2xl bg-surface border border-line px-4 py-6 text-center space-y-2">
                    <div className="w-10 h-10 mx-auto rounded-full bg-surface2 border border-line flex items-center justify-center text-dim">
                        <IconSword size={18} />
                    </div>
                    <h3 className="font-display text-base text-ink">No battles yet</h3>
                    <p className="text-xs text-dim leading-relaxed max-w-xs mx-auto">
                        Once blades are drawn, every skirmish is recorded here with stats, encountered foes, and full battle replays.
                    </p>
                </div>
            )}

            {/* Session Combat Totals */}
            {summarized.length > 0 && (
                <section className="grid grid-cols-3 gap-2" aria-label="Session combat totals">
                    <div className="rounded-xl bg-surface border border-line px-2.5 py-2 text-center">
                        <div className="text-base font-display text-gold">{totals.victories}</div>
                        <div className="text-[10px] uppercase tracking-wider text-dim">Victories</div>
                    </div>
                    <div className="rounded-xl bg-surface border border-line px-2.5 py-2 text-center">
                        <div className="text-base font-display text-ink">{totals.foesDefeated}</div>
                        <div className="text-[10px] uppercase tracking-wider text-dim">Foes felled</div>
                    </div>
                    <div className="rounded-xl bg-surface border border-line px-2.5 py-2 text-center">
                        <div className="text-base font-display text-emerald-300">
                            {totals.xpEarned > 0 ? `+${totals.xpEarned}` : totals.crits}
                        </div>
                        <div className="text-[10px] uppercase tracking-wider text-dim">
                            {totals.xpEarned > 0 ? 'XP earned' : 'Crit hits'}
                        </div>
                    </div>
                </section>
            )}

            {/* Completed Encounters */}
            {summarized.length > 0 && (
                <section className="space-y-2.5">
                    <SectionTitle>
                        <span className="inline-flex items-center gap-1.5">
                            <IconSword size={13} /> Past Battles ({summarized.length})
                        </span>
                    </SectionTitle>
                    <div className="space-y-2.5">
                        {[...summarized].reverse().map(({ encounter, number, summary }) => {
                            const preview = findPreviewUrl(summary);
                            return (
                                <article key={encounter.key} className="rounded-2xl bg-surface border border-line overflow-hidden">
                                    {preview && (
                                        <div className="relative h-20 w-full overflow-hidden border-b border-line/70">
                                            <img src={preview} alt="" className="w-full h-full object-cover opacity-80" />
                                            <div className="absolute inset-0 bg-gradient-to-t from-[#18181d] via-transparent to-transparent" />
                                        </div>
                                    )}
                                    <div className="p-3.5 space-y-2.5">
                                        <div className="flex items-start gap-2">
                                            <div className="min-w-0 flex-1">
                                                <div className="text-[10px] uppercase tracking-wider text-dim font-semibold">
                                                    Battle #{number} · {summary.rounds} {summary.rounds === 1 ? 'round' : 'rounds'}
                                                </div>
                                                <h3 className="font-display text-[17px] text-gold leading-snug truncate">
                                                    {summary.title}
                                                </h3>
                                            </div>
                                            <Badge tone={summary.reason === 'victory' ? 'green' : 'red'} className="shrink-0 mt-0.5">
                                                {summary.reason === 'victory' ? 'Victory' : 'Defeat'}
                                            </Badge>
                                        </div>

                                        {/* Highlights */}
                                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                                            {summary.xpTotal > 0 && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/10 border border-amber-400/25 text-amber-200">
                                                    <IconSparkle size={10} /> +{summary.xpTotal} XP
                                                </span>
                                            )}
                                            {summary.topDamager && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface2 text-ink/90">
                                                    Top striker: <strong className="font-medium text-ink">{summary.topDamager.name}</strong> ({summary.topDamager.damage} dmg)
                                                </span>
                                            )}
                                            {summary.crits > 0 && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-400/25 text-emerald-300">
                                                    {summary.crits} {summary.crits === 1 ? 'Crit' : 'Crits'}
                                                </span>
                                            )}
                                        </div>

                                        {/* Enemy chips */}
                                        {summary.enemies.length > 0 && (
                                            <div className="flex flex-wrap gap-1.5">
                                                {summary.enemies.slice(0, 6).map(enemy => {
                                                    const url = findEntityPortrait(enemy.name, portraits);
                                                    return (
                                                        <span key={enemy.name} className={cx(
                                                            'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-surface2/80 text-[11px] text-dim',
                                                            url && 'pl-1',
                                                        )}>
                                                            {url && <Avatar name={enemy.name} url={url} size="sm" tone="npc" />}
                                                            <span className={enemy.defeated ? 'line-through opacity-75' : 'text-ink/90'}>{enemy.name}</span>
                                                        </span>
                                                    );
                                                })}
                                                {summary.enemies.length > 6 && (
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-surface2/60 text-[11px] text-dim">
                                                        +{summary.enemies.length - 6} more
                                                    </span>
                                                )}
                                            </div>
                                        )}

                                        {onOpenEncounter && (
                                            <button
                                                type="button"
                                                onClick={() => onOpenEncounter(encounter)}
                                                className="combat-replay-button w-full"
                                            >
                                                <IconPlay size={12} /> Watch replay
                                            </button>
                                        )}
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* Mini Bestiary of Encountered Foes */}
            {bestiary.length > 0 && (
                <section className="space-y-2">
                    <SectionTitle>
                        <span className="inline-flex items-center gap-1.5">
                            <IconSkull size={13} /> Encountered Foes ({bestiary.length})
                        </span>
                    </SectionTitle>
                    <div className="rounded-2xl bg-surface border border-line divide-y divide-line/60 overflow-hidden">
                        {bestiary.map(foe => (
                            <div key={foe.name} className="flex items-center gap-2.5 px-3 py-2">
                                {foe.portraitUrl ? (
                                    <button type="button" onClick={() => setLightbox({ key: foe.name, label: foe.name, url: foe.portraitUrl! })}
                                        className="shrink-0 cursor-zoom-in" aria-label={`View ${foe.name}'s portrait`}>
                                        <Avatar name={foe.name} url={foe.portraitUrl} size="sm" tone="npc" />
                                    </button>
                                ) : (
                                    <Avatar name={foe.name} size="sm" tone="npc" />
                                )}
                                <span className="text-xs font-medium text-ink flex-1 truncate">{foe.name}</span>
                                {foe.ac != null && (
                                    <span className="text-[10px] font-mono text-dim inline-flex items-center gap-0.5">
                                        <IconShield size={10} /> {foe.ac}
                                    </span>
                                )}
                                <Badge tone="neutral">×{foe.count}</Badge>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </div>
    );
}
