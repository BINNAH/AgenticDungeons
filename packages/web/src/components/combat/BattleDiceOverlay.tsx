import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { playDiceImpact, playSfx } from '../../audio/sfx';
import { DiceResult } from '../../dice/DiceResult';
import { NaturalTwentyBurst } from '../../dice/NaturalTwentyBurst';
import type { DiceRenderer } from '../../dice/renderer';
import type { DiceRoll } from '../../dice/rolls';
import { diceAppearanceStyle } from '../../dice/themes';
import { cx } from '../ui';
import '../../dice/dice.css';

export interface BattleDiceTimings {
    throwMs: number;
    centerMs: number;
    totalDelayMs: number;
    outcomeDelayMs: number;
    dockDelayMs: number;
    dockMs: number;
    burstMs: number;
}

/** Your rolls get a brief hero beat; other combatants stay crisp and unobtrusive. */
export function battleDiceTiming(mine: boolean, quick: boolean): BattleDiceTimings {
    if (quick) {
        return mine
            ? { throwMs: 520, centerMs: 240, totalDelayMs: 90, outcomeDelayMs: 180, dockDelayMs: 380, dockMs: 220, burstMs: 550 }
            : { throwMs: 400, centerMs: 180, totalDelayMs: 70, outcomeDelayMs: 140, dockDelayMs: 290, dockMs: 200, burstMs: 500 };
    }
    return mine
        ? { throwMs: 1250, centerMs: 620, totalDelayMs: 220, outcomeDelayMs: 420, dockDelayMs: 860, dockMs: 380, burstMs: 950 }
        : { throwMs: 900, centerMs: 430, totalDelayMs: 150, outcomeDelayMs: 300, dockDelayMs: 580, dockMs: 340, burstMs: 800 };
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

/** Compact, battlefield-scoped 3D dice roll that flies to the roller's head before the attack animates. */
export function BattleDiceOverlay({ roll, mine, quick, hidden = false, getTargetElement, onDone }: {
    roll: DiceRoll;
    mine: boolean;
    quick: boolean;
    hidden?: boolean;
    getTargetElement: () => HTMLElement | null;
    onDone: () => void;
}) {
    const appearance = roll.appearance ?? DEFAULT_DICE_APPEARANCE;
    const theme = appearance.color;
    const background = appearance.background;
    const natural = roll.values[roll.kept];
    const [timing] = useState(() => battleDiceTiming(mine, quick));
    const [phase, setPhase] = useState<'rolling' | 'die' | 'total' | 'outcome' | 'docking'>('rolling');
    const [fallback, setFallback] = useState(false);
    const [celebrating, setCelebrating] = useState(false);
    const [flight, setFlight] = useState<DockFlight | null>(null);
    const layerRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLDivElement>(null);
    const skipRef = useRef<() => void>(() => {});
    const targetRef = useRef(getTargetElement);
    targetRef.current = getTargetElement;
    const doneRef = useRef(onDone);
    doneRef.current = onDone;

    useEffect(() => {
        let disposed = false;
        let landed = false;
        let completed = false;
        let skipping = false;
        let renderer: DiceRenderer | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const finish = () => {
            if (disposed || completed) return;
            completed = true;
            doneRef.current();
        };
        const beginDock = () => {
            if (disposed || completed) return;
            const layer = layerRef.current?.getBoundingClientRect();
            const origin = stageRef.current?.getBoundingClientRect();
            if (!layer || !origin || layer.width <= 0 || layer.height <= 0) {
                finish();
                return;
            }
            const target = targetRef.current()?.getBoundingClientRect() ?? null;
            setFlight(computeDockFlight(layer, origin, target));
            setPhase('docking');
            later(finish, timing.dockMs);
        };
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
            later(beginDock, timing.dockDelayMs);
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
            if (disposed || completed) return;
            skipping = true;
            setCelebrating(false);
            renderer?.finish();
            timers.forEach(clearTimeout);
            finish();
        };
        // Safety timeouts ensure combat playback can never stall if WebGL or RAF pauses.
        later(() => { if (!landed) fail(); }, 4500);
        later(finish, 12_000);
        void import('../../dice/renderer').then(({ createDiceRenderer }) => {
            if (disposed || landed || !canvasRef.current) return;
            renderer = createDiceRenderer(canvasRef.current, {
                values: roll.values,
                kept: roll.kept,
                theme,
                background,
                duration: timing.throwMs,
                centerDuration: timing.centerMs,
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
    }, [roll, theme, background, natural, timing]);

    const revealed = phase !== 'rolling';
    const docking = phase === 'docking';
    const resultPhase = phase === 'docking' ? 'outcome' : phase;
    const cardStyle = {
        ...diceAppearanceStyle(appearance),
        '--dock-ms': `${timing.dockMs}ms`,
        ...(flight ? {
            '--dock-card-x': `${Math.round(flight.dx * 0.28)}px`,
            '--dock-card-y': `${Math.round(flight.dy * 0.28)}px`,
        } : {}),
    } as CSSProperties;

    return (
        <div
            ref={layerRef}
            className={cx('battle-dice-layer', hidden && 'is-hidden')}
            aria-hidden={hidden || undefined}
        >
            <section
                className={cx(
                    'battle-dice-card',
                    mine ? 'is-mine' : 'is-other',
                    docking && 'is-docking',
                    revealed && natural === 20 && 'is-twenty',
                    revealed && natural === 1 && 'is-one',
                )}
                style={cardStyle}
                aria-label={`${roll.who} · ${roll.label}`}
            >
                <header className="battle-dice-header">
                    <div className="battle-dice-title">
                        {mine && <span className="battle-dice-callout">Your roll</span>}
                        {roll.rollMode && <span className="battle-dice-mode">{roll.rollMode}{roll.advantage ? ` · ${roll.advantage}` : ''}</span>}
                        <p className="battle-dice-subject">
                            <strong>{roll.who}</strong>
                            <span> · {roll.label}</span>
                        </p>
                    </div>
                    {!docking && (
                        <button type="button" className="battle-dice-skip" onClick={() => skipRef.current()} aria-label="Skip dice roll">
                            Skip
                        </button>
                    )}
                </header>
                <div ref={stageRef} className="battle-dice-stage">
                    <div className="battle-dice-canvas" ref={canvasRef} />
                    {!revealed && <span className="battle-dice-rolling">Rolling {roll.values.length > 1 ? '2d20' : 'd20'}…</span>}
                    {fallback && (
                        <div className="battle-dice-fallback" aria-hidden="true">
                            {roll.values.map((value, i) => (
                                <span key={i} className={i === roll.kept ? 'is-kept' : ''}>{value}</span>
                            ))}
                        </div>
                    )}
                    {celebrating && !docking && <NaturalTwentyBurst duration={timing.burstMs} />}
                </div>
                <div className="battle-dice-result-wrap">
                    {revealed ? (
                        <DiceResult roll={roll} phase={resultPhase} />
                    ) : (
                        <div className="battle-dice-rolling-note" aria-hidden="true">
                            {roll.target ? `Rolling vs ${roll.target}` : 'Rolling…'}
                        </div>
                    )}
                </div>
            </section>
            {docking && flight && (
                <div
                    className="battle-dice-flight"
                    aria-hidden="true"
                    style={{
                        left: `${flight.startX}px`,
                        top: `${flight.startY}px`,
                        '--flight-dx': `${flight.dx}px`,
                        '--flight-dy': `${flight.dy}px`,
                        '--flight-arc-y': `${flight.arcY}px`,
                        '--dock-ms': `${timing.dockMs}ms`,
                    } as CSSProperties}
                >
                    <BattleDieBadge value={natural} total={roll.total} appearance={appearance} flying />
                </div>
            )}
        </div>
    );
}
