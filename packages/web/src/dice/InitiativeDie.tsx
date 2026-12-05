import { useEffect, useState, type CSSProperties } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { diceThemes } from './themes';

/** A cached image of the player's actual d20, with the authoritative initiative on its face. */
export function InitiativeDie({ natural, total, modifier, appearance = DEFAULT_DICE_APPEARANCE, rolling = false }: {
    natural: number; total: number; modifier: number; appearance?: DiceAppearance; rolling?: boolean;
}) {
    const theme = appearance.color;
    const colors = diceThemes[theme];
    const tone = modifier > 0 ? 'positive' : modifier < 0 ? 'negative' : 'neutral';
    const ink = modifier > 0 ? '#54ed9b' : modifier < 0 ? '#ff737d' : colors.ink;
    const key = `${theme}:${natural}:${total}:${ink}`;
    const [image, setImage] = useState<{ key: string; src: string }>();
    useEffect(() => {
        if (rolling) return;
        let disposed = false;
        void import('./renderer').then(({ renderDieImage }) => {
            if (!disposed) setImage({ key, src: renderDieImage(theme, { value: natural, label: String(total), ink }) });
        }).catch(() => { /* Keep the readable, themed die when WebGL is unavailable. */ });
        return () => { disposed = true; };
    }, [key, theme, natural, total, ink, rolling]);

    return <span className={`initiative-die${rolling ? ' is-rolling' : ''}`} data-modifier={tone} data-dice-color={theme}
        style={{ '--dice-body': colors.body, '--dice-ink': colors.ink, '--initiative-ink': ink } as CSSProperties} aria-hidden="true">
        {!rolling && image?.key === key ? <img src={image.src} alt="" draggable={false} /> :
            <svg viewBox="0 0 100 100">
                <path fill="var(--dice-body)" stroke="var(--dice-ink)" d="M50 3 94 26 94 74 50 97 6 74 6 26Z" />
                <path fill="#0003" stroke="var(--dice-ink)" strokeOpacity=".45" d="m50 3 32 65H18Zm0 94L18 68 6 74m88 0L82 68 50 97M6 26l12 42m76-42L82 68" />
                <text x="50" y="51" textAnchor="middle" dominantBaseline="central" fill={rolling ? colors.ink : ink}>{rolling ? '?' : total}</text>
            </svg>}
    </span>;
}
