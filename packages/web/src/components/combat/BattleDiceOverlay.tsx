import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { playDiceImpact, playSfx } from '../../audio/sfx';
import { NaturalTwentyBurst } from '../../dice/NaturalTwentyBurst';
import type { ThrowGesture } from '../../dice/gesture';
import type { DiceRenderer } from '../../dice/renderer';
import type { DiceRoll } from '../../dice/rolls';
import { diceAppearanceStyle } from '../../dice/themes';
import { IconShield, IconSkull, IconSparkle, IconSword, IconTarget } from '../icons';
import { Avatar, cx, HpBar } from '../ui';
import type { Side } from './battle';
import '../../dice/dice.css';

export type BattleRollKind = 'melee' | 'ranged' | 'spell' | 'save' | 'death_save';

export interface BattleRollActor {
    name: string;
    side: Side;
    portrait: string | null;
    hp?: number;
    max?: number;
    down: boolean;
    mine: boolean;
    rolling: boolean;
}

export interface BattleRollMatchup {
    actionLabel: string;
    actionSublabel?: string;
    kind: BattleRollKind;
    left: BattleRollActor;
    right?: BattleRollActor;
}

export interface BattleDiceTimings {
    throwMs: number;
    centerMs: number;
    totalDelayMs: number;
    outcomeDelayMs: number;
    holdMs: number;
    dockDelayMs: number;
    burstMs: number;
}

/** Deliberate, readable pacing with a ~2s final result hold before receding into the attack. */
export function battleDiceTiming(mine: boolean, quick: boolean): BattleDiceTimings {
    if (quick) {
        return mine
            ? { throwMs: 640, centerMs: 300, totalDelayMs: 130, outcomeDelayMs: 250, holdMs: 1000, dockDelayMs: 1250, burstMs: 680 }
            : { throwMs: 520, centerMs: 240, totalDelayMs: 100, outcomeDelayMs: 200, holdMs: 850, dockDelayMs: 1050, burstMs: 600 };
    }
    return mine
        ? { throwMs: 1500, centerMs: 740, totalDelayMs: 320, outcomeDelayMs: 640, holdMs: 2200, dockDelayMs: 2840, burstMs: 1250 }
        : { throwMs: 1200, centerMs: 580, totalDelayMs: 260, outcomeDelayMs: 540, holdMs: 1950, dockDelayMs: 2490, burstMs: 1100 };
}

export interface RequiredRollInfo {
    badge: string;
    detail?: string;
    impossible?: boolean;
}

const fmtMod = (n: number) => n >= 0 ? `+${n}` : `−${Math.abs(n)}`;

/** Compute the d20 roll needed to succeed (attacks honor 5e nat 1 miss / nat 20 hit). */
export function requiredRollFor(roll: DiceRoll, kind: BattleRollKind): RequiredRollInfo | null {
    if (kind === 'death_save') {
        return { badge: 'Need 10+', detail: 'on d20 · 20 revives' };
    }
    if (!roll.target) return null;
    const acMatch = /^AC (-?\d+(?:\.\d+)?)$/.exec(roll.target);
    if (acMatch) {
        const ac = Number(acMatch[1]);
        const mod = roll.modifier ?? 0;
        const raw = ac - mod;
        if (raw >= 20) return { badge: 'Need Nat 20', detail: `AC ${ac} (${fmtMod(mod)})` };
        const needed = Math.max(2, Math.ceil(raw));
        return { badge: `Need ${needed}+`, detail: `on d20 · AC ${ac} (${fmtMod(mod)})` };
    }
    const dcMatch = /^DC (-?\d+(?:\.\d+)?)$/.exec(roll.target);
    if (dcMatch) {
        const dc = Number(dcMatch[1]);
        const mod = roll.modifier ?? 0;
        const needed = Math.ceil(dc - mod);
        if (needed <= 1) return { badge: 'Any roll', detail: `DC ${dc} (${fmtMod(mod)})` };
        if (needed > 20) return { badge: `DC ${dc}`, detail: `Cannot reach (${fmtMod(mod)})`, impossible: true };
        return { badge: `Need ${needed}+`, detail: `on d20 · DC ${dc} (${fmtMod(mod)})` };
    }
    return null;
}

export interface RectLike { left: number; top: number; width: number; height: number }

export interface DockFlight {
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    arcY: number;
    hasTarget: boolean;
}

