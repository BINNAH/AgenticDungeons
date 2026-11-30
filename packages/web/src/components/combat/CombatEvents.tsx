/**
 * Combat events as a short, timed reveal: "Combat begins", initiative
 * rolls, turn order, attacks with dice, damage with HP bars, heals, saves,
 * death saves, and how the fight ended.
 *
 * Live cards play once (dice pop up when dice mode is "full"); cards from
 * history show everything at once with a Play button to watch them again.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { playSfx, type SoundName } from '../../audio/sfx';
import type { CombatEvent } from '../../lib/types';
import { useSettings } from '../../store/settings';
import { IconPlay, IconRefresh, IconSkull, IconSword } from '../icons';
import { Avatar, cx, HpBar } from '../ui';
import { DiceRollModal } from './DiceRollModal';
import { InlineDie } from './DiceAnimation';
import {
    attackRoll, damageRoll, deathSaveRoll, healRoll, initiativeRoll, saveRoll, type DiceRoll,
} from './rolls';

type Ev<T extends CombatEvent['type']> = Extract<CombatEvent, { type: T }>;
type Side = 'pc' | 'npc' | 'ally';

/** Who's who: portraits and which side a name is on, plus which characters are this player's. */
export interface CombatCast {
    portrait(name: string): string | null;
    side(name: string): Side;
    isMine(name: string): boolean;
}

interface Step {
    /** Pause before this step (ms) when animating without the dice pop-up. */
    delay: number;
    sound?: SoundName;
    /** A roll to dramatize before showing this step (dice mode "full"). */
    roll?: DiceRoll;
    /** Someone's HP after this step (damage, healing). */
    hp?: { name: string; hp: number };
    render: (animate: boolean) => ReactNode;
}

export function hasCombatEvents(events: CombatEvent[]): boolean {
    return events.some(e => e.type !== 'text');
}

// ── Pieces ───────────────────────────────────────────────────────────

function Name({ name, cast, size = 'sm' }: { name: string; cast: CombatCast; size?: 'sm' | 'md' }) {
    const side = cast.side(name);
    return (
        <span className="inline-flex items-center gap-1.5 min-w-0">
            <Avatar name={name} url={cast.portrait(name)} size={size} tone={side === 'npc' ? 'npc' : 'pc'} />
            <span className={cx('font-semibold truncate', side === 'npc' ? 'text-red-200' : 'text-sky-100')}>{name}</span>
        </span>
    );
}

function Banner({ tone, children, sub }: { tone: 'red' | 'green' | 'blue' | 'dim'; children: ReactNode; sub?: ReactNode }) {
    const t = {
        red: 'bg-red-500/15 border-red-500/30 text-red-300',
        green: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300',
        blue: 'bg-sky-500/10 border-sky-500/25 text-sky-300',
        dim: 'bg-surface2 border-line text-dim',
    }[tone];
    return (
        <div className="text-center py-1.5">
            <div className={cx('inline-flex flex-col items-center gap-0.5 px-4 py-2 rounded-xl border', t)}>
                <span className="text-xs font-bold uppercase tracking-wider inline-flex items-center gap-2">{children}</span>
                {sub && <span className="text-[11px] opacity-75">{sub}</span>}
            </div>
        </div>
    );
}

function StatusBlock({ party, enemies }: { party?: Ev<'party_status'>['members']; enemies?: Ev<'enemy_status'>['enemies'] }) {
    const col = (title: string, tone: string, list: { name: string; hp: number; hp_max: number }[]) => (
        <div className="space-y-1 min-w-0">
            <div className={cx('text-[9px] uppercase tracking-wider font-semibold', tone)}>{title}</div>
            {list.map((m, i) => (
                <div key={i} className="flex items-center gap-1.5 text-[10px]">
                    <span className="text-dim truncate w-16 shrink-0">{m.name}</span>
                    <HpBar hp={m.hp} max={m.hp_max} className="flex-1 min-w-[32px]" />
                    <span className="font-mono text-dim shrink-0">{m.hp}/{m.hp_max}</span>
                </div>
            ))}
        </div>
    );
    return (
        <div className="grid grid-cols-2 gap-3 py-1">
            {party?.length ? col('Party', 'text-sky-400/80', party) : <div />}
            {enemies?.length ? col('Enemies', 'text-red-400/80', enemies) : <div />}
        </div>
    );
}

