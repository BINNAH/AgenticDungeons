import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getCreationClass } from '@agentic-dungeons/engine/character-options';
import { createQuickStartHero, PREMADE_HEROES, uniqueHeroName } from '../src/lib/premade-heroes';
import { STANDARD_ARRAY } from '../src/lib/rules';
import type { CharacterView } from '../src/lib/types';

vi.hoisted(() => {
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: { pathname: '/play/sess-1', search: '', protocol: 'http:', host: 'localhost:3500' },
                history: { pushState: () => {}, replaceState: () => {} },
            },
        });
    }
});

import { QuickStartHeroes } from '../src/pages/ChooseCharacterPage';

function makeCreated(overrides: Partial<CharacterView> = {}): CharacterView {
    return {
        id: 'char-quick-1',
        name: 'Aldric Stonehelm',
        gender: 'Male',
        race: 'Dwarf',
        class: 'Fighter',
        level: 1,
        hp_current: 12,
        hp_max: 12,
        ac: 18,
        xp: 0,
        stats: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
        backstory: 'Watchman.',
        appearance: 'Stout dwarf.',
        appearance_expanded: null,
        inventory: { equipped: {}, items: [], gold: 10 },
        spell_state: null,
        portrait: null,
        voice_id: null,
        dice_appearance: null,
        died_at: null,
        created_at: 1,
        updated_at: 1,
        portraitUrl: null,
        portraitsGenerating: false,
        ...overrides,
    };
}

describe('PREMADE_HEROES templates', () => {
    it('provides 4 iconic Level 1 heroes covering Fighter, Rogue, Wizard, and Cleric with standard-array stats', () => {
        expect(PREMADE_HEROES).toHaveLength(4);
        expect(PREMADE_HEROES.map(h => h.class)).toEqual(['Fighter', 'Rogue', 'Wizard', 'Cleric']);

        const expectedArray = [...STANDARD_ARRAY].sort((a, b) => a - b);
        for (const hero of PREMADE_HEROES) {
            expect(hero.level).toBe(1);
            expect(getCreationClass(hero.class)).toBe(hero.class);
            expect(hero.appearance.trim().length).toBeGreaterThan(40);
            expect(hero.backstory.trim().length).toBeGreaterThan(40);
            const scores = Object.values(hero.stats).sort((a, b) => a - b);
            expect(scores).toEqual(expectedArray);
        }
    });

    it('disambiguates duplicate names cleanly when multiple guests pick the same hero', () => {
        expect(uniqueHeroName('Aldric Stonehelm', [])).toBe('Aldric Stonehelm');
        expect(uniqueHeroName('Aldric Stonehelm', ['Lyra Starweaver'])).toBe('Aldric Stonehelm');
        expect(uniqueHeroName('Aldric Stonehelm', ['aldric stonehelm'])).toBe('Aldric Stonehelm II');
        expect(uniqueHeroName('Aldric Stonehelm', ['Aldric Stonehelm', 'Aldric Stonehelm II'])).toBe('Aldric Stonehelm III');
    });
});

describe('createQuickStartHero', () => {
    it('creates the character via POST /api/characters and skips portraits when images are disabled', async () => {
        const fighter = PREMADE_HEROES[0];
        const created = makeCreated();
        const createCharacter = vi.fn(async () => created);
        const generatePortraits = vi.fn(async () => ({ started: true }));
        const clearPortraitError = vi.fn();
        const setPortraitError = vi.fn();
        const toast = vi.fn();

        const result = await createQuickStartHero(fighter, [], {
            createCharacter,
            generatePortraits,
            portraitsEnabled: false,
            clearPortraitError,
            setPortraitError,
            toast,
        });

        expect(createCharacter).toHaveBeenCalledWith({
            name: fighter.name,
            gender: fighter.gender,
            race: fighter.race,
            class: fighter.class,
            level: 1,
            stats: fighter.stats,
            appearance: fighter.appearance,
            backstory: fighter.backstory,
        });
        expect(generatePortraits).not.toHaveBeenCalled();
        expect(result).toEqual(created);
    });

    it('kicks off preview portrait generation in the background without blocking entry', async () => {
        const wizard = PREMADE_HEROES[2];
        const created = makeCreated({ id: 'char-wiz', name: wizard.name, class: 'Wizard' });
        const createCharacter = vi.fn(async () => created);
        // Never resolves — proves createQuickStartHero does not await portrait generation.
        const generatePortraits = vi.fn(() => new Promise<never>(() => {}));
        const clearPortraitError = vi.fn();
        const setPortraitError = vi.fn();
        const toast = vi.fn();

        const result = await createQuickStartHero(wizard, [], {
            createCharacter,
            generatePortraits,
            portraitsEnabled: true,
            clearPortraitError,
            setPortraitError,
            toast,
        });

        expect(clearPortraitError).toHaveBeenCalledWith('char-wiz');
        expect(generatePortraits).toHaveBeenCalledWith('char-wiz', 'preview');
        expect(result.portraitsGenerating).toBe(true);
    });

    it('reports background portrait failures without blocking hero creation', async () => {
        const rogue = PREMADE_HEROES[1];
        const created = makeCreated({ id: 'char-rogue', name: rogue.name, class: 'Rogue' });
        const createCharacter = vi.fn(async () => created);
        const generatePortraits = vi.fn(async () => { throw new Error('GPU busy'); });
        const clearPortraitError = vi.fn();
        const setPortraitError = vi.fn();
        const toast = vi.fn();

        const result = await createQuickStartHero(rogue, [], {
            createCharacter,
            generatePortraits,
            portraitsEnabled: true,
            clearPortraitError,
            setPortraitError,
            toast,
        });

        expect(result.id).toBe('char-rogue');
        await Promise.resolve();
        await Promise.resolve();
        expect(setPortraitError).toHaveBeenCalledWith('char-rogue', 'GPU busy');
        expect(toast).toHaveBeenCalledWith('GPU busy', 'error');
    });
});

describe('QuickStartHeroes component', () => {
    it('renders all 4 iconic templates with class, race, level, and HP', () => {
        const html = renderToStaticMarkup(createElement(QuickStartHeroes, {
            creatingId: null,
            onPick: () => {},
            gate: true,
        }));

        expect(html).toContain('Quick-start hero');
        expect(html).toContain('join the table right away');
        expect(html).toContain('Aldric Stonehelm');
        expect(html).toContain('Dwarf Fighter · Lv 1 · HP 12');
        expect(html).toContain('Vespera Nightbreeze');
        expect(html).toContain('Half-Elf Rogue · Lv 1 · HP 9');
        expect(html).toContain('Lyra Starweaver');
        expect(html).toContain('Elf Wizard · Lv 1 · HP 8');
        expect(html).toContain('Brother Bramwell');
        expect(html).toContain('Human Cleric · Lv 1 · HP 10');
    });
});
