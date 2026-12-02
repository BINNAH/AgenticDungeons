import type { CSSProperties } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance, type DiceBackground, type DiceColor } from '@agentic-dungeons/engine/dice-appearance';
export type DiceTheme = DiceColor;
export const diceThemes: Record<DiceTheme, { name: string; body: string; ink: string }> = {
    obsidian: { name: 'Obsidian & gold', body: '#172333', ink: '#f5d294' },
    emerald: { name: 'Emerald', body: '#145747', ink: '#e5ffe9' },
    ivory: { name: 'Old ivory', body: '#d8c8a5', ink: '#38251c' },
    ruby: { name: 'Ruby', body: '#901e36', ink: '#ffe5b4' },
    sapphire: { name: 'Sapphire', body: '#234a99', ink: '#e4efff' },
    amethyst: { name: 'Amethyst', body: '#703c96', ink: '#f6e1ff' },
    copper: { name: 'Burnished copper', body: '#a8582b', ink: '#fff1ce' },
    glacier: { name: 'Glacier', body: '#9fd7de', ink: '#173b58' },
    rose: { name: 'Rose quartz', body: '#df9bb5', ink: '#54233e' },
    sunstone: { name: 'Sunstone', body: '#e5b84b', ink: '#402914' },
};

type TrayPattern = 'felt' | 'waves' | 'runes' | 'wood' | 'marble' | 'stone' | 'paper' | 'scales' | 'stars';
export const diceBackgrounds: Record<DiceBackground, { name: string; floor: string; rail: string; surround: string; pattern: TrayPattern; preview: string }> = {
    velvet: { name: 'Royal velvet', floor: '#58313d', rail: '#947046', surround: '#291e27', pattern: 'felt', preview: 'radial-gradient(ellipse, #683e4b, #35202c)' },
    forest: { name: 'Forest felt', floor: '#24573e', rail: '#8d774f', surround: '#152c24', pattern: 'felt', preview: 'radial-gradient(ellipse, #387350, #19372c)' },
    ocean: { name: 'Ocean waves', floor: '#245b73', rail: '#95b6bd', surround: '#162c40', pattern: 'waves', preview: 'repeating-radial-gradient(ellipse at 0 0, #285e76 0 12px, #367d91 13px 15px, #285e76 16px 28px)' },
    arcane: { name: 'Arcane circle', floor: '#493566', rail: '#ae93ce', surround: '#251d38', pattern: 'runes', preview: 'repeating-radial-gradient(circle, #493566 0 17px, #9076ad 18px 19px, #493566 20px 34px)' },
    tavern: { name: 'Tavern oak', floor: '#815332', rail: '#4e3123', surround: '#30251e', pattern: 'wood', preview: 'repeating-linear-gradient(4deg, #745031 0 5px, #90633e 6px 8px, #745031 9px 18px)' },
    marble: { name: 'Moonlit marble', floor: '#b1b6c1', rail: '#6e7890', surround: '#272c3d', pattern: 'marble', preview: 'repeating-linear-gradient(135deg, #b6bdcd 0 20px, #858ea6 21px 23px, #cbd0db 24px 43px)' },
    slate: { name: 'Dungeon slate', floor: '#424c55', rail: '#78828c', surround: '#20262b', pattern: 'stone', preview: 'repeating-linear-gradient(0deg, transparent 0 25px, #232d35 26px 28px), repeating-linear-gradient(90deg, #4c5863 0 45px, #28333c 46px 48px)' },
    parchment: { name: 'Cartographer’s map', floor: '#ab8c59', rail: '#695035', surround: '#342d24', pattern: 'paper', preview: 'repeating-linear-gradient(0deg, transparent 0 19px, #806e4e55 20px 21px), repeating-linear-gradient(90deg, #b19a70 0 19px, #806e4e88 20px 21px)' },
    dragon: { name: 'Dragon scales', floor: '#773838', rail: '#ae7843', surround: '#351e23', pattern: 'scales', preview: 'repeating-radial-gradient(circle at 50% 0, #843e3f 0 9px, #b3715655 10px 12px, #612a31 13px 21px)' },
    stars: { name: 'Starfield', floor: '#1c294c', rail: '#9593b8', surround: '#151c32', pattern: 'stars', preview: 'radial-gradient(circle at 20% 30%, #e8e5ff 0 1px, transparent 2px), radial-gradient(circle at 70% 65%, #e8e5ff 0 1px, transparent 2px), linear-gradient(135deg, #29365d, #141c37)' },
};

export function diceAppearanceStyle(appearance: DiceAppearance = DEFAULT_DICE_APPEARANCE): CSSProperties {
    const dice = diceThemes[appearance.color], tray = diceBackgrounds[appearance.background];
    return { '--dice-body': dice.body, '--dice-ink': dice.ink, '--tray-rail': tray.rail,
        '--tray-surround': tray.surround, '--tray-preview': tray.preview } as CSSProperties;
}
