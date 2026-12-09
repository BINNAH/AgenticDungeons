/** A fixed battle formation. The event cursor moves; the combatants do not. */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { playSfx, type SoundName } from '../../audio/sfx';
import { clearThrow, dismissDice, presentDice, promptForTool, recordedThrowForTool, throwForTool, useDiceTray } from '../../dice/presentation';
import { combatDiceRolls } from '../../dice/rolls';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { api } from '../../lib/api';
import type { CombatEvent, NarrationClip } from '../../lib/types';
import { browserPlayer, usePlay } from '../../store/play';
import { useSettings } from '../../store/settings';
import { IconArrowLeft, IconBook, IconChat, IconPlay, IconSword } from '../icons';
import { Avatar, cx, HpBar } from '../ui';
import type { BattleUnitBubble } from '../../play/battle-chat';
import { BattleDiceOverlay, BattleDieBadge, type BattleRollActor, type BattleRollMatchup } from './BattleDiceOverlay';
import { combatLogRows } from './combat-log';
import { afterInitiative, applyBattleEvents, battleBeats, battleTiming, emptyBattle, eventText, prepareBattle, revealedBattleEvents, settleBattle, type BattleBeat, type BattlePhase, type BattleState, type Fighter, type Side } from './battle';
import { InitiativeBoard } from './InitiativeBoard';
import type { InitiativeControls } from './InitiativeRoll';
import { ArenaBackdrop } from './ArenaBackdrop';
import './battle.css';

export interface CombatCast {
    portrait(name: string): string | null;
    side(name: string): Side;
    isMine(name: string): boolean;
}
export const hasCombatEvents = (events: CombatEvent[]) => events.some(e => e.type !== 'text');

export function CombatLog({ events }: { events: CombatEvent[] }) {
    const rows = useMemo(() => combatLogRows(events), [events]);
    return (
        <div className="battle-log">
            <h2>Combat log</h2>
            <p className="battle-log-hint">Actions & outcomes · Select an action for roll details</p>
            {!rows.length && <p className="battle-log-empty">The first action will appear here once it resolves.</p>}
            <ol>
                {rows.map(row => <li key={row.key} className={row.kind === 'round' ? 'battle-log-round' : 'battle-log-row'}>
                    {row.kind === 'round' ? <span>{row.action}</span> : <details className="battle-log-action">
                        <summary>
                            <span className="battle-log-description"><strong>{row.actor}</strong>{row.actor && ' '}{row.action}{row.target && <> <strong>{row.target}</strong></>}</span>
                            {row.result && <span className={`battle-log-result is-${row.tone ?? 'muted'}`}>{row.result}</span>}
                            {row.roll && <span className="battle-log-roll">{row.roll}</span>}
                            <span className="battle-log-expand" aria-hidden="true">⌄</span>
                        </summary>
                        <div className="battle-log-details">{row.details.map((line, i) => <p key={i}>{line}</p>)}</div>
                    </details>}
                </li>)}
            </ol>
        </div>
    );
}

function soundFor(e: CombatEvent, cast: CombatCast): SoundName | undefined {
    switch (e.type) {
        case 'combat_start': return 'combatStart';
        case 'attack': return e.crit ? 'crit' : e.hit ? 'hit' : 'miss';
        case 'damage': return e.killed ? 'slain' : undefined;
        case 'heal': case 'dying_end': return 'heal';
        case 'miss': return 'miss';
        case 'character_died': return 'defeat';
        case 'turn_prompt': return cast.isMine(e.name) ? 'turn' : undefined;
        case 'combat_end': return e.reason === 'victory' ? 'victory' : 'defeat';
    }
}
type Feedback = { label: string; value?: string; die?: number; total?: number; tone?: 'good' | 'bad' | 'gold'; appearance?: DiceAppearance };
function feedback(e: CombatEvent | undefined, name: string, landed: boolean): Feedback | undefined {
    if (!e) return;
    switch (e.type) {
        case 'initiative': {
            const entry = e.entries.find(i => i.name === name);
            if (entry) return { label: landed ? 'Initiative' : 'Rolling initiative', die: entry.roll, total: entry.total, appearance: entry.diceAppearance };
            break;
        }
        case 'attack':
            if (e.attacker === name) return { label: e.spell ?? 'Attack', die: e.roll, total: e.total, appearance: e.diceAppearance };
            if (e.target === name) return { label: landed ? e.crit ? 'Critical hit!' : e.hit ? 'Hit' : 'Miss' : 'Target', tone: landed && e.hit ? 'bad' : undefined };
            break;
        case 'damage':
            if (e.target === name) return { label: e.killed ? 'Slain' : e.amount === 0 ? 'No damage' : 'Damage', value: `−${e.amount}`, tone: 'bad' };
            if (e.attacker === name) return { label: e.spell ?? 'Damage' };
            break;
        case 'heal':
            if (e.target === name) return { label: 'Healing', value: `+${e.amount}`, tone: 'good' };
            if (e.caster === name) return { label: 'Heal', tone: 'good' };
            break;
        case 'miss': if (e.target === name) return { label: 'Miss' }; break;
        case 'save':
            if (e.target === name) return { label: landed ? e.saved ? 'Saved' : 'Failed save' : `${e.ability.toUpperCase()} save`, die: e.roll, total: e.total, tone: landed ? e.saved ? 'good' : 'bad' : undefined, appearance: e.diceAppearance };
            break;
        case 'death_save':
            if (e.name === name) return { label: landed ? e.result === 'nat_20_revive' ? 'Revived!' : e.result === 'success' ? 'Success' : e.result === 'nat_1_fail' ? 'Two failures' : 'Failure' : 'Death save', die: e.roll, tone: landed && e.result === 'nat_20_revive' ? 'gold' : undefined, appearance: e.diceAppearance };
            break;
        case 'dying_start': if (e.name === name) return { label: 'Unconscious', tone: 'bad' }; break;
        case 'dying_stable': if (e.name === name) return { label: 'Stabilized', tone: 'good' }; break;
        case 'dying_end': if (e.name === name) return { label: 'Back up!', tone: 'good' }; break;
        case 'character_died': if (e.name === name) return { label: 'Fallen', tone: 'bad' }; break;
        case 'ally_speech': if (e.name === name) return { label: 'Calling out…' }; break;
    }
}
function actionText(e: CombatEvent | undefined, landed: boolean): string | undefined {
    if (!e) return;
    switch (e.type) {
        case 'initiative': return landed ? 'Initiative set. Let the battle begin.' : 'Everyone rolls initiative…';
        case 'attack': return `${e.attacker} → ${e.target} · ${e.spell ?? 'Attack'}${landed ? ` · ${e.crit ? 'Critical hit!' : e.hit ? 'Hit' : 'Miss'}` : ''}`;
        case 'damage': return landed ? `${e.target} takes ${e.amount} damage${e.killed ? ' · Slain' : ''}` : `${e.attacker} → ${e.target} · ${e.spell ?? 'Attack'}`;
        case 'heal': return `${e.caster} heals ${e.target}${landed ? ` · +${e.amount} HP` : ''}`;
        case 'save': return `${e.target} · ${e.ability.toUpperCase()} save${landed ? ` · ${e.saved ? 'Saved' : 'Failed'}` : ''}`;
        case 'ally_speech': return `${e.name}: “${e.text}”`;
        case 'party_status': case 'enemy_status': case 'text': return;
        case 'death_save': return landed ? eventText(e) : `${e.name} rolls a death save…`;
        default: return eventText(e);
    }
}

