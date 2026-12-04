import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FIGHTING_STYLES } from '@agentic-dungeons/engine/class-features';
import type { CharacterView } from '../src/lib/types';

const appState = vi.hoisted(() => {
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            document: {
                body: { style: { overflow: '' } },
                querySelectorAll: () => [],
                addEventListener: () => {},
                removeEventListener: () => {},
                visibilityState: 'visible',
            },
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: { pathname: '/characters/new', search: '', protocol: 'http:', host: 'localhost:3500' },
                history: { pushState: () => {}, replaceState: () => {} },
                scrollTo: () => {},
            },
        });
    }
    return {
        status: { dm: { ready: true, model: 'test' }, tts: { enabled: false }, images: { enabled: false, hint: '' } },
        portraits: {} as Record<string, unknown>,
        portraitErrors: {} as Record<string, string>,
        characterVersion: {} as Record<string, number>,
        chooseCharacter: vi.fn(),
        clearPortraitError: vi.fn(),
        setPortraitError: vi.fn(),
        toast: vi.fn(),
        loadCampaigns: vi.fn(),
    };
});

vi.mock('react-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-dom')>();
    return { ...actual, createPortal: (node: unknown) => node };
});

vi.mock('../src/store/app', () => ({
    attempt: async <T,>(fn: () => Promise<T>) => fn(),
    useApp: Object.assign(
        (selector: (value: typeof appState) => unknown) => selector(appState),
        { getState: () => appState },
    ),
}));

import { CharacterSheet } from '../src/components/sheet/CharacterSheet';
import { FightingStylePicker } from '../src/components/sheet/FightingStylePicker';
import { EditCharacter } from '../src/pages/CharacterPage';
import { NewCharacterPage } from '../src/pages/NewCharacterPage';

const baseCharacter: CharacterView = {
    id: 'char-1',
    name: 'Aria',
    gender: 'Female',
    race: 'Human',
    class: 'Fighter',
    level: 1,
    hp_current: 12,
    hp_max: 12,
    ac: 19,
    xp: 0,
    fighting_style: 'defense',
    stats: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
    backstory: null,
    appearance: null,
    appearance_expanded: null,
    inventory: {
        equipped: { weapon: 'longsword', armor: 'chain-mail', shield: true },
        items: [{ index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' }],
        gold: 10,
    },
    spell_state: null,
    portrait: null,
    voice_id: null,
    dice_appearance: null,
    died_at: null,
    created_at: 1,
    updated_at: 1,
    portraitUrl: null,
    portraitsGenerating: false,
};

describe('Character creation & Fighting Style UI', () => {
    it('enables Barbarian alongside Fighter, Rogue, Wizard, and Cleric in NewCharacterPage', () => {
        const html = renderToStaticMarkup(createElement(NewCharacterPage, { campaignId: null }));
        expect(html).toContain('Fighter, Rogue, Wizard, Cleric, Barbarian');

        // Barbarian button should be enabled (not disabled, no "Not yet" badge)
        const barbMatch = html.match(/<button[^>]*>[\s\S]*?Barbarian[\s\S]*?<\/button>/);
        expect(barbMatch).toBeTruthy();
        expect(barbMatch![0]).not.toContain('disabled=""');
        expect(barbMatch![0]).not.toContain('Not yet');

        // Locked classes (e.g. Paladin) remain disabled
        const paladinMatch = html.match(/<button[^>]*>[\s\S]*?Paladin[\s\S]*?<\/button>/);
        expect(paladinMatch).toBeTruthy();
        expect(paladinMatch![0]).toContain('disabled=""');
        expect(paladinMatch![0]).toContain('Not yet');

        // Fighting Style picker is hidden until Fighter is selected
        expect(html).not.toContain('Fighting style');
    });

    it('renders every Fighting Style with its summary and selected state in FightingStylePicker', () => {
        const html = renderToStaticMarkup(createElement(FightingStylePicker, {
            value: 'archery',
            onChange: () => {},
            hint: 'Choose your specialty.',
        }));
        expect(html).toContain('Fighting style');
        expect(html).toContain('Choose your specialty.');
        for (const style of FIGHTING_STYLES) {
            expect(html).toContain(style.name);
            expect(html).toContain(style.summary);
        }
        const archeryBtn = html.match(/<button[^>]*>[\s\S]*?Archery[\s\S]*?<\/button>/);
        expect(archeryBtn?.[0]).toContain('aria-pressed="true"');
        const duelingBtn = html.match(/<button[^>]*>[\s\S]*?Dueling[\s\S]*?<\/button>/);
        expect(duelingBtn?.[0]).toContain('aria-pressed="false"');
    });

    it('shows the Fighting Style picker in EditCharacter only for Fighters and unlocks Barbarian in the class dropdown', () => {
        const fighterHtml = renderToStaticMarkup(createElement(EditCharacter, {
            c: baseCharacter,
            onClose: () => {},
            onSaved: () => {},
        }));
        expect(fighterHtml).toContain('Fighting style');
        expect(fighterHtml).toContain('Great Weapon Fighting');
        const defenseBtn = fighterHtml.match(/<button[^>]*>[\s\S]*?Defense[\s\S]*?<\/button>/);
        expect(defenseBtn?.[0]).toContain('aria-pressed="true"');
        expect(fighterHtml).toContain('<option value="Barbarian">Barbarian</option>');

        const barbarianHtml = renderToStaticMarkup(createElement(EditCharacter, {
            c: { ...baseCharacter, name: 'Grog', class: 'Barbarian', fighting_style: null },
            onClose: () => {},
            onSaved: () => {},
        }));
        expect(barbarianHtml).not.toContain('Fighting style');
    });

    it('displays Barbarian features (including L5 Extra Attack) and Fighter Fighting Style on CharacterSheet', () => {
        const fighterSheet = renderToStaticMarkup(createElement(CharacterSheet, { character: baseCharacter }));
        expect(fighterSheet).toContain('Fighting Style');
        expect(fighterSheet).toContain('Defense: +1 bonus to AC while wearing armor.');

        const barbSheet = renderToStaticMarkup(createElement(CharacterSheet, {
            character: {
                ...baseCharacter,
                name: 'Grog',
                class: 'Barbarian',
                level: 5,
                ac: 13,
                fighting_style: null,
            },
        }));
        expect(barbSheet).toContain('Rage');
        expect(barbSheet).toContain('Unarmored Defense');
        expect(barbSheet).toContain('Reckless Attack');
        expect(barbSheet).toContain('Danger Sense');
        expect(barbSheet).toContain('Extra Attack');
    });
});
