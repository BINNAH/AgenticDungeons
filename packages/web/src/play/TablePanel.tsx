/**
 * The combat panel: where you are, the fight (turn order, enemies), and the
 * party (HP, AC, dying, who plays whom). A sidebar on wide screens, a
 * bottom sheet on phones, with a compact strip that's always visible.
 */
import { useState, type ReactNode } from 'react';
import { IconBot, IconChevronDown, IconDoor, IconMap, IconPin, IconShield, IconSkull, IconSword, IconUsers } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { Avatar, Badge, cx, HpBar, SectionTitle } from '../components/ui';
import type { CombatantEntry, DyingState, Enemy, PartyMember, PlayerInfo, PortraitInfo } from '../lib/types';
import { myCharacterIds, usePlay } from '../store/play';
import { findEntityPortrait } from './cast';
import { LocationPicture } from './LocationPicture';

export const hpOf = (c: PartyMember) => ({ hp: c.hp_current ?? c.hp_max ?? 0, max: c.hp_max ?? 0 });

function Card({ children, className }: { children: ReactNode; className?: string }) {
    return <section className={cx('rounded-2xl bg-surface border border-line p-3.5', className)}>{children}</section>;
}

// ── Scene ────────────────────────────────────────────────────────────

const LOCATION_ICONS: Record<string, string> = { town: '🏘️', wilderness: '🌲', dungeon: '🕳️', building: '🏛️' };

function SceneCard() {
    const scene = usePlay(s => s.scene);
    const campaignName = usePlay(s => s.campaignName);
    const picture = usePlay(s => (s.scene ? s.pictures[s.scene.location.name] : undefined));
    const portraits = usePlay(s => s.portraits);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);
    if (!scene) {
        return (
            <Card>
                <SectionTitle>Where you are</SectionTitle>
                <div className="flex items-center gap-2 text-sm text-dim"><IconMap size={15} /> {campaignName || 'Freeform adventure'}: the DM sets the scene.</div>
            </Card>
        );
    }
    const talkingPortrait = scene.talkingTo ? findEntityPortrait(scene.talkingTo, portraits) : null;
    return (
        <Card>
            {picture && <LocationPicture name={scene.location.name} url={picture} className="mb-3 anim-fade-in" />}
            <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1">{scene.adventure}</div>
            <div className="flex items-center gap-2">
                <span className="text-lg" aria-hidden>{LOCATION_ICONS[scene.location.type] ?? '📍'}</span>
                <h2 className="font-display text-xl text-gold leading-tight">{scene.location.name}</h2>
                <Badge className="ml-auto">{scene.location.type}</Badge>
            </div>
            {scene.talkingTo && (
                <div className="mt-2 flex items-center gap-2 text-xs text-violet-200 bg-violet-500/10 border border-violet-500/20 rounded-lg px-2.5 py-1.5">
                    {talkingPortrait ? (
                        <button type="button" onClick={() => setLightbox({ key: scene.talkingTo!, label: scene.talkingTo!, url: talkingPortrait })}
                            className="shrink-0 cursor-zoom-in" aria-label={`View ${scene.talkingTo}'s portrait`}>
                            <Avatar name={scene.talkingTo} url={talkingPortrait} size="xs" tone="dm" />
                        </button>
                    ) : <span aria-hidden>💬</span>}
                    <span className="truncate">Talking with {scene.talkingTo}</span>
                </div>
            )}
            {scene.npcs.length > 0 && (
                <div className="mt-3">
                    <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1.5">Here</div>
                    <div className="flex flex-wrap gap-1.5">
                        {scene.npcs.map(n => {
                            const url = n.portraitUrl ?? findEntityPortrait(n.name, portraits);
                            const role = n.role.replace(/_/g, ' ');
                            return url ? (
                                <button key={n.id} type="button"
                                    onClick={() => setLightbox({ key: n.id, label: `${n.name} · ${role}`, url })}
                                    className={cx(
                                        'inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-lg border text-xs transition-colors cursor-zoom-in',
                                        n.hostile
                                            ? 'bg-red-500/10 hover:bg-red-500/15 border-red-500/30 hover:border-red-400/50'
                                            : 'bg-surface2 hover:bg-raised border-transparent hover:border-gold/30',
                                    )}>
                                    <Avatar name={n.name} url={url} size="sm" tone={n.hostile ? 'npc' : 'dm'} />
                                    <span className={n.hostile ? 'text-red-200' : 'text-ink'}>{n.name}</span>
                                    <span className={n.hostile ? 'text-red-300/80' : 'text-dim'}>· {n.hostile ? 'hostile' : role}</span>
                                </button>
                            ) : (
                                <span key={n.id} className={cx(
                                    'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border',
                                    n.hostile ? 'bg-red-500/10 border-red-500/30' : 'bg-surface2 border-transparent',
                                )}>
                                    <span className={n.hostile ? 'text-red-200' : 'text-ink'}>{n.name}</span>
                                    <span className={n.hostile ? 'text-red-300/80' : 'text-dim'}>· {n.hostile ? 'hostile' : role}</span>
                                </span>
                            );
                        })}
                    </div>
                </div>
            )}
            {scene.exits.length > 0 && (
                <div className="mt-3">
                    <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1.5">Exits</div>
                    <div className="flex flex-wrap gap-1.5">
                        {scene.exits.map(e => (
                            <span key={e.id} className={cx('inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs border', e.visited ? 'border-line text-dim' : 'border-gold/30 text-gold/90')}>
                                <IconDoor size={12} /> {e.name}{!e.visited && <span className="opacity-60">·new</span>}
                            </span>
                        ))}
                    </div>
                </div>
            )}
            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </Card>
    );
}