type BubblePhase = 'fresh' | 'fading';
interface RenderedBubble {
    bubble: BattleUnitBubble;
    phase: BubblePhase;
}

const BUBBLE_FRESH_MS = 7000;
const BUBBLE_FADE_MS = 2600;
const RECENT_MOUNT_MS = 10_000;

/**
 * Manages auto-fading speech bubbles attached to combatants.
 * New turns enter fresh, gently ghost-fade after a beat, and disappear cleanly.
 * Stale messages from earlier in the session are skipped on initial mount.
 */
function useUnitBubbles(
    incoming: ReadonlyMap<string, BattleUnitBubble> | undefined,
    allySpeech: Extract<CombatEvent, { type: 'ally_speech' }> | undefined,
    reducedMotion: boolean,
): { active: Map<string, RenderedBubble>; interact: (fighterKey: string) => void } {
    const [entries, setEntries] = useState<Map<string, RenderedBubble>>(() => new Map());
    const mountedAt = useRef(Date.now());
    const initialized = useRef(false);
    const seenKeys = useRef(new Set<string>());
    const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

    const clearTimer = useCallback((fighterKey: string) => {
        const existing = timers.current.get(fighterKey);
        if (existing !== undefined) {
            clearTimeout(existing);
            timers.current.delete(fighterKey);
        }
    }, []);

    const scheduleFade = useCallback((fighterKey: string, bubbleKey: string, freshMs = BUBBLE_FRESH_MS) => {
        clearTimer(fighterKey);
        const t1 = setTimeout(() => {
            setEntries(prev => {
                const cur = prev.get(fighterKey);
                if (!cur || cur.bubble.key !== bubbleKey) return prev;
                const next = new Map(prev);
                next.set(fighterKey, { ...cur, phase: 'fading' });
                return next;
            });
            const t2 = setTimeout(() => {
                setEntries(prev => {
                    const cur = prev.get(fighterKey);
                    if (!cur || cur.bubble.key !== bubbleKey) return prev;
                    const next = new Map(prev);
                    next.delete(fighterKey);
                    return next;
                });
                timers.current.delete(fighterKey);
            }, reducedMotion ? 1000 : BUBBLE_FADE_MS);
            timers.current.set(fighterKey, t2);
        }, freshMs);
        timers.current.set(fighterKey, t1);
    }, [clearTimer, reducedMotion]);

    useEffect(() => () => {
        for (const t of timers.current.values()) clearTimeout(t);
        timers.current.clear();
    }, []);

    // Ingest new incoming bubbles from transcript/dialogue.
    useEffect(() => {
        if (!incoming) return;
        const firstRun = !initialized.current;
        initialized.current = true;
        const freshAdds: Array<[string, BattleUnitBubble]> = [];

        for (const [fighterKey, bubble] of incoming.entries()) {
            if (seenKeys.current.has(bubble.key)) continue;
            seenKeys.current.add(bubble.key);
            if (firstRun && !bubble.liveBeat && mountedAt.current - bubble.timestamp > RECENT_MOUNT_MS) {
                continue;
            }
            freshAdds.push([fighterKey, bubble]);
        }

        if (!freshAdds.length) return;
        setEntries(prev => {
            const next = new Map(prev);
            for (const [fighterKey, bubble] of freshAdds) {
                next.set(fighterKey, { bubble, phase: 'fresh' });
            }
            return next;
        });
        for (const [fighterKey, bubble] of freshAdds) {
            if (!bubble.liveBeat) scheduleFade(fighterKey, bubble.key);
        }
    }, [incoming, scheduleFade]);

    // Sync active combat animation `ally_speech` beat directly onto its fighter.
    const activeAllyKeyRef = useRef<{ fighterKey: string; bubbleKey: string } | null>(null);
    useEffect(() => {
        const prev = activeAllyKeyRef.current;
        if (allySpeech) {
            const fighterKey = allySpeech.name.toLowerCase();
            const bubbleKey = `ally-beat:${fighterKey}:${allySpeech.text}`;
            const bubble: BattleUnitBubble = {
                key: bubbleKey,
                fighter: allySpeech.name,
                speaker: allySpeech.name,
                kind: 'ally',
                tag: 'AI ally',
                text: allySpeech.text,
                timestamp: Date.now(),
                liveBeat: true,
            };
            clearTimer(fighterKey);
            activeAllyKeyRef.current = { fighterKey, bubbleKey };
            setEntries(curr => {
                const next = new Map(curr);
                next.set(fighterKey, { bubble, phase: 'fresh' });
                return next;
            });
            return;
        }
        if (prev) {
            activeAllyKeyRef.current = null;
            scheduleFade(prev.fighterKey, prev.bubbleKey, 1600);
        }
    }, [allySpeech, clearTimer, scheduleFade]);

    const interact = useCallback((fighterKey: string) => {
        setEntries(prev => {
            const cur = prev.get(fighterKey);
            if (!cur) return prev;
            const next = new Map(prev);
            if (cur.phase === 'fading') {
                next.set(fighterKey, { ...cur, phase: 'fresh' });
                scheduleFade(fighterKey, cur.bubble.key, BUBBLE_FRESH_MS);
            } else if (!cur.bubble.liveBeat) {
                clearTimer(fighterKey);
                next.delete(fighterKey);
            }
            return next;
        });
    }, [clearTimer, scheduleFade]);

    return { active: entries, interact };
}

