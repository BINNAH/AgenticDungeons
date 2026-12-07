import { useEffect, useState, type CSSProperties, type Ref } from 'react';
import { readyDice } from './dice-types';
import { loadRenderer } from './renderer-loader';
import type { DiceTheme } from './themes';

export interface DiceGrab {
    x: number;
    y: number;
    tilt: number;
    lagX: number;
    lagY: number;
}

/** Cached portraits of the actual dice keep the ready animation off the WebGL render loop. */
export function ReadyDice({ dice, theme, modifier, caption = true, grab = null, poolRef }: {
    dice: string;
    theme: DiceTheme;
    modifier?: number;
    caption?: boolean;
    grab?: DiceGrab | null;
    poolRef?: Ref<HTMLDivElement>;
}) {
    const pool = readyDice(dice);
    const columns = Math.min(5, pool.length);
    const poolStyle = {
        '--ready-columns': columns,
        '--ready-rows': Math.ceil(pool.length / columns),
        '--grab-x': `${grab?.x ?? 0}px`,
        '--grab-y': `${grab?.y ?? 0}px`,
        '--grab-tilt': `${grab?.tilt ?? 0}deg`,
        '--grab-lag-x': `${grab?.lagX ?? 0}px`,
        '--grab-lag-y': `${grab?.lagY ?? 0}px`,
    } as CSSProperties;
    return <div className={`dice-ready${grab ? ' is-grabbed' : ''}${pool.length > 1 ? ' is-multi' : ''}`} aria-hidden="true" data-dice-color={theme}>
        {pool.length ? <div ref={poolRef} className="dice-ready-pool" style={poolStyle}>
            {pool.map((die, i) => <ReadyDie key={`${i}:${die.sides}:${die.percentile ?? ''}`} index={i} count={pool.length} theme={theme} sides={die.sides} percentile={die.percentile} />)}
        </div> : <span className="dice-ready-fallback">{dice}</span>}
        {caption && <span className="dice-ready-caption">{grab ? 'Flick and release' : 'Grab & flick to roll'}{!grab && modifier !== undefined &&
            <span className="dice-ready-modifier">{modifier >= 0 ? '+' : '−'}{Math.abs(modifier)}</span>}</span>}
    </div>;
}

function ReadyDie({ theme, sides, percentile, index, count }: {
    theme: DiceTheme; sides: number; percentile?: 'tens' | 'units'; index: number; count: number;
}) {
    const key = `${theme}:${sides}:${percentile ?? ''}`;
    const [image, setImage] = useState<{ key: string; src: string }>();
    useEffect(() => {
        let active = true;
        void loadRenderer().then(({ renderReadyDieImage }) => {
            if (active) setImage({ key, src: renderReadyDieImage(theme, sides, percentile) });
        }).catch(() => { /* Keep a readable die label if WebGL is unavailable. */ });
        return () => { active = false; };
    }, [key, theme, sides, percentile]);
    // Slight per-die lag and cant make multi-die grabs feel like a handful in motion.
    const lagWeight = count > 1 ? .45 + (index % 4) * .28 : 0;
    const cant = count > 1 ? ((index % 2 === 0 ? -1 : 1) * (4 + (index % 3) * 3)) : 0;
    const style = { '--die-lag': lagWeight, '--die-cant': `${cant}deg` } as CSSProperties;
    return <span className="dice-ready-die" data-sides={sides} data-percentile={percentile} style={style}>
        {image?.key === key ? <img src={image.src} alt="" draggable={false} /> :
            <span className="dice-ready-fallback">{percentile === 'tens' ? 'd%' : `d${sides}`}</span>}
    </span>;
}