function Line({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cx('flex items-center gap-x-2 gap-y-1 flex-wrap text-xs py-0.5', className)}>{children}</div>;
}

function Mod({ n }: { n: number }) {
    return <span className="text-[10px] text-dim font-mono">{n >= 0 ? `+${n}` : n}</span>;
}

function Pill({ tone, children }: { tone: 'gold' | 'good' | 'bad' | 'dim' | 'violet'; children: ReactNode }) {
    const t = {
        gold: 'bg-yellow-500/25 text-yellow-300', good: 'bg-emerald-500/20 text-emerald-300', bad: 'bg-red-500/20 text-red-300',
        dim: 'bg-surface2 text-dim', violet: 'bg-violet-500/20 text-violet-300',
    }[tone];
    return <span className={cx('px-1.5 py-0.5 rounded text-[10px] font-bold uppercase', t)}>{children}</span>;
}

function DeathPips({ successes = 0, failures = 0 }: { successes?: number; failures?: number }) {
    return (
        <span className="inline-flex items-center gap-1" title={`${successes} successes, ${failures} failures`}>
            {[0, 1, 2].map(i => <span key={`s${i}`} className={cx('w-2 h-2 rounded-full border', i < successes ? 'bg-emerald-400 border-emerald-400' : 'border-emerald-400/40')} />)}
            <span className="w-1" />
            {[0, 1, 2].map(i => <span key={`f${i}`} className={cx('w-2 h-2 rounded-full border', i < failures ? 'bg-red-500 border-red-500' : 'border-red-500/40')} />)}
        </span>
    );
}

// ── Steps ────────────────────────────────────────────────────────────