// ── Combat ───────────────────────────────────────────────────────────

interface Row {
    entry: CombatantEntry;
    hp: number;
    max: number;
    ac: number | null;
    portrait: string | null;
    down: boolean;
    member?: PartyMember;
    enemy?: Enemy;
}

function useCombatRows(): { rows: Row[]; round: number; current: number } | null {
    const combat = usePlay(s => s.gameState?.combat);
    const party = usePlay(s => s.party);
    const portraits = usePlay(s => s.portraits);
    if (!combat?.active) return null;
    const rows = combat.initiative.map((entry): Row => {
        if (entry.type === 'npc') {
            const enemy = combat.enemies.find(e => e.id === entry.id);
            const portrait = findEntityPortrait(entry.name, portraits, enemy?.srd_index);
            return { entry, hp: enemy?.hp ?? 0, max: enemy?.hp_max ?? 0, ac: enemy?.ac ?? null, portrait, down: (enemy?.hp ?? 0) <= 0, enemy };
        }
        const member = party.find(c => c.id === entry.id);
        const { hp, max } = member ? hpOf(member) : { hp: 0, max: 0 };
        return { entry, hp, max, ac: member?.ac ?? null, portrait: member?.portraitUrl ?? null, down: hp <= 0 || member?.died_at != null, member };
    });
    return { rows, round: combat.round, current: combat.currentTurn };
}

