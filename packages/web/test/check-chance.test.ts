import { expect, it } from 'vitest';
import { checkChance } from '../src/dice/check-chance';

it.each([
    [18, 0, '1d20', 15],
    [18, 0, '2d20 (advantage)', 27.75],
    [18, 0, '2d20 (disadvantage)', 2.25],
    [15, 2, '1d20 +2', 40],
    [15, -2, '1d20 -2', 20],
    [15, 14, '1d20 +14', 100],
    [25, 2, '1d20 +2', 0],
    [20, 0, '1d20', 5],
    [15.5, 2, '1d20 +2', 35],
])('DC %s, modifier %s, %s has %s%% success', (dc, modifier, dice, percent) => {
    expect(checkChance({ dc, modifier }, dice)?.percent).toBeCloseTo(percent);
});

it('uses explicit engine mode when the dice label omits it or effects cancel', () => {
    expect(checkChance({ dc: 18, modifier: 0, rollMode: 'disadvantage' }, '1d20')?.percent).toBeCloseTo(2.25);
    expect(checkChance({ dc: 18, modifier: 0, rollMode: 'normal' }, '2d20 (advantage)')?.percent).toBe(15);
});

it.each(['normal', 'advantage', 'disadvantage'] as const)('averages every Guidance face with %s, including clamped thresholds', mode => {
    // Independently enumerate the actual dice, including a DC only Guidance can reach.
    for (const dc of [0, 18, 23, 25]) {
        let passed = 0, total = 0;
        for (let a = 1; a <= 20; a++) for (let b = 1; b <= (mode === 'normal' ? 1 : 20); b++) for (let bonus = 1; bonus <= 4; bonus++) {
            const kept = mode === 'advantage' ? Math.max(a, b) : mode === 'disadvantage' ? Math.min(a, b) : a;
            if (kept + bonus >= dc) passed++;
            total++;
        }
        const odds = checkChance({ dc, modifier: 0, rollMode: mode, bonus: { dice: '1d4', label: 'Guidance' } }, '1d20');
        expect(odds?.percent).toBeCloseTo(passed / total * 100);
    }
});

it('shows automatic failures and declines unsupported bonus formulas or invalid thresholds', () => {
    expect(checkChance({ dc: 1, modifier: 30, autoFailReason: 'paralyzed' }, '1d20')?.percent).toBe(0);
    expect(checkChance({ dc: 15, modifier: 0, bonus: { dice: '2d4', label: 'Unknown' } }, '1d20')).toBeNull();
    expect(checkChance({ dc: NaN, modifier: 0 }, '1d20')).toBeNull();
});
