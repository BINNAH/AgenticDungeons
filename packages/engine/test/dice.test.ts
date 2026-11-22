import { afterEach, describe, expect, it } from 'vitest';
import { formatRoll, roll, setRandomSource } from '../src';
import { maxRolls, minRolls } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

describe('roll', () => {
    it('adds dice and modifiers', () => {
        restore = maxRolls();
        const r = roll('2d6+3');
        expect(r.total).toBe(15);
        expect(r.groups[0].rolls).toEqual([6, 6]);
        expect(r.modifier).toBe(3);
    });

    it('supports keep-highest', () => {
        restore = maxRolls();
        const r = roll('4d6kh3');
        expect(r.groups[0].rolls).toHaveLength(4);
        expect(r.groups[0].kept).toHaveLength(3);
        expect(r.total).toBe(18);
    });

    it('treats "d20" as 1d20', () => {
        restore = minRolls();
        expect(roll('d20').total).toBe(1);
    });

    it('subtracts negative dice groups', () => {
        restore = maxRolls();
        expect(roll('1d8-1d4+1').total).toBe(8 - 4 + 1);
    });

    it('rejects malformed and oversized formulas', () => {
        expect(() => roll('abc')).toThrow();
        expect(() => roll('101d6')).toThrow();
        expect(() => roll('')).toThrow();
    });

    it('stays within bounds with real randomness', () => {
        for (let i = 0; i < 200; i++) {
            const t = roll('1d20').total;
            expect(t).toBeGreaterThanOrEqual(1);
            expect(t).toBeLessThanOrEqual(20);
        }
    });
});

describe('formatRoll', () => {
    it('lists dropped dice even when a kept die has the same value', () => {
        // d6 faces from the random source: 1, 4, 2, 1
        const faces = [0, 0.5, 0.2, 0];
        let i = 0;
        restore = setRandomSource(() => faces[i++]);
        const r = roll('4d6kh3');
        expect(r.groups[0].rolls).toEqual([1, 4, 2, 1]);
        expect(r.total).toBe(7);
        expect(formatRoll(r)).toContain('(kept: [4, 2, 1], dropped: [1])');
    });
});