/** Turn events into ordered reveal steps (the same order the dice pop up in). */
function buildSteps(events: CombatEvent[], cast: CombatCast): Step[] {
    const steps: Step[] = [];
    let party: Ev<'party_status'>['members'] | undefined;
    let enemies: Ev<'enemy_status'>['enemies'] | undefined;
    let initiative: Ev<'initiative'>['entries'] | undefined;
    const actions: CombatEvent[] = [];
    for (const e of events) {
        if (e.type === 'party_status') party = e.members;
        else if (e.type === 'enemy_status') enemies = e.enemies;
        else if (e.type === 'initiative') initiative = e.entries;
        else actions.push(e);
    }
    const sideOf = (name: string): Side => initiative?.find(i => i.name === name)?.characterType ?? cast.side(name);

    const start = actions.find((e): e is Ev<'combat_start'> => e.type === 'combat_start');
    if (start) {
        steps.push({
            delay: 600, sound: 'combatStart',
            render: () => <Banner tone="red" sub={`Round ${start.round}`}><IconSword size={14} /> Combat begins</Banner>,
        });
    }
    if (party || enemies) steps.push({ delay: 900, render: () => <StatusBlock party={party} enemies={enemies} /> });

    if (initiative) {
        const entries = initiative;
        const ordered = [...entries.filter(e => e.characterType !== 'npc'), ...entries.filter(e => e.characterType === 'npc')];
        for (const e of ordered) {
            steps.push({
                delay: 900, roll: initiativeRoll(e),
                render: animate => (
                    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-surface border border-line text-xs">
                        <Name name={e.name} cast={cast} size="md" />
                        <span className="flex-1" />
                        <span className="text-[10px] text-dim uppercase tracking-wider">Init</span>
                        <InlineDie value={e.roll} delay={animate ? 500 : 0} />
                        <Mod n={e.modifier} />
                        <span className="text-sm font-bold text-ink w-6 text-right">{e.total}</span>
                    </div>
                ),
            });
        }
        const sorted = [...entries].sort((a, b) => b.total - a.total);
        steps.push({
            delay: 1000,
            render: () => (
                <div className="flex items-center gap-x-1.5 gap-y-1 flex-wrap px-2.5 py-1.5 rounded-lg bg-surface2 border border-line text-xs">
                    <span className="text-[10px] text-dim uppercase tracking-wider font-semibold mr-1">Turn order</span>
                    {sorted.map((e, i) => (
                        <span key={i} className="inline-flex items-center gap-1">
                            {i > 0 && <span className="text-dim">›</span>}
                            <span className={e.characterType === 'npc' ? 'text-red-300' : 'text-sky-300'}>{e.name}</span>
                            <span className="text-[9px] text-dim">({e.total})</span>
                        </span>
                    ))}
                </div>
            ),
        });
    }

    let prevAction: CombatEvent | undefined;
    for (const e of actions) {
        switch (e.type) {
            case 'attack': {
                const side = sideOf(e.attacker);
                steps.push({
                    delay: 1300, roll: attackRoll(e, side), sound: e.crit ? 'crit' : e.hit ? 'hit' : 'miss',
                    render: animate => (
                        <Line>
                            <Name name={e.attacker} cast={cast} />
                            <span className={e.spell ? 'text-violet-300' : 'text-dim'}>{e.spell ? `casts ${e.spell} at` : 'attacks'}</span>
                            <Name name={e.target} cast={cast} />
                            <span className="inline-flex items-center gap-1.5">
                                <InlineDie value={e.roll} delay={animate ? 700 : 0} />
                                <span className="text-[10px] text-dim font-mono">{e.modifier >= 0 ? '+' : ''}{e.modifier} = {e.total} vs AC {e.ac}</span>
                                {e.hit
                                    ? <Pill tone={e.crit ? 'gold' : 'good'}>{e.crit ? 'Crit!' : 'Hit'}</Pill>
                                    : <Pill tone={e.fumble ? 'bad' : 'dim'}>{e.fumble ? 'Nat 1' : 'Miss'}</Pill>}
                            </span>
                        </Line>
                    ),
                });
                break;
            }
            case 'damage': {
                const preceded = (prevAction?.type === 'attack' && prevAction.hit && prevAction.target === e.target)
                    || (prevAction?.type === 'save' && prevAction.target === e.target);
                steps.push({
                    delay: 1000, roll: damageRoll(e, sideOf(e.attacker)), sound: e.killed ? 'slain' : !preceded ? 'hit' : undefined, hp: { name: e.target, hp: e.hp },
                    render: animate => (
                        <div className={cx(preceded ? 'pl-4 py-0.5 rounded' : 'py-0.5 rounded', animate && 'hit-flash')}>
                            {!preceded && (
                                <Line>
                                    <Name name={e.attacker} cast={cast} />
                                    <span className={e.spell ? 'text-violet-300' : 'text-dim'}>{e.spell ? `casts ${e.spell} at` : 'hits'}</span>
                                    <Name name={e.target} cast={cast} />
                                </Line>
                            )}
                            <div className={preceded ? undefined : 'pl-4'}>
                                <Line>
                                    <span className="text-red-400 font-bold">−{e.amount}</span>
                                    <span className="text-dim">to</span>
                                    <Name name={e.target} cast={cast} />
                                    {e.subRolls && e.subRolls.length > 1 && (
                                        <span className="text-[10px] text-dim font-mono">({e.subRolls.map(r => r.total).join(' + ')})</span>
                                    )}
                                    {e.killed && <Pill tone="bad">Slain</Pill>}
                                </Line>
                                <div className="flex items-center gap-2 mt-0.5">
                                    <HpBar hp={e.hp} max={e.hp_max} from={animate ? e.hp + e.amount : undefined} className="flex-1 max-w-56" />
                                    <span className="text-[10px] font-mono text-dim">{e.hp}/{e.hp_max}</span>
                                </div>
                            </div>
                        </div>
                    ),
                });
                break;
            }
            case 'heal': {
                steps.push({
                    delay: 1000, roll: healRoll(e, sideOf(e.caster)), sound: 'heal', hp: { name: e.target, hp: e.hp },
                    render: animate => (
                        <div className="pl-4 py-0.5">
                            <Line>
                                <Name name={e.caster} cast={cast} />
                                <span className="text-dim">heals</span>
                                <Name name={e.target} cast={cast} />
                                <span className="text-emerald-400 font-bold">+{e.amount}</span>
                                <span className="text-[10px] text-dim font-mono">({e.formula})</span>
                            </Line>
                            <div className="flex items-center gap-2 mt-0.5">
                                <HpBar hp={e.hp} max={e.hp_max} from={animate ? Math.max(0, e.hp - e.amount) : undefined} className="flex-1 max-w-56" />
                                <span className="text-[10px] font-mono text-dim">{e.hp}/{e.hp_max}</span>
                            </div>
                        </div>
                    ),
                });
                break;
            }
            case 'save': {
                steps.push({
                    delay: 1000, roll: saveRoll(e, sideOf(e.target)), sound: e.saved ? 'miss' : 'hit',
                    render: animate => (
                        <Line>
                            <Name name={e.target} cast={cast} />
                            <span className="text-dim">{e.ability.toUpperCase()} save</span>
                            <InlineDie value={e.roll} delay={animate ? 600 : 0} />
                            <span className="text-[10px] text-dim font-mono">{e.modifier >= 0 ? '+' : ''}{e.modifier} = {e.total} vs DC {e.dc}</span>
                            <Pill tone={e.saved ? 'good' : 'bad'}>{e.saved ? 'Saved' : 'Failed'}</Pill>
                        </Line>
                    ),
                });
                break;
            }
            case 'death_save': {
                const roll = e.roll;
                steps.push({
                    delay: 1000,
                    roll: roll !== undefined ? deathSaveRoll({ ...e, roll }) : undefined,
                    sound: e.result === 'nat_20_revive' ? 'victory' : e.result === 'success' ? undefined : 'slain',
                    render: animate => (
                        <Line className="px-2.5 py-1.5 rounded-lg bg-zinc-500/10 border border-zinc-500/20">
                            <IconSkull size={14} className="text-zinc-400" />
                            <Name name={e.name} cast={cast} />
                            <span className="text-dim">death save</span>
                            {roll !== undefined && <InlineDie value={roll} delay={animate ? 600 : 0} />}
                            <Pill tone={e.result === 'nat_20_revive' ? 'gold' : e.result === 'success' ? 'good' : 'bad'}>
                                {e.result === 'nat_20_revive' ? 'Nat 20, revived!' : e.result === 'success' ? 'Success' : e.result === 'nat_1_fail' ? 'Nat 1: two fails' : 'Fail'}
                            </Pill>
                            {e.successes !== undefined && <DeathPips successes={e.successes} failures={e.failures} />}
                        </Line>
                    ),
                });
                break;
            }
            case 'dying_start':
                steps.push({ delay: 900, sound: 'slain', render: () => <Banner tone="red" sub="Death saves on each of their turns">{e.name} falls unconscious</Banner> });
                break;
            case 'dying_end':
                steps.push({ delay: 900, sound: 'heal', render: () => <Banner tone="green">{e.name} is back up{e.reason === 'nat_20' ? ' (natural 20!)' : ''}</Banner> });
                break;
            case 'dying_stable':
                steps.push({ delay: 800, render: () => <Banner tone="dim">{e.name} is stable</Banner> });
                break;
            case 'character_died':
                steps.push({
                    delay: 1400, sound: 'defeat',
                    render: () => <Banner tone="red" sub={e.reason === 'massive_damage' ? 'Massive damage' : undefined}><IconSkull size={14} /> {e.name} has died</Banner>,
                });
                break;
            case 'round':
                steps.push({ delay: 800, render: () => <div className="text-center text-[10px] uppercase tracking-[0.2em] text-dim font-semibold py-1">Round {e.number}</div> });
                break;
            case 'turn_prompt':
                if (e.characterType === 'pc') {
                    steps.push({
                        delay: 900, sound: cast.isMine(e.name) ? 'turn' : undefined,
                        render: () => (
                            <div className="text-center py-1">
                                <span className={cx('inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium',
                                    cast.isMine(e.name) ? 'bg-sky-500/15 border-sky-400/40 text-sky-200 turn-glow' : 'bg-sky-500/10 border-sky-500/20 text-sky-300')}>
                                    <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
                                    {cast.isMine(e.name) ? `Your turn: ${e.name}` : `${e.name}'s turn`}
                                </span>
                            </div>
                        ),
                    });
                }
                break;
            case 'combat_end':
                steps.push({
                    delay: 1400, sound: e.reason === 'victory' ? 'victory' : 'defeat',
                    render: () => e.reason === 'victory'
                        ? <Banner tone="green" sub={e.xp_each != null ? `+${e.xp_each} XP each (${e.survivors} survivor${e.survivors === 1 ? '' : 's'})` : undefined}>Victory!</Banner>
                        : <Banner tone="red">Total party kill</Banner>,
                });
                break;
        }
        if (e.type !== 'text') prevAction = e;
    }
    return steps;
}

