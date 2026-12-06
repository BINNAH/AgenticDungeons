import { useEffect, useRef, useState } from 'react';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { playDiceImpact, unlockSfx } from '../audio/sfx';
import { Button } from '../components/ui';
import { useSettings } from '../store/settings';
import type { ThrowGesture } from './gesture';
import { reducedDiceMotion } from './presentation';
import type { DiceRenderer } from './renderer';
import { ThrowSurface } from './ThrowSurface';
import { diceAppearanceStyle } from './themes';
import { DiceLandingEffects } from './DiceLandingEffects';
import { RollTable } from './RollTable';
import './dice.css';

/** Local test rolls never enter the gameplay presentation queue or send actions. */
export function DiceAppearancePreview({ who, appearance }: { who: string; appearance: DiceAppearance }) {
    const mode = useSettings(s => s.dice);
    const canvas = useRef<HTMLDivElement>(null);
    const serial = useRef(0);
    const [attempt, setAttempt] = useState<{ id: number; value: number; gesture?: ThrowGesture } | null>(null);
    const [rolling, setRolling] = useState(false);
    const [fallback, setFallback] = useState(true);
    const { color, background } = appearance;
    const roll = { who, label: 'Style preview', values: [attempt?.value ?? 20], kept: 0, appearance };

    useEffect(() => {
        if (!attempt) return;
        if (mode === 'off' || reducedDiceMotion()) {
            setFallback(true); setRolling(false);
            return;
        }
        let disposed = false, landed = false;
        let renderer: DiceRenderer | undefined;
        setRolling(true); setFallback(false);
        const land = () => {
            if (disposed || landed) return;
            landed = true;
            clearTimeout(timer);
            setRolling(false);
        };
        const fail = () => {
            if (disposed) return;
            renderer?.dispose(); renderer = undefined;
            setFallback(true); land();
        };
        // Loading or graphics failures still reveal a result and allow another roll.
        const timer = setTimeout(fail, 5000);
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const updateMotion = () => { if (media.matches) fail(); };
        media.addEventListener('change', updateMotion);
        void import('./renderer').then(({ createDiceRenderer }) => {
            if (disposed || landed || !canvas.current) return;
            renderer = createDiceRenderer(canvas.current, {
                values: [attempt.value], kept: 0, theme: color, background, sharedTable: true,
                duration: mode === 'quick' ? 650 : 1650, centerDuration: mode === 'quick' ? 300 : 850,
                gesture: attempt.gesture, onImpact: playDiceImpact, onLanded: land, onError: fail,
            });
        }).catch(fail);
        return () => {
            disposed = true;
            clearTimeout(timer);
            media.removeEventListener('change', updateMotion);
            renderer?.dispose();
        };
    }, [attempt, color, background, mode]);

    const throwDice = (gesture?: ThrowGesture) => {
        if (rolling) return;
        unlockSfx();
        setRolling(true);
        setAttempt({ id: ++serial.current, value: Math.floor(Math.random() * 20) + 1, gesture });
    };

    return <section className="dice-tray dice-appearance-preview" style={diceAppearanceStyle(appearance)} aria-label={`${who} · Style preview`}>
        <header className="dice-tray-heading">
            <div><span className="dice-tray-eyebrow">Style preview</span><p><strong>{who}</strong></p></div>
            <Button size="sm" tone="amber" disabled={rolling} onClick={() => throwDice()}>{rolling ? 'Rolling…' : 'Roll d20'}</Button>
        </header>
        <RollTable roll={attempt ? roll : undefined} phase={rolling ? 'rolling' : 'outcome'}>
            <div className="dice-tray-canvas" key={attempt?.id ?? 0} ref={canvas} />
            {attempt && fallback && !rolling && <div className="dice-tray-fallback" aria-hidden="true"><span className="is-kept">{roll.values[0]}</span></div>}
            <DiceLandingEffects value={roll.values[0]} landed={!!attempt && !rolling} duration={mode === 'quick' ? 600 : 1100} />
            {!rolling && <ThrowSurface onThrow={throwDice} empty={!attempt} dice="1d20" theme={color} showHint={false} />}
        </RollTable>
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {!attempt ? 'Ready to roll d20' : rolling ? 'Rolling d20' : `Rolled ${roll.values[0]}`}
        </span>
    </section>;
}
