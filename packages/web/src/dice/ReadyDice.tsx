import { useEffect, useState, type CSSProperties } from 'react';
import { readyDice } from './dice-types';
import type { DiceTheme } from './themes';

/** Cached portraits of the actual dice keep the ready animation off the WebGL render loop. */
export function ReadyDice({ dice, theme, modifier, caption = true }: { dice: string; theme: DiceTheme; modifier?: number; caption?: boolean }) {
    const pool = readyDice(dice);
    const columns = Math.min(5, pool.length);
    return <div className="dice-ready" aria-hidden="true" data-dice-color={theme}>
        {pool.length ? <div className="dice-ready-pool" style={{ '--ready-columns': columns, '--ready-rows': Math.ceil(pool.length / columns) } as CSSProperties}>
            {pool.map((die, i) => <ReadyDie key={`${i}:${die.sides}:${die.percentile ?? ''}`} theme={theme} sides={die.sides} percentile={die.percentile} />)}
        </div> : <span className="dice-ready-fallback">{dice}</span>}
        {caption && <span className="dice-ready-caption">Click or flick to roll{modifier !== undefined &&
            <span className="dice-ready-modifier">{modifier >= 0 ? '+' : '−'}{Math.abs(modifier)}</span>}</span>}
    </div>;
}

function ReadyDie({ theme, sides, percentile }: { theme: DiceTheme; sides: number; percentile?: 'tens' | 'units' }) {
    const key = `${theme}:${sides}:${percentile ?? ''}`;
    const [image, setImage] = useState<{ key: string; src: string }>();
    useEffect(() => {
        let active = true;
        void import('./renderer').then(({ renderReadyDieImage }) => {
            if (active) setImage({ key, src: renderReadyDieImage(theme, sides, percentile) });
        }).catch(() => { /* Keep a readable die label if WebGL is unavailable. */ });
        return () => { active = false; };
    }, [key, theme, sides, percentile]);
    return <span className="dice-ready-die" data-sides={sides} data-percentile={percentile}>
        {image?.key === key ? <img src={image.src} alt="" draggable={false} /> :
            <span className="dice-ready-fallback">{percentile === 'tens' ? 'd%' : `d${sides}`}</span>}
    </span>;
}