function CombatCard() {
    const combat = useCombatRows();
    const players = usePlay(s => s.players);
    const raging = usePlay(s => s.gameState?.raging);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);
    if (!combat) return null;
    const mine = new Set(myCharacterIds(players));
    const ragingSet = new Set(raging ?? []);
    const now = combat.rows[combat.current];
    return (
        <Card className="border-red-500/25 bg-gradient-to-b from-red-500/[0.06] to-surface">
            <SectionTitle action={<Badge tone="red">Round {combat.round}</Badge>}>
                <span className="inline-flex items-center gap-1.5 text-red-300"><IconSword size={13} /> Combat</span>
            </SectionTitle>
            {now && (
                <div className={cx('mb-3 rounded-xl px-3 py-2 text-xs border',
                    mine.has(now.entry.id) ? 'bg-sky-500/15 border-sky-400/40 text-sky-100 turn-glow' : 'bg-surface2 border-line text-dim')}>
                    {mine.has(now.entry.id)
                        ? <>Your turn: tell the DM what <b>{now.entry.name}</b> does.</>
                        : now.entry.type === 'pc'
                            ? <><b className="text-ink">{now.entry.name}</b>'s turn</>
                            : <><b className="text-ink">{now.entry.name}</b> is acting…</>}
                </div>
            )}
            <ol className="space-y-1">
                {combat.rows.map((r, i) => {
                    const active = i === combat.current;
                    const enemy = r.entry.type === 'npc';
                    return (
                        <li key={r.entry.id} className={cx(
                            'flex items-center gap-2.5 rounded-xl px-2 py-1.5 border transition-colors',
                            active ? 'bg-sky-500/10 border-sky-400/40' : 'border-transparent',
                            r.down && 'opacity-45',
                        )}>
                            <span className={cx('w-4 text-center text-[10px] font-mono', active ? 'text-sky-300' : 'text-dim')}>{active ? '▶' : r.entry.initiative}</span>
                            {r.portrait ? (
                                <button type="button" onClick={() => setLightbox({ key: r.entry.id, label: r.entry.name, url: r.portrait! })}
                                    className="shrink-0 cursor-zoom-in" aria-label={`View ${r.entry.name}'s portrait`}>
                                    <Avatar name={r.entry.name} url={r.portrait} size="sm" tone={enemy ? 'npc' : 'pc'} dead={r.down} />
                                </button>
                            ) : (
                                <Avatar name={r.entry.name} url={r.portrait} size="sm" tone={enemy ? 'npc' : 'pc'} dead={r.down} />
                            )}
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <span className={cx('text-[13px] font-medium truncate', enemy ? 'text-red-200' : 'text-ink', r.down && 'line-through')}>{r.entry.name}</span>
                                    {mine.has(r.entry.id) && <Badge tone="blue">You</Badge>}
                                    {r.entry.type === 'ally' && <Badge tone="amber">AI</Badge>}
                                    {ragingSet.has(r.entry.id) && !r.down && <Badge tone="red">🔥 Rage</Badge>}
                                    {r.down && <IconSkull size={12} className="text-dim" />}
                                </div>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <HpBar hp={r.hp} max={r.max} className="flex-1" />
                                    <span className="text-[10px] font-mono text-dim w-12 text-right">{r.hp}/{r.max}</span>
                                </div>
                            </div>
                            {r.ac != null && <span className="text-[10px] font-mono text-dim inline-flex items-center gap-0.5"><IconShield size={10} />{r.ac}</span>}
                        </li>
                    );
                })}
            </ol>
            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </Card>
    );
}

function HostilesCard() {
    const enemies = usePlay(s => s.gameState?.enemies);
    const inCombat = usePlay(s => !!s.gameState?.combat?.active);
    const portraits = usePlay(s => s.portraits);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);
    if (inCombat || !enemies?.length) return null;
    return (
        <Card className="border-red-500/20">
            <SectionTitle><span className="text-red-300">Hostiles nearby</span></SectionTitle>
            <div className="space-y-1.5">
                {enemies.map(e => {
                    const url = findEntityPortrait(e.name, portraits, e.srd_index);
                    return (
                        <div key={e.id} className="flex items-center gap-2.5">
                            {url ? (
                                <button type="button" onClick={() => setLightbox({ key: e.id, label: e.name, url })}
                                    className="shrink-0 cursor-zoom-in" aria-label={`View ${e.name}'s portrait`}>
                                    <Avatar name={e.name} url={url} size="sm" tone="npc" />
                                </button>
                            ) : (
                                <Avatar name={e.name} size="sm" tone="npc" />
                            )}
                            <span className="text-[13px] text-red-200 flex-1 truncate">{e.name}</span>
                            <HpBar hp={e.hp} max={e.hp_max} className="w-20" />
                            <span className="text-[10px] font-mono text-dim w-10 text-right">{e.hp}/{e.hp_max}</span>
                        </div>
                    );
                })}
            </div>
            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </Card>
    );
}

// ── Party ────────────────────────────────────────────────────────────