/** Compute viewport-space start and delta from the centered tray to the roller's overhead slot. */
export function computeDockFlight(layer: RectLike, origin: RectLike, target: RectLike | null): DockFlight {
    const startX = origin.left + origin.width / 2 - layer.left;
    const startY = origin.top + origin.height / 2 - layer.top;
    if (!target || target.width <= 0 || target.height <= 0) {
        return { startX, startY, dx: 0, dy: -28, arcY: -12, hasTarget: false };
    }
    const padX = Math.min(28, layer.width / 4);
    const padY = Math.min(24, layer.height / 4);
    const rawX = target.left + target.width / 2 - layer.left;
    const rawY = target.top + target.height / 2 - layer.top;
    const targetX = Math.max(padX, Math.min(layer.width - padX, rawX));
    const targetY = Math.max(padY, Math.min(layer.height - padY, rawY));
    const dx = targetX - startX;
    const dy = targetY - startY;
    // Gentle vertical lift when flying horizontally or downward so the arc feels lively.
    const arcY = dy >= 0 ? -18 : -10;
    return { startX, startY, dx, dy, arcY, hasTarget: true };
}

function ActionIcon({ kind }: { kind: BattleRollKind }) {
    switch (kind) {
        case 'melee': return <IconSword size={13} className="battle-dice-action-icon is-melee" />;
        case 'ranged': return <IconTarget size={13} className="battle-dice-action-icon is-ranged" />;
        case 'spell': return <IconSparkle size={13} className="battle-dice-action-icon is-spell" />;
        case 'save': return <IconShield size={13} className="battle-dice-action-icon is-save" />;
        case 'death_save': return <IconSkull size={13} className="battle-dice-action-icon is-death" />;
    }
}

export interface BattleRollSummary {
    headline: string;
    outcome?: string;
    breakdown: string;
}

/** Build a scannable two-level summary: hero total + verdict, with quiet uniform breakdown. */
export function formatBattleRollSummary(roll: DiceRoll, phase: 'die' | 'total' | 'outcome'): BattleRollSummary {
    const natural = roll.values[roll.kept];
    const showTotal = phase === 'total' || phase === 'outcome';
    const headline = String(showTotal && roll.total !== undefined ? roll.total : natural);
    const outcome = phase === 'outcome' ? roll.outcome : undefined;
    if (!showTotal) {
        const breakdown = roll.values.length > 1
            ? `Rolled ${roll.values.join(' & ')} · kept ${natural}`
            : `d20 rolled ${natural}`;
        return { headline, breakdown };
    }
    const parts: string[] = [];
    if (natural === 20) parts.push('Natural 20');
    else if (natural === 1) parts.push('Natural 1');
    const dieText = roll.values.length > 1 ? `${natural} (${roll.values.join(', ')})` : String(natural);
    if (roll.modifier !== undefined) {
        parts.push(`${dieText} ${roll.modifier >= 0 ? '+' : '−'} ${Math.abs(roll.modifier)}`);
    } else if (!parts.length) {
        parts.push(`d20 (${dieText})`);
    }
    if (roll.target) parts.push(`vs ${roll.target}`);
    return { headline, outcome, breakdown: parts.join(' · ') };
}

function MatchupActor({ actor, side }: { actor: BattleRollActor; side: 'left' | 'right' }) {
    const showHp = actor.hp !== undefined && actor.max !== undefined && actor.max > 0;
    return (
        <div className={cx('battle-dice-actor', `is-${side}`, actor.rolling ? 'is-roller' : 'is-target')} data-side={actor.side}>
            <div className="battle-dice-avatar">
                <Avatar name={actor.name} url={actor.portrait} size="md" tone={actor.side === 'npc' ? 'npc' : 'pc'} dead={actor.down} />
                {actor.mine && <span className="battle-dice-you">YOU</span>}
            </div>
            <div className="battle-dice-actor-meta">
                <span className="battle-dice-actor-name" title={actor.name}>{actor.name}</span>
                {showHp && (
                    <div className="battle-dice-hp" aria-label={`${actor.name}: ${actor.hp} of ${actor.max} hit points`}>
                        <HpBar hp={actor.hp!} max={actor.max!} height="h-1" />
                        <span className="battle-dice-hp-text">{actor.hp}<span>/{actor.max}</span></span>
                    </div>
                )}
            </div>
        </div>
    );
}

