export type DiceTheme = 'obsidian' | 'emerald' | 'ivory';
export const diceThemes: Record<DiceTheme, { name: string; body: string; ink: string }> = {
    obsidian: { name: 'Obsidian & gold', body: '#172333', ink: '#f5d294' },
    emerald: { name: 'Emerald', body: '#145747', ink: '#e5ffe9' },
    ivory: { name: 'Old ivory', body: '#d8c8a5', ink: '#38251c' },
};