export function DeathSaves({ state }: { state: DyingState }) {
    if (state.stable) return <Badge tone="neutral">Stable</Badge>;
    return (
        <span className="inline-flex items-center gap-1" title={`${state.successes} successes, ${state.failures} failures`}>
            {[0, 1, 2].map(i => <span key={`s${i}`} className={cx('w-2 h-2 rounded-full border', i < state.successes ? 'bg-emerald-400 border-emerald-400' : 'border-emerald-400/40')} />)}
            <span className="w-0.5" />
            {[0, 1, 2].map(i => <span key={`f${i}`} className={cx('w-2 h-2 rounded-full border', i < state.failures ? 'bg-red-500 border-red-500' : 'border-red-500/40')} />)}
        </span>
    );
}

/** Who's behind a party member, in a few words. Players go by their character's name, so it's about whether they're here. */
function seatLabel(c: PartyMember, mine: boolean, holder?: PlayerInfo): string {
    if (mine) return 'You';
    if (holder?.online) return 'At the table';
    if (c.auto_combat) return 'AI ally · runs itself in combat';
    return holder ? 'Away · autopilot in combat' : 'No player · autopilot in combat';
}

function MemberCard({ c, holder, mine, dying, raging, onOpen }: {
    c: PartyMember;
    holder?: PlayerInfo;
    mine: boolean;
    dying?: DyingState;
    raging?: boolean;
    onOpen: () => void;
}) {
    const { hp, max } = hpOf(c);
    const dead = c.died_at != null;
    return (
        <div className={cx('rounded-xl border px-2.5 py-2 transition-colors', mine ? 'bg-sky-500/[0.07] border-sky-400/30' : 'bg-surface2/60 border-line')}>
            <div className="flex items-center gap-2.5">
                <button type="button" onClick={onOpen} className="relative shrink-0" aria-label={`Open ${c.name}'s sheet`}>
                    <Avatar name={c.name} url={c.portraitUrl} size="md" dead={dead || !!dying} />
                    {holder && <span className={cx('absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-surface', holder.online ? 'bg-emerald-400' : 'bg-zinc-500')} />}
                </button>
                <button type="button" onClick={onOpen} className="flex-1 min-w-0 text-left">
                    <div className="flex items-center gap-1.5">
                        <span className="text-[13px] font-semibold text-ink truncate">{c.name}</span>
                        {c.auto_combat && <Badge tone="amber"><IconBot size={10} /> AI</Badge>}
                        {raging && !dead && <Badge tone="red">🔥 Rage</Badge>}
                        {dead && <Badge tone="red">Dead</Badge>}
                    </div>
                    <div className="text-[11px] text-dim truncate">
                        {[c.race, c.class, `Lv ${c.level}`].filter(Boolean).join(' · ')}
                    </div>
                </button>
                <span className="text-[10px] font-mono text-dim inline-flex items-center gap-0.5 shrink-0"><IconShield size={11} />{c.ac ?? '—'}</span>
            </div>
            <div className="flex items-center gap-2 mt-2">
                <HpBar hp={hp} max={max} className="flex-1" height="h-2" />
                <span className="text-[11px] font-mono text-dim w-12 text-right">{hp}/{max}</span>
            </div>
            <div className="flex items-center gap-2 mt-1.5 min-h-5">
                {dying ? <span className="text-[11px] text-red-300 inline-flex items-center gap-1.5">{dying.stable ? 'Unconscious' : 'Dying'} <DeathSaves state={dying} /></span>
                    : !dead && <span className={cx('text-[11px] truncate', mine ? 'text-sky-300' : 'text-dim')}
                        title={!mine && !holder?.online && !c.auto_combat ? 'Nobody here is playing them: the engine plays their combat turns.' : undefined}>
                        {seatLabel(c, mine, holder)}
                    </span>}
            </div>
        </div>
    );
}

