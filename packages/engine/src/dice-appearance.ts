/** Stable style IDs shared by storage, hosts, and the browser. No rendering dependencies. */
export const DICE_COLORS = ['obsidian', 'emerald', 'ivory', 'ruby', 'sapphire', 'amethyst', 'copper', 'glacier', 'rose', 'sunstone'] as const;
export const DICE_BACKGROUNDS = ['velvet', 'forest', 'ocean', 'arcane', 'tavern', 'marble', 'slate', 'parchment', 'dragon', 'stars'] as const;
export type DiceColor = typeof DICE_COLORS[number];
export type DiceBackground = typeof DICE_BACKGROUNDS[number];
export interface DiceAppearance { color: DiceColor; background: DiceBackground }
export const DEFAULT_DICE_APPEARANCE: DiceAppearance = { color: 'obsidian', background: 'velvet' };

export function isDiceAppearance(value: unknown): value is DiceAppearance {
    if (!value || typeof value !== 'object') return false;
    const v = value as Record<string, unknown>;
    return DICE_COLORS.includes(v.color as DiceColor) && DICE_BACKGROUNDS.includes(v.background as DiceBackground);
}

/** Cosmetic assignment is stable and never consumes the rules engine's dice source. */
export function assignedDiceAppearance(identity: string): DiceAppearance {
    let hash = 2166136261;
    for (const char of identity) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    return { color: DICE_COLORS[hash % DICE_COLORS.length],
        background: DICE_BACKGROUNDS[Math.floor(hash / DICE_COLORS.length) % DICE_BACKGROUNDS.length] };
}
