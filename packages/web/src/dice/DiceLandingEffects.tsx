import { useEffect, useRef, useState } from 'react';
import { playSfx } from '../audio/sfx';
import { useSettings } from '../store/settings';
import { NaturalTwentyBurst } from './NaturalTwentyBurst';
import { reducedDiceMotion } from './presentation';

/** Shared by every live dice view, including local previews and 2D fallbacks. */
export function DiceLandingEffects({ value, landed, duration = 1100, sides = 20, count = 1, compact = false }: {
    value: number; landed: boolean; duration?: number; sides?: number; count?: number; compact?: boolean;
}) {
    const enabled = useSettings(s => s.dice !== 'off');
    const active = landed && enabled && sides === 20 && count === 1 && !reducedDiceMotion();
    const [celebrating, setCelebrating] = useState(false);
    const sounded = useRef<number | null>(null);
    useEffect(() => {
        setCelebrating(active && value === 20);
        if (!active) { sounded.current = null; return; }
        // StrictMode may replay setup; each landing still gets just one sound.
        if (sounded.current !== value) {
            sounded.current = value;
            if (value === 20) playSfx('diceTwenty');
            else if (value === 1) playSfx('diceOne');
        }
        if (value !== 20) return;
        const timer = setTimeout(() => setCelebrating(false), duration);
        return () => clearTimeout(timer);
    }, [active, value, duration]);
    return active && value === 20 && celebrating ? <NaturalTwentyBurst duration={duration} compact={compact} /> : null;
}
