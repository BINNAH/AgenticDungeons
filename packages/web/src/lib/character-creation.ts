/**
 * Character creation presentation metadata & helpers: class legend cards,
 * role meters, starter identities, 1-click story hooks, race-matched random
 * names, visual look chips, and Level-1 AC preview matching engine rules.
 */
import type { FightingStyle } from '@agentic-dungeons/engine';
import type { Ability } from './rules';
import { modifier } from './rules';
import type { CharacterStats } from './types';

export interface CreationClassProfile {
    name: 'Fighter' | 'Rogue' | 'Wizard' | 'Cleric' | 'Barbarian';
    epithet: string;
    tag: string;
    signature: string;
    accent: string;
    cardGradient: string;
    meters: { tough: number; damage: number; magic: number };
    starter: {
        name: string;
        race: string;
        gender: string;
        fightingStyle?: FightingStyle;
    };
    hooks: readonly string[];
}

export const CREATION_CLASS_PROFILES: readonly CreationClassProfile[] = [
    {
        name: 'Fighter',
        epithet: 'Master of Arms',
        tag: 'Frontline Tank',
        signature: 'Second Wind · Fighting Style',
        accent: '#f59e0b',
        cardGradient: 'from-amber-500/20 via-stone-900/55 to-surface',
        meters: { tough: 92, damage: 82, magic: 10 },
        starter: { name: 'Aldric Stonehelm', race: 'Dwarf', gender: 'Male', fightingStyle: 'dueling' },
        hooks: [
            'A former mountain-pass watchman who took to the road after the garrison disbanded. Loyal to a fault and always first through the door.',
            'Carries a notched heirloom blade and a quiet promise to protect anyone who cannot fight for themselves.',
            'Escorting a wax-sealed contract across the frontier whose sender vanished without a trace.',
        ],
    },
    {
        name: 'Rogue',
        epithet: 'Shadow Striker',
        tag: 'Sneak & Crit',
        signature: 'Sneak Attack (+1d6) · Expertise',
        accent: '#a78bfa',
        cardGradient: 'from-violet-500/20 via-indigo-950/45 to-surface',
        meters: { tough: 54, damage: 90, magic: 15 },
        starter: { name: 'Vespera Nightbreeze', race: 'Half-Elf', gender: 'Female' },
        hooks: [
            'Grew up running rooftops and trading secrets along the riverfront docks—never passes up a locked chest.',
            'Lifted a silver signet ring that turned out to carry an inconvenient curse and a trail of angry nobles.',
            'Always first into the dark and first to spot a tripwire before anyone else hears the click.',
        ],
    },
    {
        name: 'Wizard',
        epithet: 'Arcane Scholar',
        tag: 'Spellcaster',
        signature: 'Fire Bolt · Magic Missile · Shield',
        accent: '#38bdf8',
        cardGradient: 'from-sky-500/20 via-blue-950/45 to-surface',
        meters: { tough: 36, damage: 88, magic: 100 },
        starter: { name: 'Lyra Starweaver', race: 'Elf', gender: 'Female' },
        hooks: [
            'Left a quiet conservatory tower after finding half-burned maps of forgotten ruins tucked inside an old grimoire.',
            'Expelled from the academy after one too many glowing midnight experiments—determined to prove the theory works.',
            'Carries an enchanted brass compass whose needle always turns toward lingering ancient magic.',
        ],
    },
    {
        name: 'Cleric',
        epithet: 'Dawn-Keeper',
        tag: 'Healer & Smite',
        signature: 'Cure Wounds · Guiding Bolt · Sacred Flame',
        accent: '#34d399',
        cardGradient: 'from-emerald-500/20 via-teal-950/45 to-surface',
        meters: { tough: 78, damage: 68, magic: 88 },
        starter: { name: 'Brother Bramwell', race: 'Human', gender: 'Male' },
        hooks: [
            'A wandering parish healer who tends travelers on perilous frontier roads—gentle with the wounded, fearless in the dark.',
            'Saw a troubling omen in the sanctuary candles at solstice and set out to find its source.',
            'Carries a cracked silver lantern whose warm flame refuses to go out even in a storm.',
        ],
    },
    {
        name: 'Barbarian',
        epithet: 'Fury Unbound',
        tag: 'Heavy Bruiser',
        signature: 'Rage (Half Damage) · Unarmored Defense',
        accent: '#f87171',
        cardGradient: 'from-rose-500/20 via-red-950/45 to-surface',
        meters: { tough: 100, damage: 96, magic: 6 },
        starter: { name: 'Korrak Ashblood', race: 'Half-Orc', gender: 'Male' },
        hooks: [
            'Left the frozen wastes to earn a tale worthy of the clan fire—and test their mettle against real monsters.',
            'Fiercely protective of smaller companions with the loudest laugh in any tavern and the heaviest axe in the room.',
            'Wears a trophy fang from a subterranean beast nobody in the lowlands believes actually exists.',
        ],
    },
];

