/**
 * The die itself: idle "?", tumbling random faces, then it lands on the
 * real result (gold burst on a natural 20, a shake on a natural 1).
 */
import { useEffect, useRef, useState } from 'react';
import { cx } from '../ui';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { diceBackgrounds, diceThemes } from '../../dice/themes';
import { DiceLandingEffects } from '../../dice/DiceLandingEffects';

export function DiceAnimation({ value, sides, count = 1, phase, onLanded, tumbleMs = 1300 }: {
    value: number;
    sides: number;
    count?: number;
    phase: 'idle' | 'rolling' | 'landed';
    onLanded?: () => void;
    tumbleMs?: number;
}) {
    const [face, setFace] = useState('?');
    const [landed, setLanded] = useState(false);
    const landedCb = useRef(onLanded);
    landedCb.current = onLanded;

    const nat20 = value === 20 && sides === 20 && count === 1;
    const nat1 = value === 1 && sides === 20 && count === 1;

    useEffect(() => {
        if (phase === 'idle') { setFace('?'); setLanded(false); return; }
        if (phase === 'landed') { setFace(String(value)); setLanded(true); return; }
        setLanded(false);
        const max = sides * count;
        const spin = setInterval(() => setFace(String(count + Math.floor(Math.random() * (max - count + 1)))), 60);
        const land = setTimeout(() => {
            clearInterval(spin);
            setFace(String(value));
            setLanded(true);
            landedCb.current?.();
        }, tumbleMs);
        return () => { clearInterval(spin); clearTimeout(land); };
    }, [phase, value, sides, count, tumbleMs]);

    return (
        <div className="flex flex-col items-center gap-1">
            <span className="text-[10px] uppercase tracking-wider text-dim font-medium">{count > 1 ? `${count}d${sides}` : `d${sides}`}</span>
            <div className={cx(
                'relative w-20 h-20 rounded-xl flex items-center justify-center text-3xl font-bold select-none border-2 transition-colors duration-200',
                phase === 'idle' && 'bg-surface2 border-line text-dim',
                phase === 'rolling' && !landed && 'bg-surface2 border-yellow-500/40 text-yellow-300 dice-tumble',
                landed && nat20 && 'bg-yellow-500/20 border-yellow-400 text-yellow-300 dice-land dice-glow',
                landed && nat1 && 'bg-red-500/20 border-red-400 text-red-400 dice-shake',
                landed && !nat20 && !nat1 && 'bg-surface2 border-accent text-ink dice-land',
            )}>
                {face}
                <DiceLandingEffects value={value} sides={sides} count={count} landed={landed} compact />
            </div>
            {landed && nat20 && <span className="text-[11px] font-bold text-yellow-300 uppercase tracking-wider animate-pulse">Natural 20!</span>}
            {landed && nat1 && <span className="text-[11px] font-bold text-red-400 uppercase tracking-wider">Natural 1</span>}
        </div>
    );
}

/** A small inline die that tumbles for `delay` ms, then shows the value. */
export function InlineDie({ value, sides = 20, delay = 0, appearance }: { value: number; sides?: number; delay?: number; appearance?: DiceAppearance }) {
    const [rolling, setRolling] = useState(delay > 0);
    const [face, setFace] = useState(delay > 0 ? 1 + Math.floor(Math.random() * sides) : value);
    useEffect(() => {
        if (delay === 0) { setFace(value); setRolling(false); return; }
        const spin = setInterval(() => setFace(1 + Math.floor(Math.random() * sides)), 60);
        const stop = setTimeout(() => { clearInterval(spin); setFace(value); setRolling(false); }, delay);
        return () => { clearInterval(spin); clearTimeout(stop); };
    }, [value, sides, delay]);
    const crit = !rolling && sides === 20 && value === 20;
    const fumble = !rolling && sides === 20 && value === 1;
    return (
        <span style={appearance ? { background: diceThemes[appearance.color].body, color: diceThemes[appearance.color].ink,
            border: `2px solid ${diceBackgrounds[appearance.background].rail}` } : undefined} className={cx(
            'relative inline-flex items-center justify-center min-w-[2rem] px-1.5 py-0.5 rounded-md font-mono font-bold text-sm transition-colors duration-300',
            rolling && 'animate-pulse bg-yellow-500/20 text-yellow-300',
            crit && 'bg-yellow-500/30 text-yellow-300 ring-1 ring-yellow-500/50',
            fumble && 'bg-red-500/30 text-red-400 ring-1 ring-red-500/50',
            !rolling && !crit && !fumble && 'bg-surface2 text-ink',
        )}>
            {face}
            <DiceLandingEffects value={value} sides={sides} landed={!rolling} compact />
        </span>
    );
}