function Combatant({ fighter: f, cast, active, turnLabel, effect, rolling, inBattleRoll, beat, dockKey, acting, lunging, target, impact, anchor, initiative, bubble, rankIndex = 0, rankLength = 1, onBubbleClick }: {
    fighter: Fighter; cast: CombatCast; active: boolean; effect?: Feedback; rolling: boolean; inBattleRoll: boolean; beat: string; dockKey: string;
    turnLabel?: string;
    acting: boolean; lunging: boolean; target: boolean; impact: boolean; anchor: (node: HTMLDivElement | null) => void;
    initiative?: ReactNode;
    bubble?: RenderedBubble;
    rankIndex?: number;
    rankLength?: number;
    onBubbleClick?: () => void;
}) {
    const down = f.hp === 0 || !!f.condition;
    const dockedDie = effect?.die !== undefined && !rolling;
    const bubblePos = f.side === 'npc' ? 'is-below' : 'is-above';
    const bubbleAlign = rankLength > 1 && rankIndex === 0
        ? 'align-left'
        : rankLength > 1 && rankIndex === rankLength - 1
            ? 'align-right'
            : 'align-center';
    return (
        <div className={cx('battle-unit', active && 'is-active', down && 'is-down', acting && 'is-acting', lunging && 'is-lunging', target && 'is-target', bubble && 'has-bubble')} data-side={f.side} data-fighter={f.name}>
            {bubble && (
                <button
                    key={bubble.bubble.key}
                    type="button"
                    onClick={onBubbleClick}
                    className={cx('battle-unit-bubble', bubblePos, bubbleAlign, `is-${bubble.bubble.kind}`, bubble.phase === 'fading' && 'is-fading')}
                    aria-label={`${bubble.bubble.speaker} says: ${bubble.bubble.text}. ${bubble.phase === 'fading' ? 'Tap to keep visible' : 'Tap to dismiss'}`}
                    title={bubble.phase === 'fading' ? 'Tap to keep visible' : 'Tap to dismiss'}
                >
                    <span className="battle-unit-bubble-box">
                        <span className="battle-unit-bubble-head">
                            <span className="battle-unit-bubble-tag">{bubble.bubble.tag}</span>
                        </span>
                        <span className="battle-unit-bubble-text">“{bubble.bubble.text}”</span>
                        {!bubble.bubble.liveBeat && bubble.phase === 'fresh' && (
                            <span className="battle-unit-bubble-progress" aria-hidden="true"><span /></span>
                        )}
                    </span>
                    <span className="battle-unit-bubble-tail" aria-hidden="true" />
                </button>
            )}
            <div className="battle-overhead" aria-hidden={initiative ? undefined : true}>
                {initiative ?? (effect && <div key={dockedDie ? dockKey : beat} className={cx('battle-feedback', dockedDie && 'is-docked-roll', effect.tone && `is-${effect.tone}`)}>
                    <span className="battle-effect-label">{effect.label}</span>
                    {effect.die !== undefined && (rolling
                        ? (!inBattleRoll && <span className="text-xs text-dim">Rolling…</span>)
                        : <BattleDieBadge value={effect.die} total={effect.total} appearance={effect.appearance} docked />)}
                    {effect.value && <strong className="battle-number">{effect.value}</strong>}
                </div>) ?? (turnLabel && <span className="battle-turn-label">{turnLabel}</span>)}
            </div>
            <div className="battle-anchor" ref={anchor}>
                <div className="battle-piece">
                    <div className={cx('battle-portrait', impact && effect?.tone === 'bad' && 'battle-impact', impact && effect?.tone === 'good' && 'battle-heal')}>
                        <Avatar name={f.name} url={cast.portrait(f.name)} size="xl" tone={f.side === 'npc' ? 'npc' : 'pc'} dead={down} />
                        {active && <span className="battle-turn-marker" aria-label="Current turn">▼</span>}
                        {cast.isMine(f.name) && <span className="battle-you">YOU</span>}
                    </div>
                </div>
            </div>
            <span className="battle-name" title={f.name}>{f.name}</span>
            <div className="battle-health" aria-label={`${f.name}: ${f.hp ?? '?'} of ${f.max ?? '?'} hit points`}>
                <HpBar hp={f.hp ?? 0} max={f.max ?? 0} height="h-1" />
                <span>{f.hp ?? '—'}<span className="opacity-50"> / {f.max ?? '—'}</span></span>
            </div>
            <span className="battle-condition">
                {f.condition === 'dead' ? 'Fallen'
                    : f.condition === 'stable' ? 'Stable'
                    : down ? 'Down'
                    : f.statuses?.length ? f.statuses.join(' · ')
                    : f.concentrating ? `✦ ${f.concentrating}`
                    : f.side === 'ally' ? 'AI ally'
                    : '\u00a0'}
            </span>
        </div>
    );
}

