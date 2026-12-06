import { describe, expect, it } from 'vitest';
import { textResult } from '@agentic-dungeons/engine';
import { automaticRecordedThrow, sanitizeRecordedThrow, withDiceThrow } from '../src/dice-throw';

describe('dice-throw cosmetics', () => {
    it('sanitizes valid throws, clamps bounds, normalizes direction, and strips forged fields', () => {
        const clean = sanitizeRecordedThrow({
            seed: 42.9,
            durationScale: 1.8,
            result: 20,
            gesture: {
                origin: { x: -0.5, y: 1.5 },
                direction: { x: 3, y: 4 },
                power: 1.7,
                spin: -2.3,
                forged: true,
            },
        });
        expect(clean).toEqual({
            seed: 42,
            durationScale: 1,
            gesture: {
                origin: { x: 0, y: 1 },
                direction: { x: 0.6, y: 0.8 },
                power: 1,
                spin: -1,
            },
        });
        expect(clean).not.toHaveProperty('result');
        expect(clean?.gesture).not.toHaveProperty('forged');
    });

    it('accepts seed-only throws and drops invalid directions or non-finite seeds', () => {
        expect(sanitizeRecordedThrow({ seed: 123456 })).toEqual({ seed: 123456 });
        expect(sanitizeRecordedThrow({
            seed: 99,
            gesture: { origin: { x: 0.5, y: 0.5 }, direction: { x: 0, y: 0 }, power: 0.5, spin: 0 },
        })).toEqual({ seed: 99 });
        expect(sanitizeRecordedThrow({ seed: Number.NaN })).toBeUndefined();
        expect(sanitizeRecordedThrow(null)).toBeUndefined();
    });

    it('generates bounded automatic throws and attaches them only where appropriate', () => {
        const auto = automaticRecordedThrow(() => 0.25);
        expect(auto.gesture?.power).toBeGreaterThanOrEqual(0.55);
        expect(auto.gesture?.power).toBeLessThanOrEqual(1);
        expect(auto.durationScale).toBeGreaterThanOrEqual(0.55);
        expect(auto.durationScale).toBeLessThanOrEqual(1);
        expect(Number.isInteger(auto.seed)).toBe(true);

        const base = textResult('ok');
        const custom = { seed: 777, gesture: { origin: { x: 0.2, y: 0.8 }, direction: { x: 1, y: 0 }, power: 0.9, spin: 0.3 } };
        expect(withDiceThrow(base, 'skill_check', custom).details.diceThrow).toEqual(custom);
        expect(withDiceThrow(base, 'roll_dice', undefined, () => 0.5).details.diceThrow).toEqual(automaticRecordedThrow(() => 0.5));
        expect(withDiceThrow(base, 'move_to').details.diceThrow).toBeUndefined();
        expect(withDiceThrow(base, 'unit_action', custom).details.diceThrow).toEqual(custom);
    });
});
