import { useEffect, useRef, useState } from 'react';
import { playDiceImpact, playSfx } from '../audio/sfx';
import { finishAnimation, useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { finishDice, presentDice, reducedDiceMotion, resetDice, useDiceTray, type DicePresentation } from './presentation';
import { skillRoll } from './rolls';
import './dice.css';

/** Skill checks run outside the virtualized transcript, including when scrolled away. */
function SkillRollPlayback() {
    const key = useAnimations(s => s.queue[0]);
    const item = usePlay(s => s.items.find(item => item.key === key));
    const enabled = useSettings(s => s.dice !== 'off');
    useEffect(() => {
        if (!key || item?.kind !== 'tool' || item.name !== 'skill_check' || item.events.some(e => e.type !== 'text')) return;
        const roll = skillRoll(item.result);
        if (!roll || !enabled || reducedDiceMotion()) { finishAnimation(key); return; }
        let active = true;
        const presentation = presentDice(roll);
        void presentation.done.then(() => { if (active) finishAnimation(key); });
        return () => { active = false; presentation.cancel(); };
    }, [key, item, enabled]);
    return null;
}

export function DiceTray() {
    const job = useDiceTray(s => s.queue[0]);
    const mode = useSettings(s => s.dice);
    useEffect(() => {
        if (mode === 'off') resetDice();
    }, [mode]);
    useEffect(() => {
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => { if (media.matches) resetDice(); };
        media.addEventListener('change', update);
        return () => { media.removeEventListener('change', update); resetDice(); };
    }, []);
    return <><SkillRollPlayback />{job && mode !== 'off' && <TrayRoll key={job.id} job={job} />}</>;
}

function TrayRoll({ job }: { job: DicePresentation }) {
    const { roll } = job;
    // Finish the current toss consistently; appearance/speed changes apply next roll.
    const [{ dice: mode, diceTheme: theme }] = useState(useSettings.getState);
    const canvas = useRef<HTMLDivElement>(null);
    const [phase, setPhase] = useState<'rolling' | 'die' | 'total' | 'outcome'>('rolling');
    const [fallback, setFallback] = useState(false);
    const natural = roll.values[roll.kept];
    useEffect(() => {
        let disposed = false, landed = false;
        let cleanup: (() => void) | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const land = () => {
            if (disposed || landed) return;
            landed = true; setPhase('die');
            if (natural === 20) playSfx('diceTwenty');
            else if (natural === 1) playSfx('diceOne');
            const quick = mode === 'quick';
            later(() => setPhase('total'), quick ? 120 : 280);
            later(() => setPhase('outcome'), quick ? 250 : 550);
            later(() => finishDice(job.id), quick ? 650 : 1150);
        };
        const fail = (error?: unknown) => {
            if (disposed || landed) return;
            if (error) console.warn('3D dice unavailable; showing the roll directly.', error);
            cleanup?.(); cleanup = undefined;
            setFallback(true); land();
        };
        if (reducedDiceMotion()) { finishDice(job.id); return; }
        // Loading/GPU failures fall back to readable results, never a stuck roll.
        later(fail, 5000);
        void import('./renderer').then(({ createDiceRenderer }) => {
            if (disposed || landed || !canvas.current) return;
            cleanup = createDiceRenderer(canvas.current, { values: roll.values, kept: roll.kept, theme,
                duration: mode === 'quick' ? 650 : 1650, onImpact: playDiceImpact, onLanded: land, onError: fail });
        }).catch(fail);
        return () => { disposed = true; timers.forEach(clearTimeout); cleanup?.(); };
    }, [job, mode, theme, natural]);
    const revealed = phase !== 'rolling';
    const total = phase === 'total' || phase === 'outcome';
    return (
        <section className={`dice-tray${revealed && natural === 20 ? ' is-twenty' : ''}${revealed && natural === 1 ? ' is-one' : ''}`}
            aria-label={`${roll.who} · ${roll.label}`}>
            <header className="dice-tray-heading">
                <div><span className="dice-tray-eyebrow">{roll.rollMode ? `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}` : 'Let fate decide'}</span>
                    <p><strong>{roll.who}</strong><span> · {roll.label}</span></p></div>
                <button type="button" onClick={() => finishDice(job.id)} aria-label="Skip dice animation">Skip <span aria-hidden="true">↗</span></button>
            </header>
            <div className="dice-tray-stage">
                <div className="dice-tray-canvas" ref={canvas} />
                {!revealed && <span className="dice-tray-rolling">Rolling {roll.values.length > 1 ? '2d20' : 'd20'}…</span>}
                {fallback && <div className="dice-tray-fallback" aria-hidden="true">{roll.values.map((value, i) =>
                    <span key={i} className={i === roll.kept ? 'is-kept' : ''}>{value}</span>)}</div>}
            </div>
            <div className="dice-tray-result" role="status" aria-live="polite" aria-atomic="true">
                {revealed ? <>
                    <span className="dice-tray-natural">{natural}</span>
                    {roll.values.length > 1 && <span className="dice-tray-kept">kept</span>}
                    {total && roll.modifier !== undefined && <span className="dice-tray-math">{roll.modifier >= 0 ? '+' : '−'} {Math.abs(roll.modifier)} <span>=</span> <strong>{roll.total}</strong></span>}
                    {total && roll.target && <span className="dice-tray-target">vs {roll.target}</span>}
                    {phase === 'outcome' && <>
                        {roll.outcome && <span className={`dice-tray-outcome ${roll.success ? 'is-success' : 'is-failure'}`}>{roll.outcome}</span>}
                        {(natural === 20 || natural === 1) && <span className="dice-tray-special">Natural {natural}{natural === 20 ? '!' : ''}</span>}
                    </>}
                </> : <span className="dice-tray-suspense">A little luck goes a long way.</span>}
            </div>
        </section>
    );
}