function beatFeedback(beat: BattleBeat | undefined, name: string, phase: BattlePhase): Feedback | undefined {
    if (!beat) return;
    if (phase === 'impact') {
        const consequence = beat.events.find(e => (e.type === 'damage' || e.type === 'heal') && e.target === name);
        if (consequence) return feedback(consequence, name, true);
        for (const event of beat.events) {
            const effect = feedback(event, name, true);
            if (effect) return effect;
        }
    } else {
        const roll = feedback(beat.roll, name, false);
        if (roll) return roll;
        if (beat.motion?.source === name) return { label: beat.event.type === 'heal' ? 'Healing' : 'spell' in beat.event && beat.event.spell ? beat.event.spell : 'Attack' };
        if (beat.motion?.target === name) return { label: 'Target' };
    }
}

function buildRollMatchup(beat: BattleBeat | undefined, fighters: Fighter[], cast: CombatCast, roll: CombatEvent | undefined = beat?.roll): BattleRollMatchup | null {
    if (!beat || !roll) return null;
    const actor = (name: string, rolling: boolean): BattleRollActor => {
        const fighter = fighters.find(f => f.name === name);
        return {
            name,
            side: fighter?.side ?? cast.side(name),
            portrait: cast.portrait(name),
            hp: fighter?.hp,
            max: fighter?.max,
            down: fighter?.hp === 0 || !!fighter?.condition,
            mine: cast.isMine(name),
            rolling,
        };
    };
    switch (roll.type) {
        case 'damage': return {
            actionLabel: 'Damage', actionSublabel: roll.spell ?? roll.formula, kind: 'damage',
            left: actor(roll.attacker, true), right: actor(roll.target, false),
        };
        case 'attack': {
            const kind = roll.spell ? 'spell' : roll.ranged ? 'ranged' : 'melee';
            return {
                actionLabel: roll.spell ?? (roll.ranged ? 'Ranged Attack' : 'Attack'),
                kind,
                left: actor(roll.attacker, true),
                right: actor(roll.target, false),
            };
        }
        case 'save': {
            const spellEvent = beat.events.find(e => e.type === 'damage' && e.spell);
            const spellName = spellEvent && spellEvent.type === 'damage' ? spellEvent.spell : undefined;
            const source = beat.motion?.source && beat.motion.source !== roll.target ? beat.motion.source : undefined;
            return {
                actionLabel: `${roll.ability.toUpperCase()} Save`,
                actionSublabel: spellName,
                kind: 'save',
                left: source ? actor(source, false) : actor(roll.target, true),
                right: source ? actor(roll.target, true) : undefined,
            };
        }
        case 'death_save':
            return {
                actionLabel: 'Death Save',
                kind: 'death_save',
                left: actor(roll.name, true),
            };
        default:
            return null;
    }
}

