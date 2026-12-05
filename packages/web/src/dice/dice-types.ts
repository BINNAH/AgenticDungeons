/** Lightweight presentation metadata; loading the UI should not load Three.js. */
export const STANDARD_DICE = [4, 6, 8, 10, 12, 20, 100] as const;
interface PhysicalDie { value: number; sides: number; kept: boolean; percentile?: 'tens' | 'units' }

/** Percentiles use tens and units d10s; 00 + 0 represents 100. */
export function physicalDice(values: number[], sides?: number[], keptIndices: number[] = [0]): PhysicalDie[] {
    return values.flatMap<PhysicalDie>((value, i) => {
        const dieSides = sides?.[i] ?? 20, kept = keptIndices.includes(i);
        return dieSides === 100
            ? [{ value: Math.floor(value % 100 / 10) || 10, sides: 10, kept, percentile: 'tens' },
                { value: value % 10 || 10, sides: 10, kept, percentile: 'units' }]
            : [{ value, sides: dieSides, kept }];
    });
}

export function canRenderDice(values: number[], sides?: number[]): boolean {
    return values.length > 0 && physicalDice(values, sides).length <= 20
        && values.every((value, i) => STANDARD_DICE.some(s => s === (sides?.[i] ?? 20))
            && Number.isInteger(value) && value >= 1 && value <= (sides?.[i] ?? 20));
}
