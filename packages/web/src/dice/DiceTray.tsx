import { useEffect, useId, useRef, useState } from 'react';
import { playDiceImpact, playSfx } from '../audio/sfx';
import { IconChevronDown } from '../components/icons';
import { finishAnimation, useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { clearThrow, dismissDice, finishDice, minimizeDice, presentDice, reducedDiceMotion, resetDice, throwForTool, useDiceTray, type DicePresentation } from './presentation';
import { DiceResult } from './DiceResult';
import { CheckTarget } from './CheckTarget';
import { NaturalTwentyBurst } from './NaturalTwentyBurst';
import type { DiceRenderer } from './renderer';
import { skillRoll } from './rolls';
import type { ThrowGesture } from './gesture';
import { ThrowSurface } from './ThrowSurface';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { diceAppearanceStyle } from './themes';
import './dice.css';

/** Skill checks run outside the virtualized transcript, including when scrolled away. */
function SkillRollPlayback() {
    const key = useAnimations(s => s.queue[0]);
    const item = usePlay(s => s.items.find(item => item.key === key));
    const enabled = useSettings(s => s.dice !== 'off');
    useEffect(() => {
        if (!key || item?.kind !== 'tool' || item.name !== 'skill_check' || item.events.some(e => e.type !== 'text')) return;
        const roll = skillRoll(item.result, item.diceAppearance);
        if (!roll || !enabled || reducedDiceMotion()) { clearThrow(key); finishAnimation(key); return; }
        let active = true;
        const presentation = presentDice(roll, throwForTool(key));
        void presentation.done.then(() => { clearThrow(key); if (active) finishAnimation(key); });
        return () => { active = false; presentation.cancel(); };
    }, [key, item, enabled]);
    return null;
}

export function DiceTray({ playback = true, onThrow, appearance = DEFAULT_DICE_APPEARANCE }: { playback?: boolean; onThrow?: (gesture?: ThrowGesture) => void; appearance?: DiceAppearance }) {
    const playerRoll = usePlay(s => playback ? s.playerRoll : null);
    const job = useDiceTray(s => s.queue[0] ?? (playback && playerRoll ? null : s.last));
    const pending = useDiceTray(s => s.queue.length > 0);
    const mode = useSettings(s => s.dice);
    const theme = job?.roll.appearance?.color ?? appearance.color;
    useEffect(() => {
        if (mode === 'off' || reducedDiceMotion()) return;
        let active = true;
        const warm = () => { void import('./renderer').then(module => { if (active) module.prepareDiceAssets(theme); }).catch(() => {}); };
        const idle = typeof requestIdleCallback === 'function';
        const token = idle ? requestIdleCallback(warm, { timeout: 1000 }) : window.setTimeout(warm, 150);
        return () => { active = false; if (idle) cancelIdleCallback(token); else clearTimeout(token); };
    }, [mode, theme]);
    // Gameplay floats briefly; the interactive playground keeps its table ready.
    useEffect(() => {
        if (!playback || pending || !job) return;
        const timer = setTimeout(() => dismissDice(job.id), 5000);
        return () => clearTimeout(timer);
    }, [playback, pending, job]);
    useEffect(() => {
        if (mode === 'off') resetDice();
    }, [mode]);
    useEffect(() => {
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => { if (media.matches) resetDice(); };
        media.addEventListener('change', update);
        return () => { media.removeEventListener('change', update); resetDice(); };
    }, []);
    return <>{playback && <SkillRollPlayback />}{mode !== 'off' && (job
        ? <TrayRoll key={job.id} job={job} interactive={!!onThrow} onThrow={!pending ? onThrow : undefined} />
        : onThrow && <section className="dice-tray dice-tray-ready" style={diceAppearanceStyle(appearance)} aria-label="Ready to throw dice">
            <header className="dice-tray-heading"><div><span className="dice-tray-eyebrow">Your throw</span><p><strong>The table is ready.</strong></p></div></header>
            <div className="dice-tray-stage has-throw"><ThrowSurface onThrow={onThrow} empty /></div>
        </section>)}</>;
}

function TrayRoll({ job, interactive, onThrow }: { job: DicePresentation; interactive: boolean; onThrow?: (gesture?: ThrowGesture) => void }) {
    const { roll } = job;
    // Finish the current toss consistently; appearance/speed changes apply next roll.
    const [{ dice: mode }] = useState(useSettings.getState);
    const appearance = roll.appearance ?? DEFAULT_DICE_APPEARANCE;
    const theme = appearance.color, background = appearance.background;
    const canvas = useRef<HTMLDivElement>(null);
    const skip = useRef<() => void>(() => {});
    const minimized = useDiceTray(s => s.minimized);
    const stageId = useId();
    const [phase, setPhase] = useState<'rolling' | 'die' | 'total' | 'outcome'>('rolling');
    const [fallback, setFallback] = useState(false);
    const [celebrating, setCelebrating] = useState(false);
    const burstMs = mode === 'quick' ? 600 : 1100;
    const natural = roll.values[roll.kept];
    const dc = roll.target?.match(/^DC (-?\d+(?:\.\d+)?)$/)?.[1];
    useEffect(() => {
        let disposed = false, landed = false, skipping = false;
        let renderer: DiceRenderer | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const land = () => {
            if (disposed || landed) return;
            landed = true; setPhase('die');
            if (natural === 20 && !skipping) {
                playSfx('diceTwenty');
                setCelebrating(true);
                later(() => setCelebrating(false), burstMs);
            }
            else if (natural === 1) playSfx('diceOne');
            const quick = mode === 'quick';
            later(() => setPhase('total'), quick ? 120 : 280);
            later(() => setPhase('outcome'), quick ? 250 : 550);
            later(() => finishDice(job.id), quick ? 650 : 1150);
        };
        const fail = (error?: unknown) => {
            if (disposed) return;
            if (error) console.warn('3D dice unavailable; showing the roll directly.', error);
            renderer?.dispose(); renderer = undefined;
            setFallback(true); land();
        };
        skip.current = () => {
            if (disposed) return;
            skipping = true;
            setCelebrating(false);
            renderer?.finish();
            if (!renderer) setFallback(true);
            landed = true;
            timers.forEach(clearTimeout);
            setPhase('outcome');
            finishDice(job.id);
        };
        if (reducedDiceMotion()) { finishDice(job.id); return; }
        // Loading/GPU failures fall back to readable results, never a stuck roll.
        later(() => { if (!landed) fail(); }, 5000);
        void import('./renderer').then(({ createDiceRenderer }) => {
            if (disposed || landed || !canvas.current) return;
            renderer = createDiceRenderer(canvas.current, { values: roll.values, kept: roll.kept, theme, background,
                duration: mode === 'quick' ? 650 : 1650, centerDuration: mode === 'quick' ? 300 : 850,
                gesture: job.gesture, onImpact: playDiceImpact, onLanded: land, onError: fail });
        }).catch(fail);
        return () => { disposed = true; timers.forEach(clearTimeout); renderer?.dispose(); };
    }, [job, mode, theme, background, natural, burstMs]);
    const revealed = phase !== 'rolling';
    return (
        <section className={`dice-tray${minimized ? ' is-minimized' : ''}${revealed && natural === 20 ? ' is-twenty' : ''}${revealed && natural === 1 ? ' is-one' : ''}`}
            style={diceAppearanceStyle(appearance)} data-dice-color={theme} data-dice-background={background} aria-label={`${roll.who} · ${roll.label}`}>
            <header className="dice-tray-heading">
                <div><span className="dice-tray-eyebrow">{roll.rollMode ? `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}` : 'Let fate decide'}</span>
                    <p><strong>{roll.who}</strong><span> · {roll.label}</span></p></div>
                <div className="dice-tray-controls">
                    {phase !== 'outcome' && <button type="button" onClick={() => skip.current()} aria-label="Skip dice animation">Skip</button>}
                    <button type="button" onClick={() => minimizeDice(!minimized)} aria-label={minimized ? 'Expand dice tray' : 'Minimize dice tray'}
                        aria-expanded={!minimized} aria-controls={stageId}>{minimized ? 'Expand' : 'Minimize'}
                        <IconChevronDown size={14} className={minimized ? 'dice-tray-chevron is-up' : 'dice-tray-chevron'} /></button>
                </div>
            </header>
            {dc !== undefined && roll.modifier !== undefined && <CheckTarget dc={Number(dc)} modifier={roll.modifier} />}
            <div id={stageId} className={`dice-tray-stage${interactive ? ' has-throw' : ''}`} hidden={minimized}>
                <div className="dice-tray-canvas" ref={canvas} />
                {!revealed && <span className="dice-tray-rolling">Rolling {roll.values.length > 1 ? '2d20' : 'd20'}…</span>}
                {fallback && <div className="dice-tray-fallback" aria-hidden="true">{roll.values.map((value, i) =>
                    <span key={i} className={i === roll.kept ? 'is-kept' : ''}>{value}</span>)}</div>}
                {celebrating && <NaturalTwentyBurst duration={burstMs} />}
                {onThrow && phase === 'outcome' && <ThrowSurface onThrow={onThrow} />}
            </div>
            <DiceResult roll={roll} phase={phase} />
        </section>
    );
}