export function CombatEvents({ events, cast, initial = emptyBattle(), settled, previous = [], animate, toolCallId, onFinished, onHp, initiative, initiativeRevealed = false, backgroundUrl, diceOnly = false, logOpen, onLogOpenChange, onBack, backControlsId, onDiceHost, bubbles, historyOpen = false, historyCount, onHistoryToggle }: {
    events: CombatEvent[]; cast: CombatCast; initial?: BattleState; settled?: BattleState; previous?: CombatEvent[]; animate: boolean;
    toolCallId?: string;
    onFinished?: () => void; onHp?: (name: string, hp: number) => void;
    initiative?: InitiativeControls; initiativeRevealed?: boolean;
    backgroundUrl?: string | null;
    diceOnly?: boolean;
    logOpen: boolean; onLogOpenChange: (open: boolean) => void;
    onBack?: () => void; backControlsId?: string;
    onDiceHost?: (node: HTMLDivElement | null) => void;
    bubbles?: ReadonlyMap<string, BattleUnitBubble>;
    historyOpen?: boolean;
    historyCount?: number;
    onHistoryToggle?: () => void;
}) {
    const dice = useSettings(s => s.dice);
    const playerVoice = useSettings(s => s.playerVoice);
    const battleRollAdvance = useSettings(s => s.battleRollAdvance);
    const campaignId = usePlay(s => s.campaignId);
    const ttsEnabled = usePlay(s => s.ttsEnabled);
    const diceEnabled = dice !== 'off';
    const [reducedMotion, setReducedMotion] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const [playing, setPlaying] = useState(animate && dice !== 'off' && !reducedMotion);
    const [cursor, setCursor] = useState(() => initiativeRevealed ? afterInitiative(battleBeats(events)) : 0);
    const [phase, setPhase] = useState<BattlePhase>('windup');
    const [run, setRun] = useState(0);
    // Freeze the baseline while live HP updates flow back to the table.
    const [baseline] = useState(() => prepareBattle(initial, events, cast.side));
    const steps = useMemo(() => battleBeats(events), [events]);
    const beat = playing ? steps[cursor] : undefined;
    const current = beat?.event;
    const revealedRolls = useDiceTray(s => s.revealedRolls);
    const rolls = useMemo(() => combatDiceRolls(beat?.roll, beat?.events ?? [], run === 0 && animate ? revealedRolls : []), [beat, run, animate, revealedRolls]);
    const [rollStep, setRollStep] = useState({ key: '', index: 0 });
    const rollKey = `${run}-${cursor}`;
    const rollIndex = rollStep.key === rollKey ? rollStep.index : 0;
    const activeRoll = rolls[rollIndex]?.roll;
    const landed = phase === 'impact';
    const motion = beat?.motion;
    const timing = beat && !diceOnly ? battleTiming(beat, dice === 'quick') : { windup: 0, travel: 0, recovery: 0 };
    const completed = useRef(false);
    const impacted = useRef('');
    const callbacks = useRef({ onFinished, onHp, cast });
    callbacks.current = { onFinished, onHp, cast };
    const field = useRef<HTMLDivElement>(null);
    const orderStrip = useRef<HTMLOListElement>(null);
    const viewId = useId();
    const anchors = useRef(new Map<string, HTMLDivElement>());
    const [trajectory, setTrajectory] = useState<CSSProperties>({});
    // Measure stationary slots, never the portrait that is currently lunging.
    // Both ranks share one scroll surface, so effects remain aligned on phones.
    useLayoutEffect(() => {
        if (!motion || !field.current) return;
        const source = anchors.current.get(motion.source);
        const target = anchors.current.get(motion.target);
        if (!source || !target) return;
        const measure = () => {
            if (!field.current?.getClientRects().length) return;
            const area = field.current.getBoundingClientRect();
            const a = source.getBoundingClientRect(), b = target.getBoundingClientRect();
            const dx = b.x + b.width / 2 - a.x - a.width / 2;
            const dy = b.y + b.height / 2 - a.y - a.height / 2;
            const distance = Math.hypot(dx, dy);
            const contact = distance ? Math.max(0, 1 - (a.width + b.width) * .36 / distance) : 0;
            setTrajectory({
                '--source-x': `${a.x + a.width / 2 - area.x}px`, '--source-y': `${a.y + a.height / 2 - area.y}px`,
                '--target-x': `${b.x + b.width / 2 - area.x}px`, '--target-y': `${b.y + b.height / 2 - area.y}px`,
                '--flight-x': `${dx}px`, '--flight-y': `${dy}px`, '--flight-angle': `${Math.atan2(dy, dx)}rad`,
                '--lunge-x': `${dx * contact}px`, '--lunge-y': `${dy * contact}px`,
            } as CSSProperties);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(field.current); observer.observe(source); observer.observe(target);
        return () => observer.disconnect();
    }, [motion]);
    const finish = useCallback(() => {
        setPlaying(false);
        if (!completed.current) { completed.current = true; callbacks.current.onFinished?.(); }
    }, []);
    useEffect(() => {
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => setReducedMotion(media.matches);
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);
    const trayQueue = useDiceTray(s => s.queue);
    const initiativeTrayBusy = trayQueue.some(job => job.source === 'initiative' || job.source === 'player');
    const canAnimate = playing && diceEnabled && !reducedMotion && (completed.current || animate);
    const allySpeech = canAnimate && !initiativeTrayBusy && current?.type === 'ally_speech' ? current : undefined;
    const voiceAllySpeech = !!allySpeech && ttsEnabled && playerVoice && !!campaignId;
    const inBattleRoll = canAnimate && !diceOnly && !initiativeTrayBusy && phase === 'windup' && !!activeRoll;
    const finishRoll = useCallback(() => {
        if (rollIndex + 1 < rolls.length) {
            setRollStep({ key: rollKey, index: rollIndex + 1 });
            return;
        }
        if (toolCallId) clearThrow(toolCallId);
        setPhase(motion ? 'travel' : 'impact');
    }, [motion, toolCallId, rollIndex, rolls.length, rollKey]);
    // Voice an AI ally's combat declaration before stepping into their dice roll.
    useEffect(() => {
        if (!allySpeech || !voiceAllySpeech || !campaignId) return;
        let cancelled = false;
        const abort = new AbortController();
        const clips: NarrationClip[] = [];
        let fetchDone = false;
        let playingClip = false;
        let startedAny = false;
        const advance = () => {
            if (cancelled) return;
            cancelled = true;
            clearTimeout(safety);
            abort.abort();
            setCursor(c => c + 1);
            setPhase('windup');
        };
        const safety = setTimeout(advance, 12_000);
        const pump = () => {
            if (cancelled || playingClip) return;
            const next = clips.shift();
            if (!next) {
                if (fetchDone) advance();
                return;
            }
            playingClip = true;
            startedAny = true;
            browserPlayer.play(next.url, () => {
                playingClip = false;
                pump();
            }, next.speed);
        };
        void api.narrateCharacter(
            campaignId,
            {
                characterId: allySpeech.characterId,
                speaker: allySpeech.name,
                text: allySpeech.text,
                ...(allySpeech.tone ? { direction: allySpeech.tone } : {}),
            },
            clip => {
                if (cancelled) return;
                clips.push(clip);
                pump();
            },
            abort.signal,
        ).catch(() => {
            // Fall back to a brief readable display if TTS fails.
        }).finally(() => {
            fetchDone = true;
            if (!cancelled && !playingClip && clips.length === 0) {
                if (startedAny) advance();
                else setTimeout(advance, dice === 'quick' ? 900 : 1600);
            }
        });
        return () => {
            cancelled = true;
            clearTimeout(safety);
            abort.abort();
            browserPlayer.stop();
        };
    }, [allySpeech, voiceAllySpeech, campaignId, dice, run, cursor]);
    // Clear any lingering retained story tray once the user is watching the battlefield.
    useEffect(() => {
        if (diceOnly) return;
        const { queue, last } = useDiceTray.getState();
        if (!queue.length && last) dismissDice(last.id);
    }, [diceOnly, inBattleRoll]);
    // Story view (diceOnly) plays only this player's own combat rolls on the floating dice tray;
    // DM/enemy/ally rolls skip the center overlay so they don't cover the chat.
    // Watching the battlefield still plays all rolls inline in BattleDiceOverlay and docks them overhead.
    useEffect(() => {
        if (!canAnimate || !diceOnly || initiativeTrayBusy || phase !== 'windup' || !activeRoll) return;
        if (!cast.isMine(activeRoll.who)) {
            finishRoll();
            return;
        }
        let active = true;
        const recorded = recordedThrowForTool(toolCallId) ?? activeRoll.throw;
        const gesture = throwForTool(toolCallId) ?? recorded?.gesture;
        const presentation = presentDice(activeRoll, gesture, recorded ? { throw: recorded } : undefined);
        void presentation.done.then(() => {
            if (active) finishRoll();
        });
        return () => { active = false; presentation.cancel(); };
    }, [canAnimate, diceOnly, initiativeTrayBusy, phase, activeRoll, cast, toolCallId, finishRoll]);
    useEffect(() => {
        if (!playing || dice === 'off' || reducedMotion || (completed.current === false && !animate)) { finish(); return; }
        if (initiativeTrayBusy) return;
        if (!beat) { finish(); return; }
        if (phase === 'windup' && activeRoll) return;
        if (allySpeech && voiceAllySpeech) return;
        if (phase !== 'impact') {
            const t = setTimeout(() => setPhase(phase === 'windup' && motion ? 'travel' : 'impact'), phase === 'windup' ? timing.windup : timing.travel);
            return () => clearTimeout(t);
        }
        // One impact owns sound, HP, and all consequences. Replays are local only.
        const impactKey = `${run}-${cursor}`;
        if (impacted.current !== impactKey) {
            impacted.current = impactKey;
            const sound = soundFor(beat.events.find(e => e.type === 'damage' && e.killed) ?? beat.event, callbacks.current.cast);
            if (sound) playSfx(sound);
            if (!completed.current) for (const event of beat.events) {
                if (event.type === 'damage' || event.type === 'heal') callbacks.current.onHp?.(event.target, event.hp);
                if (event.type === 'death_save' && event.result === 'nat_20_revive') callbacks.current.onHp?.(event.name, 1);
            }
        }
        const t = setTimeout(() => { setCursor(c => c + 1); setPhase('windup'); }, timing.recovery);
        return () => clearTimeout(t);
    }, [playing, cursor, run, beat, phase, motion, dice, reducedMotion, animate, initiativeTrayBusy, timing.windup, timing.travel, timing.recovery, finish, allySpeech, voiceAllySpeech]);

    const revealed = revealedBattleEvents(events, beat, phase, playing);
    const shown = applyBattleEvents(baseline, revealed);
    const state = !playing && settled ? settleBattle(shown, settled) : shown;
    const order = state.fighters.filter(f => f.initiative !== undefined).sort((a, b) =>
        b.initiative! - a.initiative! || ({ pc: 0, ally: 1, npc: 2 }[a.side] - { pc: 0, ally: 1, npc: 2 }[b.side]));
    const actor = initiativeTrayBusy ? undefined : (allySpeech?.name ?? motion?.source ?? state.turn);
    const turnText = state.turn ? `${cast.isMine(state.turn) ? 'Your turn' : 'Up next'} · ${state.turn}` : 'Ready for battle';
    const consequence = landed ? beat?.events.find(e => e.type === 'damage' || e.type === 'heal') : undefined;
    const status = initiativeTrayBusy ? 'Rolling initiative…'
        : current?.type === 'turn_prompt' ? undefined : actionText(consequence ?? current, landed)
            ?? (state.outcome ? state.outcome === 'victory' ? 'Victory' : 'The party has fallen' : undefined);
    const rankSize = Math.max(state.fighters.filter(f => f.side === 'npc').length, state.fighters.filter(f => f.side !== 'npc').length);
    const rollingInitiativeIds = useMemo(
        () => new Set(trayQueue.flatMap(job => job.source === 'initiative' && job.characterId ? [job.characterId] : [])),
        [trayQueue],
    );
    const unrolledCount = initiative?.prompt.entries.filter(e => !e.result).length ?? 0;
    const waiting = initiative?.prompt.entries.filter(e => !e.result || rollingInitiativeIds.has(e.characterId)) ?? [];
    const myRollPending = waiting.some(e => e.playerId === initiative?.playerId && !!e.playerId && !e.result);
    const showLog = logOpen && !initiative;
    const rollMatchup = inBattleRoll ? buildRollMatchup(beat, state.fighters, cast, rolls[rollIndex]?.event) : null;
    const unitBubbles = useUnitBubbles(diceOnly ? undefined : bubbles, diceOnly ? undefined : allySpeech, reducedMotion);
    const allyAttached = !!allySpeech && state.fighters.some(f => f.name.toLowerCase() === allySpeech.name.toLowerCase());
    // Keep the current turn visible without scrolling the battlefield or the page.
    useEffect(() => {
        const strip = orderStrip.current;
        const entry = strip?.querySelector<HTMLElement>('[aria-current="step"]');
        if (!strip || !entry) return;
        const list = strip.getBoundingClientRect(), item = entry.getBoundingClientRect();
        if (item.left < list.left) strip.scrollLeft -= list.left - item.left;
        else if (item.right > list.right) strip.scrollLeft += item.right - list.right;
    }, [actor, showLog, order.length]);
    return (
        <section className={cx('battle-stage', !!initiative && 'is-initiative', showLog && 'is-log')} aria-label="Battlefield" data-phase={initiative ? 'initiative' : playing ? phase : 'idle'} data-playing={playing}>
            <div className="battle-hud">
                {onBack && <button type="button" className="battle-hud-button battle-hud-icon battle-back-button" onClick={onBack}
                    aria-label="Back to story" aria-controls={backControlsId} data-tooltip="Back to story">
                    <IconArrowLeft size={15} />
                </button>}
                {!showLog && (initiative ? <span className="battle-roll-wait">Roll initiative · {unrolledCount ? `${unrolledCount} still to roll` : initiativeTrayBusy ? 'Rolling…' : 'Everyone is ready'}</span> :
                    initiativeTrayBusy ? <span className="battle-roll-wait">Rolling initiative…</span> :
                    <>
                        <span className="battle-round-badge text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-surface2/90 border border-line text-dim shrink-0" aria-label={`Round ${state.round}`}>
                            R{state.round}
                        </span>
                        <ol ref={orderStrip} className="battle-order" aria-label="Turn order" tabIndex={order.length ? 0 : undefined}>
                            {order.map((f, index) => <li key={f.name} aria-current={!state.outcome && f.name === actor ? 'step' : undefined}
                                title={`${index + 1}. ${f.name} · Initiative ${f.initiative}`}
                                className={cx('battle-order-entry', !state.outcome && f.name === actor && 'is-current', (f.hp === 0 || f.condition === 'dead') && 'is-down')}>
                                <span className="battle-order-number">{index + 1}</span><span className={f.side === 'npc' ? 'text-red-300' : 'text-sky-200'}>{f.name}</span>
                            </li>)}
                        </ol>
                    </>)}
                <div className="battle-controls">
                {!initiative && (playing ? <button type="button" className="battle-hud-button" onClick={finish}>Skip animation</button> : events.length > 0 && dice !== 'off' && !reducedMotion ?
                    <button type="button" className="battle-hud-button battle-hud-icon" aria-label="Replay" data-tooltip="Replay"
                        onClick={() => { onLogOpenChange(false); completed.current = true; setRun(r => r + 1); setCursor(0); setPhase('windup'); setPlaying(true); }}>
                        <IconPlay size={14} />
                    </button> : null)}
                {onHistoryToggle && (
                    <button
                        type="button"
                        className="battle-hud-button battle-history-button"
                        aria-pressed={historyOpen}
                        aria-label="Battle history"
                        data-tooltip="Battle history"
                        onClick={onHistoryToggle}
                    >
                        <IconChat size={14} />
                        <span className="battle-history-btn-label">History</span>
                        {historyCount != null && historyCount > 0 && (
                            <span className="battle-history-count">{historyCount > 99 ? '99+' : historyCount}</span>
                        )}
                    </button>
                )}
                {!initiative && <button type="button" className="battle-hud-button battle-hud-icon" aria-pressed={showLog} aria-controls={viewId}
                    aria-label={showLog ? 'Battle animation' : 'Combat log'} data-tooltip={showLog ? 'Battle animation' : 'Combat log'}
                    onClick={() => onLogOpenChange(!showLog)}>
                    {showLog ? <IconSword size={15} /> : <IconBook size={15} />}
                </button>}
                </div>
            </div>
            <div className="battle-scroll" hidden={showLog} tabIndex={0} role="region" aria-label={initiative ? 'Initiative lineup and dice tray' : 'Battle formation, scroll horizontally for larger groups'}>
            {initiative ? (
                <div className="battle-initiative-stage">
                    {backgroundUrl && <ArenaBackdrop key={backgroundUrl} url={backgroundUrl} />}
                    <InitiativeBoard
                        initiative={initiative}
                        cast={cast}
                        rollingCharacterIds={rollingInitiativeIds}
                        trayOccupied={Boolean(onDiceHost && (myRollPending || initiativeTrayBusy))}
                        allowInlineRoll={!onDiceHost}
                        trayHost={<div className="battle-player-dice" ref={showLog ? undefined : onDiceHost} />}
                    />
                </div>
            ) : (
            <div className="battle-field" ref={field} style={{ ...trajectory, '--rank-size': rankSize, '--travel-ms': `${timing.travel}ms` } as CSSProperties}>
                {backgroundUrl && <ArenaBackdrop key={backgroundUrl} url={backgroundUrl} />}
                {(['enemies', 'party'] as const).map(side => {
                    const rankFighters = state.fighters.filter(f => side === 'party' ? f.side !== 'npc' : f.side === 'npc');
                    return <div key={side} className="battle-side" data-rank={side}>
                    <div className="battle-side-label">{side === 'party' ? 'YOUR PARTY' : 'ENEMIES'}</div>
                    <div className="battle-formation">
                        {rankFighters.map((f, index) => {
                            const fKey = f.name.toLowerCase();
                            return <Combatant key={f.name} fighter={f} cast={cast} active={!state.outcome && actor === f.name}
                                turnLabel={!state.outcome && actor === f.name ? playing ? 'Acting' : cast.isMine(f.name) ? 'Your turn' : 'Up next' : undefined}
                                effect={initiativeTrayBusy ? undefined : beatFeedback(beat, f.name, phase)} rolling={phase === 'windup' && !!beat?.roll} inBattleRoll={inBattleRoll}
                                beat={`${run}-${cursor}-${phase}`} dockKey={`${run}-${cursor}`}
                                acting={!initiativeTrayBusy && motion?.source === f.name} lunging={!initiativeTrayBusy && motion?.kind === 'melee' && motion.source === f.name && phase === 'travel'}
                                target={!initiativeTrayBusy && motion?.target === f.name} impact={!initiativeTrayBusy && playing && landed}
                                bubble={unitBubbles.active.get(fKey)}
                                rankIndex={index}
                                rankLength={rankFighters.length}
                                onBubbleClick={() => unitBubbles.interact(fKey)}
                                anchor={node => { if (node) anchors.current.set(f.name, node); else anchors.current.delete(f.name); }} />;
                        })}
                    </div>
                </div>;
                })}
                <div className="battle-center">
                    <div role="status" aria-live="polite" aria-atomic="true" className={cx(status ? 'battle-status' : 'sr-only', state.outcome === 'victory' && 'is-victory')}>
                        {status ?? turnText}
                    </div>
                </div>
                {allySpeech && !allyAttached && !diceOnly && (
                    <div className={cx('battle-speech-layer', showLog && 'is-hidden')} role="status" aria-live="polite">
                        <div className="battle-speech-anchor">
                            <div key={`${run}-${cursor}`} className="battle-speech-card">
                                <div className="battle-speech-avatar">
                                    <Avatar name={allySpeech.name} url={cast.portrait(allySpeech.name)} size="md" tone="pc" />
                                </div>
                                <div className="battle-speech-body">
                                    <div className="battle-speech-header">
                                        <span className="battle-speech-name">{allySpeech.name}</span>
                                        <span className="battle-speech-badge">AI ally</span>
                                    </div>
                                    <p className="battle-speech-text">“{allySpeech.text}”</p>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
                <div className="battle-player-dice" ref={showLog ? undefined : onDiceHost} />
                {inBattleRoll && activeRoll && rollMatchup && (
                    <BattleDiceOverlay
                        key={`${run}-${cursor}-${rollIndex}`}
                        roll={activeRoll}
                        matchup={rollMatchup}
                        mine={cast.isMine(activeRoll.who)}
                        quick={dice === 'quick'}
                        confirm={battleRollAdvance === 'confirm'}
                        hidden={showLog}
                        continuation={rollIndex === 0 && cast.isMine(activeRoll.who) && !!toolCallId && !!promptForTool(toolCallId)}
                        gesture={cast.isMine(activeRoll.who) ? (throwForTool(toolCallId) ?? activeRoll.throw?.gesture) : undefined}
                        seed={cast.isMine(activeRoll.who) ? (recordedThrowForTool(toolCallId)?.seed ?? activeRoll.throw?.seed) : undefined}
                        onDone={finishRoll}
                    />
                )}
                {motion && phase === 'travel' && motion.kind !== 'melee' && <span key={`${run}-${cursor}`} className={`battle-projectile is-${motion.kind}`} aria-hidden="true" />}
                {motion && landed && <span key={`${run}-${cursor}`} className={cx('battle-burst', `is-${motion.kind}`, !motion.hit && 'is-miss')} aria-hidden="true" />}
            </div>
            )}</div>
            <div id={viewId} className="battle-log-view" hidden={!showLog} role="region" aria-label="Combat log" tabIndex={0}>
                {showLog && <CombatLog events={[...previous, ...revealed]} />}
            </div>
        </section>
    );
}
