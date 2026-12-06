import { useEffect, useRef, useState } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { playDiceImpact } from '../../audio/sfx';
import { DiceLandingEffects } from '../../dice/DiceLandingEffects';
import { automaticThrow, type ThrowGesture } from '../../dice/gesture';
import type { DiceRenderer } from '../../dice/renderer';
import { diceNotation, diceSum, keptDice, singleD20, type DiceRoll } from '../../dice/rolls';
import { diceAppearanceStyle } from '../../dice/themes';
import { RollCountdown, ROLL_HOLD_MS, useRollCountdown } from '../../dice/useRollCountdown';
import { diceSnapshotKey } from '../../dice/snapshots';
import { useAiRollPreparation } from '../../dice/use-roll-preparation';
import { cx } from '../ui';
import { BattleDiceFrame } from './BattleDiceFrame';
import type { Side } from './battle';
import '../../dice/dice.css';

export type BattleRollKind = 'melee' | 'ranged' | 'spell' | 'save' | 'death_save' | 'damage';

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

/** Faster throws still leave four seconds to read the final result. */
export function battleDiceTiming(mine: boolean, quick: boolean): BattleDiceTimings {
    if (quick) {
        return mine
            ? { throwMs: 640, centerMs: 300, totalDelayMs: 130, outcomeDelayMs: 250, holdMs: ROLL_HOLD_MS, dockDelayMs: 250 + ROLL_HOLD_MS, burstMs: 680 }
            : { throwMs: 520, centerMs: 240, totalDelayMs: 100, outcomeDelayMs: 200, holdMs: ROLL_HOLD_MS, dockDelayMs: 200 + ROLL_HOLD_MS, burstMs: 600 };
    }
    return mine
        ? { throwMs: 1500, centerMs: 740, totalDelayMs: 320, outcomeDelayMs: 640, holdMs: ROLL_HOLD_MS, dockDelayMs: 640 + ROLL_HOLD_MS, burstMs: 1250 }
        : { throwMs: 1200, centerMs: 580, totalDelayMs: 260, outcomeDelayMs: 540, holdMs: ROLL_HOLD_MS, dockDelayMs: 540 + ROLL_HOLD_MS, burstMs: 1100 };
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

export interface BattleRollSummary {
    headline: string;
    outcome?: string;
    breakdown: string;
}

/** Build a scannable two-level summary: hero total + verdict, with quiet uniform breakdown. */
export function formatBattleRollSummary(roll: DiceRoll, phase: 'die' | 'total' | 'outcome'): BattleRollSummary {
    const natural = diceSum(roll);
    const showTotal = phase === 'total' || phase === 'outcome';
    const headline = String(showTotal && roll.total !== undefined ? roll.total : natural);
    const outcome = phase === 'outcome' ? roll.outcome : undefined;
    if (!singleD20(roll)) {
        const modifier = showTotal && roll.modifier ? ` ${fmtMod(roll.modifier)}` : '';
        return { headline, outcome, breakdown: `${diceNotation(roll)} · ${keptDice(roll).map(i => roll.values[i]).join(' + ')}${modifier}` };
    }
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
export function BattleDiceOverlay({ roll, matchup, mine, quick, confirm = false, hidden = false, gesture, onDone }: {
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
    const isD20 = singleD20(roll);
    const required = requiredRollFor(roll, matchup.kind);
    const preparing = useAiRollPreparation(roll.who, !mine, diceSnapshotKey(roll));
    const [{ timing, initialGesture }] = useState(() => {
        const timing = battleDiceTiming(mine, quick);
        const toss = !mine && !gesture ? automaticThrow() : undefined;
        return {
            timing: toss ? { ...timing, throwMs: timing.throwMs * toss.durationScale, centerMs: timing.centerMs * toss.durationScale } : timing,
            initialGesture: gesture ?? toss?.gesture,
        };
    });
    const [phase, setPhase] = useState<'rolling' | 'die' | 'total' | 'outcome'>('rolling');
    const [fallback, setFallback] = useState(false);
    const [skipped, setSkipped] = useState(false);
    const canvasRef = useRef<HTMLDivElement>(null);
    const cardRef = useRef<HTMLElement>(null);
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
        if (preparing) return;
        let disposed = false;
        let landed = false;
        let renderer: DiceRenderer | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const land = () => {
            if (disposed || landed) return;
            landed = true;
            setPhase('die');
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
            setSkipped(true);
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
                sides: roll.sides,
                keptIndices: roll.keptIndices,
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
    }, [roll, theme, background, timing, initialGesture, preparing]);

    const countdown = useRollCountdown(!confirm && phase === 'outcome', complete, cardRef, !hidden, timing.holdMs);

    const revealed = phase !== 'rolling';
    const autoHolding = !confirm && phase === 'outcome';
    const outcomeTone = isD20 && natural === 20 ? 'is-gold' : roll.success === true ? 'is-good' : roll.success === false ? 'is-bad' : undefined;
    const summary = phase !== 'rolling' ? formatBattleRollSummary(roll, phase) : null;
    const needTarget = required
        ? (roll.target ? `${required.badge} · ${roll.target}` : required.badge)
        : null;
    return (
        <BattleDiceFrame cardRef={cardRef} matchup={matchup} mine={mine} appearance={appearance} hidden={hidden} {...countdown.interaction}
            className={cx(revealed && isD20 && natural === 20 && 'is-twenty', revealed && isD20 && natural === 1 && 'is-one')}
            mode={roll.rollMode ? `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}` : undefined}
            target={needTarget && <span className={cx('battle-dice-need', required?.impossible && 'is-impossible')}>{needTarget}</span>}
            footer={<>
                {autoHolding && <RollCountdown countdown={countdown} />}
                {phase === 'outcome'
                    ? <button type="button" className={cx('battle-dice-continue', outcomeTone)} onClick={complete}>Continue <span aria-hidden="true">→</span></button>
                    : <button type="button" className="battle-dice-skip" disabled={preparing} onClick={() => skipRef.current()} aria-label="Skip dice roll">Skip</button>}
            </>}>
            <div className={cx('battle-dice-stage', roll.values.length > 1 && 'has-two-dice')}>
                <div className="battle-dice-canvas" ref={canvasRef} />
                {preparing && <span className="dice-tray-rolling" role="status">Preparing to roll {diceNotation(roll)}…</span>}
                {fallback && (
                    <div className="battle-dice-fallback" aria-hidden="true">
                        {roll.values.map((value, i) => (
                            <span key={i} className={keptDice(roll).includes(i) ? 'is-kept' : ''}>{value}<small> d{roll.sides?.[i] ?? 20}</small></span>
                        ))}
                    </div>
                )}
                <DiceLandingEffects value={natural} sides={roll.sides?.[roll.kept]} count={keptDice(roll).length} landed={revealed && !skipped} duration={timing.burstMs} />
                <div className="battle-dice-result-slot">
                    <div className={cx('battle-dice-result-box', summary && 'is-visible', outcomeTone)} role="status" aria-live="polite" aria-atomic="true">
                        {summary && (
                            <>
                                <div className="battle-dice-verdict">
                                    <strong className={cx('battle-dice-total', outcomeTone)}>{summary.headline}</strong>
                                    {summary.outcome && (
                                        <span className={cx('battle-dice-outcome', roll.success === true && 'is-success', roll.success === false && 'is-failure', isD20 && natural === 20 && 'is-gold')}>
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
        </BattleDiceFrame>
    );
}