export function classProfile(name: string | null | undefined): CreationClassProfile | undefined {
    const key = (name ?? '').trim().toLowerCase();
    return CREATION_CLASS_PROFILES.find(p => p.name.toLowerCase() === key);
}

export const ABILITY_HINTS: Record<Ability, string> = {
    str: 'Melee & lifting',
    dex: 'Stealth & dodge',
    con: 'Max HP',
    int: 'Arcana & spells',
    wis: 'Perception & heal',
    cha: 'Persuasion',
};

export const LOOK_CHIPS: readonly string[] = [
    'Scarred brow',
    'Braided hair',
    'Hooded cloak',
    'Silver-streaked hair',
    'Piercing eyes',
    'Knowing smirk',
    'Runic clasp',
    'Battle-worn gear',
];

const RACE_NAMES: Record<string, readonly string[]> = {
    Human: ['Rowan Vale', 'Seraphina Holt', 'Brother Bramwell', 'Garrick Thorne', 'Maren Ashford', 'Cedric Mercer'],
    Elf: ['Lyra Starweaver', 'Sylvaris Moonwhisper', 'Theren Windrunner', 'Aelindra Dawnleaf', 'Caelynn Mistbough'],
    Dwarf: ['Aldric Stonehelm', 'Brynja Ironfoot', 'Torin Deepdelver', 'Hilda Forgeheart', 'Dain Coppervein'],
    Halfling: ['Milo Underbough', 'Pippa Swiftfoot', 'Rosie Goodbarrel', 'Finnegan Bramble', 'Lidda Tealeaf'],
    'Half-Elf': ['Vespera Nightbreeze', 'Kaelen Riverrun', 'Elara Duskwalker', 'Dorian Mistvale', 'Sera Thorne'],
    'Half-Orc': ['Korrak Ashblood', 'Shautha Ironjaw', 'Gromm Stonefist', 'Vola Redtusk', 'Thokk Stormbrow'],
    Tiefling: ['Mordai Embervein', 'Kallista Ashborn', 'Orianna Cinder', 'Damakos Nightstar', 'Zariel Dusk'],
    Dragonborn: ['Rhogar Flamecrest', 'Akra Goldscale', 'Sora Frostwing', 'Balasar Stormfang', 'Medrash Ember'],
    Gnome: ['Zook Copperkettle', 'Nissa Glimmerwick', 'Alston Tinker', 'Bimpnottin Sparkgear', 'Orla Gearwright'],
};

/** Pick a fitting fantasy name for the chosen race, avoiding the current name when possible. */
export function randomHeroName(race: string, exclude?: string): string {
    const pool = RACE_NAMES[race] ?? RACE_NAMES.Human;
    const normExclude = (exclude ?? '').trim().toLowerCase();
    const choices = pool.filter(n => n.toLowerCase() !== normExclude);
    const list = choices.length ? choices : pool;
    return list[Math.floor(Math.random() * list.length)];
}

/** Combine a base starter appearance with any toggled visual style chips cleanly. */
export function composeAppearanceWithChips(base: string, chips: readonly string[]): string {
    const cleanBase = base.trim().replace(/\.+$/, '');
    if (!chips.length) return cleanBase ? `${cleanBase}.` : '';
    const details = chips.map(c => c.toLowerCase()).join(', ');
    if (!cleanBase) return `Adventurer featuring ${details}.`;
    return `${cleanBase}; notable details: ${details}.`;
}

/** Preview Level-1 Armor Class matching the engine's starting gear and Unarmored Defense rules. */
export function previewAc(className: string, stats: CharacterStats, fightingStyle?: FightingStyle): number {
    const dex = modifier(stats.dex);
    const con = modifier(stats.con);
    const key = className.trim().toLowerCase();
    if (key === 'fighter') {
        // Chain mail (16) + shield (+2) + Defense style (+1)
        return 18 + (fightingStyle === 'defense' ? 1 : 0);
    }
    if (key === 'cleric') {
        // Scale mail (14 + min(2, DEX)) + shield (+2)
        return 16 + Math.min(2, dex);
    }
    if (key === 'barbarian') {
        // Unarmored Defense: 10 + DEX + CON
        return 10 + dex + con;
    }
    if (key === 'rogue') {
        // Leather armor: 11 + DEX
        return 11 + dex;
    }
    // Wizard (unarmored)
    return 10 + dex;
}
