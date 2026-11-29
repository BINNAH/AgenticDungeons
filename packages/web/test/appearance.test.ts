import { describe, expect, it } from 'vitest';
import { suggestAppearance } from '../src/lib/appearance';
import { CLASSES, RACES } from '../src/lib/rules';

describe('suggestAppearance', () => {
    it('generates a non-empty prompt for every race and class combination', () => {
        for (const r of RACES) {
            for (const c of CLASSES) {
                const prompt = suggestAppearance(r.name, c.name, 0);
                expect(prompt.length).toBeGreaterThan(30);
                expect(prompt.toLowerCase()).toContain(r.name.toLowerCase());
            }
        }
    });

    it('cycles through distinct variations when shuffled', () => {
        const seen = new Set(Array.from({ length: 9 }, (_, i) => suggestAppearance('Elf', 'Wizard', i)));
        expect(seen.size).toBe(9);
    });

    it('handles custom or partial race and class inputs gracefully', () => {
        expect(suggestAppearance('Kobold', 'Alchemist', 0)).toMatch(/kobold.*alchemist/i);
        expect(suggestAppearance('Dwarf', '', 0)).toMatch(/dwarf/i);
        expect(suggestAppearance('', 'Rogue', 0)).toMatch(/adventurer/i);
    });
});