function PartyCard({ onOpenCharacter }: { onOpenCharacter: (id: string) => void }) {
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const dyingPCs = usePlay(s => s.gameState?.dyingPCs);
    const raging = usePlay(s => s.gameState?.raging);
    const mine = new Set(myCharacterIds(players));
    const ragingSet = new Set(raging ?? []);
    const watchers = players.filter(p => p.online && p.characterIds.length === 0).length;
    return (
        <Card>
            <SectionTitle><span className="inline-flex items-center gap-1.5"><IconUsers size={13} /> Party</span></SectionTitle>
            <div className="space-y-2">
                {party.map(c => (
                    <MemberCard key={c.id} c={c} mine={mine.has(c.id)} holder={players.find(p => p.characterIds.includes(c.id))}
                        dying={dyingPCs?.[c.id]} raging={ragingSet.has(c.id)} onOpen={() => onOpenCharacter(c.id)} />
                ))}
                {party.length === 0 && <p className="text-xs text-dim">No characters in this campaign yet.</p>}
            </div>
            {watchers > 0 && <div className="mt-3 text-[11px] text-dim">{watchers} watching</div>}
        </Card>
    );
}

export function TablePanel({ onOpenCharacter }: { onOpenCharacter: (id: string) => void }) {
    return (
        <div className="space-y-3">
            <CombatCard />
            <SceneCard />
            <HostilesCard />
            <PartyCard onOpenCharacter={onOpenCharacter} />
        </div>
    );
}

// ── Phone strip ──────────────────────────────────────────────────────

/** Always-visible summary above the chat on phones; tap to open the full panel. */
export function PhoneStrip({ onOpen }: { onOpen: () => void }) {
    const combat = useCombatRows();
    const party = usePlay(s => s.party);
    const scene = usePlay(s => s.scene);
    const dyingPCs = usePlay(s => s.gameState?.dyingPCs);
    const players = usePlay(s => s.players);
    const hostiles = usePlay(s => s.gameState?.enemies.filter(e => e.hp > 0).length ?? 0);
    const mine = new Set(myCharacterIds(players));

    return (
        <button type="button" onClick={onOpen}
            className={cx('w-full flex items-center gap-2 px-3 py-2 border-b text-left',
                combat ? 'bg-red-500/[0.07] border-red-500/25' : 'bg-surface/70 border-line')}>
            {combat ? (
                <>
                    <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-bold text-red-300 uppercase"><IconSword size={12} />R{combat.round}</span>
                    <div className="flex-1 min-w-0 flex gap-1.5 overflow-x-auto no-scrollbar">
                        {combat.rows.map((r, i) => (
                            <span key={r.entry.id} className={cx(
                                'shrink-0 flex flex-col items-center gap-0.5 px-1 py-0.5 rounded-lg border',
                                i === combat.current ? 'border-sky-400/60 bg-sky-500/15' : 'border-transparent',
                                r.down && 'opacity-40',
                            )}>
                                <Avatar name={r.entry.name} url={r.portrait} size="sm" tone={r.entry.type === 'npc' ? 'npc' : 'pc'} dead={r.down}
                                    className={mine.has(r.entry.id) ? 'ring-2 ring-sky-400/60' : undefined} />
                                <HpBar hp={r.hp} max={r.max} className="w-7" height="h-1" />
                            </span>
                        ))}
                    </div>
                </>
            ) : (
                <>
                    <span className="shrink-0 inline-flex items-center gap-1 text-xs text-gold min-w-0 max-w-[45%]">
                        <IconPin size={13} /><span className="truncate font-display">{scene?.location.name ?? 'Party'}</span>
                    </span>
                    {hostiles > 0 && <Badge tone="red" className="shrink-0">{hostiles} hostile{hostiles === 1 ? '' : 's'}</Badge>}
                    <div className="flex-1 min-w-0 flex gap-2 justify-end overflow-hidden">
                        {party.map(c => {
                            const { hp, max } = hpOf(c);
                            return (
                                <span key={c.id} className="shrink-0 flex flex-col items-center gap-0.5">
                                    <Avatar name={c.name} url={c.portraitUrl} size="sm" dead={c.died_at != null || !!dyingPCs?.[c.id]}
                                        className={mine.has(c.id) ? 'ring-2 ring-sky-400/60' : undefined} />
                                    <HpBar hp={hp} max={max} className="w-7" height="h-1" />
                                </span>
                            );
                        })}
                    </div>
                </>
            )}
            <IconChevronDown size={16} className="text-dim shrink-0" />
        </button>
    );
}