// ── The card ─────────────────────────────────────────────────────────

export function CombatEvents({ events, cast, animate, onFinished, onHp }: {
    events: CombatEvent[];
    cast: CombatCast;
    /** Play the reveal (a live card at the front of the queue). */
    animate: boolean;
    onFinished?: () => void;
    /** Someone's HP changed on screen during the live reveal (not a replay), so the rest of the page can follow. */
    onHp?: (name: string, hp: number) => void;
}) {
    const steps = useMemo(() => buildSteps(events, cast), [events, cast]);
    const dice = useSettings(s => s.dice);
    const autoRoll = useSettings(s => s.autoRoll);
    const [mode, setMode] = useState<'static' | 'play'>(animate && dice !== 'off' ? 'play' : 'static');
    const [shown, setShown] = useState(mode === 'play' ? 0 : steps.length);
    const [rolling, setRolling] = useState<DiceRoll | null>(null);
    const finishedRef = useRef(false);
    const onFinishedRef = useRef(onFinished);
    onFinishedRef.current = onFinished;
    const onHpRef = useRef(onHp);
    onHpRef.current = onHp;
    const reported = useRef(0);

    const finish = useCallback(() => {
        setRolling(null);
        setShown(steps.length);
        setMode('static');
        if (!finishedRef.current) {
            finishedRef.current = true;
            onFinishedRef.current?.();
        }
    }, [steps.length]);

    // Cards that start static are done immediately.
    useEffect(() => {
        if (mode === 'static' && !finishedRef.current) {
            finishedRef.current = true;
            onFinishedRef.current?.();
        }
    }, [mode]);

    // HP shown by the live reveal so far. Not on replays, nor once finished: the real state has taken over.
    useEffect(() => {
        if (mode !== 'play' || finishedRef.current) return;
        for (const step of steps.slice(reported.current, shown)) if (step.hp) onHpRef.current?.(step.hp.name, step.hp.hp);
        reported.current = Math.max(reported.current, shown);
    }, [mode, shown, steps]);

    // The reveal: before each step, pop up its roll (full dice) or wait its delay.
    useEffect(() => {
        if (mode !== 'play' || rolling) return;
        if (shown >= steps.length) { finish(); return; }
        const step = steps[shown];
        if (step.roll && dice === 'full') {
            const t = setTimeout(() => setRolling(step.roll!), shown === 0 ? 50 : 250);
            return () => clearTimeout(t);
        }
        const t = setTimeout(() => {
            if (step.sound) playSfx(step.sound);
            setShown(s => s + 1);
        }, shown === 0 ? 80 : step.delay);
        return () => clearTimeout(t);
    }, [mode, shown, steps, rolling, dice, finish]);

    const rollDone = useCallback(() => {
        const step = steps[shown];
        if (step?.sound) playSfx(step.sound);
        setRolling(null);
        setShown(s => s + 1);
    }, [steps, shown]);

    const replay = () => {
        finishedRef.current = true; // replays don't hold the chat
        setShown(0);
        setMode('play');
    };

    return (
        <div className="relative space-y-1.5">
            {mode === 'static' && (
                <button type="button" onClick={replay}
                    className="absolute -top-1 right-0 z-10 inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium text-dim hover:text-ink bg-surface2 hover:bg-raised transition-colors"
                    title={animate ? 'Replay' : 'Play the combat animation'}>
                    {animate ? <IconRefresh size={10} /> : <IconPlay size={10} />}
                    {animate ? 'Replay' : 'Play'}
                </button>
            )}
            {steps.slice(0, shown).map((step, i) => (
                <div key={i} className={mode === 'play' ? 'anim-fade-up' : undefined}>{step.render(mode === 'play')}</div>
            ))}
            {mode === 'play' && shown < steps.length && !rolling && dice !== 'full' && (
                <div className="flex items-center gap-2 text-[11px] text-dim animate-pulse py-1"><IconSword size={12} /> Resolving…</div>
            )}
            {rolling && (
                <DiceRollModal
                    roll={rolling}
                    portraitUrl={cast.portrait(rolling.who)}
                    mine={cast.isMine(rolling.who)}
                    autoRoll={autoRoll}
                    onDone={rollDone}
                    onSkip={finish}
                />
            )}
        </div>
    );
}