/** Shared faceted d20 token used for both the flying die and the docked overhead badge. */
export function BattleDieBadge({ value, total, appearance, docked = false, flying = false }: {
    value: number;
    total?: number;
    appearance?: DiceAppearance;
    docked?: boolean;
    flying?: boolean;
}) {
    const crit = value === 20;
    const fumble = value === 1;
    return (
        <span
            className={cx('battle-die-badge', crit && 'is-crit', fumble && 'is-fumble', docked && 'is-docked', flying && 'is-flying')}
            style={diceAppearanceStyle(appearance)}
        >
            <svg className="battle-die-svg" viewBox="0 0 100 112" aria-hidden="true">
                <path className="battle-die-hull" d="M50 3 96 29 96 82 50 109 4 82 4 29Z" />
                <path d="M50 3 24 35 4 29M50 3 76 35 96 29M24 35H76L50 81ZM24 35 4 82 50 81 96 82 76 35M4 82 50 109 50 81M50 109 96 82" />
                <text x="50" y="55" textAnchor="middle" dominantBaseline="middle">{value}</text>
            </svg>
            {total !== undefined && <span className="battle-die-total">= {total}</span>}
        </span>
    );
}

/** Compact, battlefield-scoped 3D dice roll with attacker/target portraits that clears before the attack animates. */
export function BattleDiceOverlay({ roll, matchup, mine, quick, confirm = true, hidden = false, gesture, onDone }: {
    roll: DiceRoll;
    matchup: BattleRollMatchup;
    mine: boolean;
    quick: boolean;
    confirm?: boolean;
    hidden?: boolean;
    gesture?: ThrowGesture;
    onDone: () => void;
}) {
    const appearance = roll.appearance ?? DEFAULT_DICE_APPEARANCE;
    const theme = appearance.color;
    const background = appearance.background;
    const natural = roll.values[roll.kept];
    const required = requiredRollFor(roll, matchup.kind);
    const [timing] = useState(() => battleDiceTiming(mine, quick));
    const [initialGesture] = useState(gesture);
    const [phase, setPhase] = useState<'rolling' | 'die' | 'total' | 'outcome'>('rolling');
    const [fallback, setFallback] = useState(false);
    const [celebrating, setCelebrating] = useState(false);
    const canvasRef = useRef<HTMLDivElement>(null);
    const skipRef = useRef<() => void>(() => {});
    const completedRef = useRef(false);
    const doneRef = useRef(onDone);
    doneRef.current = onDone;

    const complete = () => {
        if (completedRef.current) return;
        completedRef.current = true;
        doneRef.current();
    };

    useEffect(() => {
        let disposed = false;
        let landed = false;
        let skipping = false;
        let renderer: DiceRenderer | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const land = () => {
            if (disposed || landed) return;
            landed = true;
            setPhase('die');
            if (natural === 20 && !skipping) {
                playSfx('diceTwenty');
                setCelebrating(true);
                later(() => setCelebrating(false), timing.burstMs);
            } else if (natural === 1) {
                playSfx('diceOne');
            }
            later(() => setPhase('total'), timing.totalDelayMs);
            later(() => setPhase('outcome'), timing.outcomeDelayMs);
        };
        const fail = (error?: unknown) => {
            if (disposed) return;
            if (error) console.warn('3D battle dice unavailable; showing the roll directly.', error);
            renderer?.dispose();
            renderer = undefined;
            setFallback(true);
            land();
        };
        skipRef.current = () => {
            if (disposed || completedRef.current) return;
            skipping = true;
            setCelebrating(false);
            renderer?.finish();
            if (!renderer) setFallback(true);
            landed = true;
            timers.forEach(clearTimeout);
            setPhase('outcome');
            complete();
        };
        // Fallback if WebGL or RAF stalls so the roll still lands cleanly.
        later(() => { if (!landed) fail(); }, 5500);
        void import('../../dice/renderer').then(({ createDiceRenderer }) => {
            if (disposed || landed || !canvasRef.current) return;
            renderer = createDiceRenderer(canvasRef.current, {
                values: roll.values,
                kept: roll.kept,
                theme,
                background,
                duration: timing.throwMs,
                centerDuration: timing.centerMs,
                gesture: initialGesture,
                onImpact: playDiceImpact,
                onLanded: land,
                onError: fail,
            });
        }).catch(fail);
        return () => {
            disposed = true;
            timers.forEach(clearTimeout);
            renderer?.dispose();
        };
    }, [roll, theme, background, natural, timing, initialGesture]);

    // Auto-continue mode advances after the ~2s hold; confirm mode waits for the Continue button.
    useEffect(() => {
        if (confirm || phase !== 'outcome') return;
        const timer = setTimeout(() => complete(), timing.holdMs);
        return () => clearTimeout(timer);
    }, [confirm, phase, timing.holdMs]);

    const revealed = phase !== 'rolling';
    const awaitingContinue = confirm && phase === 'outcome';
    const autoHolding = !confirm && phase === 'outcome';
    const hasMatchup = !!matchup.right;
    const outcomeTone = natural === 20 ? 'is-gold' : roll.success === true ? 'is-good' : roll.success === false ? 'is-bad' : undefined;
    const summary = phase !== 'rolling' ? formatBattleRollSummary(roll, phase) : null;
    const needTarget = required
        ? (roll.target ? `${required.badge} · ${roll.target}` : required.badge)
        : null;
    const cardStyle = {
        ...diceAppearanceStyle(appearance),
        '--hold-ms': `${timing.holdMs}ms`,
    } as CSSProperties;

    return (
        <div
            className={cx('battle-dice-layer', hidden && 'is-hidden')}
            aria-hidden={hidden || undefined}
        >
            <div className="battle-dice-anchor">
                <section
                    className={cx(
                        'battle-dice-card',
                        mine ? 'is-mine' : 'is-other',
                        hasMatchup ? 'has-matchup' : 'is-solo',
                        revealed && natural === 20 && 'is-twenty',
                        revealed && natural === 1 && 'is-one',
                    )}
                    style={cardStyle}
                    aria-label={`${roll.who} · ${matchup.actionLabel}${matchup.right ? ` vs ${matchup.right.name}` : ''}`}
                >
                    <header className="battle-dice-matchup">
                        <MatchupActor actor={matchup.left} side="left" />
                        <div className="battle-dice-action">
                            {(mine || roll.rollMode) && (
                                <div className="battle-dice-badges">
                                    {mine && <span className="battle-dice-callout">Your roll</span>}
                                    {roll.rollMode && <span className="battle-dice-mode">{roll.rollMode}{roll.advantage ? ` · ${roll.advantage}` : ''}</span>}
                                </div>
                            )}
                            <div className="battle-dice-action-line">
                                <ActionIcon kind={matchup.kind} />
                                <strong className="battle-dice-action-label">{matchup.actionLabel}</strong>
                            </div>
                            {matchup.actionSublabel && <span className="battle-dice-action-sub">{matchup.actionSublabel}</span>}
                            {needTarget && (
                                <span className={cx('battle-dice-need', required?.impossible && 'is-impossible')}>
                                    {needTarget}
                                </span>
                            )}
                        </div>
                        {matchup.right ? <MatchupActor actor={matchup.right} side="right" /> : <span className="battle-dice-spacer" aria-hidden="true" />}
                    </header>
                    <div className={cx('battle-dice-stage', roll.values.length > 1 && 'has-two-dice')}>
                        <div className="battle-dice-canvas" ref={canvasRef} />
                        {fallback && (
                            <div className="battle-dice-fallback" aria-hidden="true">
                                {roll.values.map((value, i) => (
                                    <span key={i} className={i === roll.kept ? 'is-kept' : ''}>{value}</span>
                                ))}
                            </div>
                        )}
                        {celebrating && <NaturalTwentyBurst duration={timing.burstMs} />}
                        <div className="battle-dice-result-slot">
                            <div className={cx('battle-dice-result-box', summary && 'is-visible', outcomeTone)} role="status" aria-live="polite" aria-atomic="true">
                                {summary && (
                                    <>
                                        <div className="battle-dice-verdict">
                                            <strong className={cx('battle-dice-total', outcomeTone)}>{summary.headline}</strong>
                                            {summary.outcome && (
                                                <span className={cx('battle-dice-outcome', roll.success ? 'is-success' : 'is-failure', natural === 20 && 'is-gold')}>
                                                    {summary.outcome}
                                                </span>
                                            )}
                                        </div>
                                        <span className="battle-dice-breakdown">{summary.breakdown}</span>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                    {(confirm || phase !== 'outcome') && (
                        <div className="battle-dice-footer">
                            {awaitingContinue ? (
                                <button
                                    type="button"
                                    className={cx('battle-dice-continue', outcomeTone)}
                                    onClick={complete}
                                >
                                    Continue <span aria-hidden="true">→</span>
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="battle-dice-skip"
                                    onClick={() => skipRef.current()}
                                    aria-label="Skip dice roll"
                                >
                                    Skip
                                </button>
                            )}
                        </div>
                    )}
                    {!confirm && (
                        <div className="battle-dice-progress" aria-hidden="true">
                            {autoHolding && <span className={cx('battle-dice-progress-bar', outcomeTone)} />}
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}
