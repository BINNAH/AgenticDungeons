/**
 * Iconic Level 1 premade heroes for one-tap joining on ChooseCharacterPage.
 * Every class matches CHARACTER_CREATION_CLASSES (Fighter, Rogue, Wizard, Cleric)
 * and uses the 5e standard array [15, 14, 13, 12, 10, 8].
 */
import type { CharacterInput } from './api';
import type { CharacterStats, CharacterView } from './types';

export interface PremadeHero {
    id: string;
    name: string;
    gender: string;
    race: string;
    class: 'Fighter' | 'Rogue' | 'Wizard' | 'Cleric';
    level: 1;
    tagline: string;
    stats: CharacterStats;
    appearance: string;
    backstory: string;
}

export const PREMADE_HEROES: readonly PremadeHero[] = [
    {
        id: 'fighter',
        name: 'Aldric Stonehelm',
        gender: 'Male',
        race: 'Dwarf',
        class: 'Fighter',
        level: 1,
        tagline: 'Shield-bearer & stalwart front-liner',
        stats: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
        appearance: 'Broad-shouldered male dwarf with a thick braided auburn beard clasped with iron rings, ruddy weathered cheeks, and bright steady eyes, wearing practical scratched mail over a dark gambeson with a dented heater shield slung at his back.',
        backstory: 'A former mountain-pass watchman who took to the road after his garrison disbanded. Loyal to a fault, Aldric believes a sturdy shield and a warm campfire solve most of life’s troubles.',
    },
    {
        id: 'rogue',
        name: 'Vespera Nightbreeze',
        gender: 'Female',
        race: 'Half-Elf',
        class: 'Rogue',
        level: 1,
        tagline: 'Quick-fingered scout & shadow striker',
        stats: { str: 8, dex: 15, con: 13, int: 14, wis: 10, cha: 12 },
        appearance: 'Lean female half-elf with wavy copper hair in a loose half-braid, slightly pointed ears, striking green eyes, and a faint brow scar, wearing supple weathered dark leathers and a high-collared cloak with a knowing half-smirk.',
        backstory: 'Grew up running rooftops and trading secrets along the riverfront docks. Vespera claims she only steals from those who can afford it—though she never passes up a locked chest.',
    },
    {
        id: 'wizard',
        name: 'Lyra Starweaver',
        gender: 'Female',
        race: 'Elf',
        class: 'Wizard',
        level: 1,
        tagline: 'Arcane scholar & spell-slinger',
        stats: { str: 8, dex: 13, con: 14, int: 15, wis: 12, cha: 10 },
        appearance: 'Slender female elf with long silver-blonde hair swept back from pointed ears, luminous pale blue eyes, and fine angular features, wearing layered indigo rune-stitched robes with ink-stained fingers and a brass star-shaped clasp.',
        backstory: 'Left a quiet conservatory tower after finding half-burned maps of forgotten ruins tucked inside an old grimoire. Curious, methodical, and always eager to test a new incantation in the field.',
    },
    {
        id: 'cleric',
        name: 'Brother Bramwell',
        gender: 'Male',
        race: 'Human',
        class: 'Cleric',
        level: 1,
        tagline: 'Battlefield healer & dawn-keeper',
        stats: { str: 13, dex: 10, con: 14, int: 8, wis: 15, cha: 12 },
        appearance: 'Sun-tanned male human in his thirties with wavy chestnut hair tied back loosely, warm brown eyes, and a calm, resolute bearing, wearing clean scale mail beneath a mantle stitched with golden sunburst motifs and a polished silver holy emblem at the throat.',
        backstory: 'A wandering parish healer who tends travelers on perilous frontier roads. Gentle with the wounded and stubbornly fearless when dark things creep out of the shadows.',
    },
];

const ROMAN_SUFFIXES = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'] as const;

/** Avoid duplicate character names when multiple guests tap the same quick-start hero. */
export function uniqueHeroName(baseName: string, existingNames: Iterable<string>): string {
    const taken = new Set<string>();
    for (const name of existingNames) taken.add(name.trim().toLowerCase());
    if (!taken.has(baseName.trim().toLowerCase())) return baseName;
    for (const suffix of ROMAN_SUFFIXES) {
        const candidate = `${baseName} ${suffix}`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    for (let n = 11; ; n++) {
        const candidate = `${baseName} ${n}`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
}

export interface QuickStartDeps {
    createCharacter: (input: CharacterInput & { name: string }) => Promise<CharacterView>;
    generatePortraits: (id: string, mode: 'preview' | 'full') => Promise<unknown>;
    portraitsEnabled: boolean;
    clearPortraitError: (id: string) => void;
    setPortraitError: (id: string, error: string) => void;
    toast: (text: string, tone?: 'error' | 'info' | 'success') => void;
}

/**
 * Create a premade hero via `POST /api/characters` and, when portrait generation
 * is enabled on the server, fire a background preview without blocking entry.
 */
export async function createQuickStartHero(
    template: PremadeHero,
    existingNames: Iterable<string>,
    deps: QuickStartDeps,
): Promise<CharacterView> {
    const name = uniqueHeroName(template.name, existingNames);
    const created = await deps.createCharacter({
        name,
        gender: template.gender,
        race: template.race,
        class: template.class,
        level: template.level,
        stats: template.stats,
        appearance: template.appearance,
        backstory: template.backstory,
    });
    if (!deps.portraitsEnabled) return created;

    deps.clearPortraitError(created.id);
    // Kick off preview portrait generation in the background without blocking table entry.
    void deps.generatePortraits(created.id, 'preview').catch(err => {
        const msg = (err as Error).message || 'Portrait generation failed.';
        deps.setPortraitError(created.id, msg);
        deps.toast(msg, 'error');
    });
    return { ...created, portraitsGenerating: true };
}
