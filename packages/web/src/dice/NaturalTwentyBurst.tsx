import type { CSSProperties } from 'react';
import './natural-twenty-burst.css';

// Fixed rays keep the celebration reproducible and independent of game dice.
const sparks = Array.from({ length: 20 }, (_, i) => {
    const angle = i * Math.PI / 10;
    const distance = 70 + (i % 3) * 16;
    return { x: Math.cos(angle) * distance * 1.65, y: Math.sin(angle) * distance };
});

/** A one-shot flourish; the authoritative result is announced by DiceResult. */
export function NaturalTwentyBurst({ duration, compact = false }: { duration: number; compact?: boolean }) {
    return <span className={`dice-twenty-burst${compact ? ' is-compact' : ''}`} aria-hidden="true"
        style={{ '--burst-duration': `${duration}ms` } as CSSProperties}>
        <span className="dice-twenty-aura" />
        <svg className="dice-twenty-rays" viewBox="-200 -110 400 220" focusable="false">
            <circle className="dice-twenty-ring" r="62" />
            <circle className="dice-twenty-ring is-echo" r="62" />
            <path className="dice-twenty-strike" d="M-142 48 Q-18 22 142-48" pathLength="1" />
            <path className="dice-twenty-strike is-cross" d="M-120-54 Q18-12 120 54" pathLength="1" />
            {sparks.map(({ x, y }, i) => <g key={i} className="dice-twenty-spark"
                style={{ '--spark-x': `${x}px`, '--spark-y': `${y}px` } as CSSProperties}>
                {i % 3 === 0 ? <path d="M0-4 1-1 4 0 1 1 0 4-1 1-4 0-1-1Z" /> : <circle r={i % 2 ? 1.5 : 2.3} />}
            </g>)}
        </svg>
        <span className="dice-twenty-banner"><span>✦</span> Natural 20 <span>✦</span></span>
    </span>;
}
