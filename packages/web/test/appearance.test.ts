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

    it('incorporates gender naturally and avoids assuming beards for female or non-binary dwarves', () => {
        const femaleHuman = suggestAppearance('Human', 'Wizard', 0, 'Female');
        expect(femaleHuman).toMatch(/female human in her late twenties/i);

        const maleElf = suggestAppearance('Elf', 'Ranger', 1, 'Male');
        expect(maleElf).toMatch(/male wood elf/i);

        const nbTiefling = suggestAppearance('Tiefling', 'Rogue', 0, 'Non-Binary');
        expect(nbTiefling).toMatch(/non-binary tiefling/i);

        for (let i = 0; i < 3; i++) {
            const femaleDwarf = suggestAppearance('Dwarf', 'Fighter', i, 'Female');
            const nbDwarf = suggestAppearance('Dwarf', 'Cleric', i, 'Non-Binary');
            expect(femaleDwarf).toMatch(/female dwarf/i);
            expect(femaleDwarf).not.toMatch(/\bbeard\b/i);
            expect(nbDwarf).toMatch(/non-binary dwarf/i);
            expect(nbDwarf).not.toMatch(/\bbeard\b/i);
        }
    });
});
