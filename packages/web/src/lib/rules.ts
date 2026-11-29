/**
 * The bits of 5e (SRD 5.1) the character screens need: classes, races,
 * ability scores. The server is the source of truth for anything it
 * computes (HP, AC, gear); these are for previews and pickers.
 */
import type { CharacterStats } from './types';

export type Ability = keyof CharacterStats;

export const ABILITIES: { key: Ability; abbr: string; label: string }[] = [
    { key: 'str', abbr: 'STR', label: 'Strength' },
    { key: 'dex', abbr: 'DEX', label: 'Dexterity' },
    { key: 'con', abbr: 'CON', label: 'Constitution' },
    { key: 'int', abbr: 'INT', label: 'Intelligence' },
    { key: 'wis', abbr: 'WIS', label: 'Wisdom' },
    { key: 'cha', abbr: 'CHA', label: 'Charisma' },
];

export interface ClassInfo {
    name: string;
    hitDie: number;
    role: string;
    /** Abilities that matter most, best first (used for "suggest"). */
    priority: Ability[];
    gear: string;
    icon: string;
}

export const CLASSES: ClassInfo[] = [
    { name: 'Barbarian', hitDie: 12, role: 'Rage-fuelled front-liner who shrugs off hits.', priority: ['str', 'con', 'dex', 'wis', 'cha', 'int'], gear: 'Greataxe, handaxes, javelins', icon: '🪓' },
    { name: 'Bard', hitDie: 8, role: 'Silver-tongued performer whose songs are magic.', priority: ['cha', 'dex', 'con', 'wis', 'int', 'str'], gear: 'Rapier, dagger, leather armor', icon: '🎻' },
    { name: 'Cleric', hitDie: 8, role: 'Divine caster: heals allies, smites the unholy.', priority: ['wis', 'con', 'str', 'cha', 'dex', 'int'], gear: 'Mace, scale mail, shield, light crossbow', icon: '✨' },
    { name: 'Druid', hitDie: 8, role: 'Nature caster who calls on beasts and storms.', priority: ['wis', 'con', 'dex', 'int', 'cha', 'str'], gear: 'Scimitar, leather armor, shield', icon: '🌿' },
    { name: 'Fighter', hitDie: 10, role: 'Master of arms and armor; reliable in any fight.', priority: ['str', 'con', 'dex', 'wis', 'cha', 'int'], gear: 'Longsword, chain mail, shield, light crossbow', icon: '⚔️' },
    { name: 'Monk', hitDie: 8, role: 'Unarmored martial artist, fast and precise.', priority: ['dex', 'wis', 'con', 'str', 'int', 'cha'], gear: 'Shortsword, darts, club', icon: '👊' },
    { name: 'Paladin', hitDie: 10, role: 'Holy knight: heavy armor, healing hands.', priority: ['str', 'cha', 'con', 'wis', 'dex', 'int'], gear: 'Longsword, chain mail, shield, javelin', icon: '🛡️' },
    { name: 'Ranger', hitDie: 10, role: 'Wilderness hunter with bow and blade.', priority: ['dex', 'wis', 'con', 'str', 'int', 'cha'], gear: 'Longbow, shortsword, scale mail', icon: '🏹' },
    { name: 'Rogue', hitDie: 8, role: 'Sneaky, skilled, and deadly from the shadows.', priority: ['dex', 'int', 'con', 'cha', 'wis', 'str'], gear: 'Rapier, shortbow, dagger, leather armor', icon: '🗡️' },
    { name: 'Sorcerer', hitDie: 6, role: 'Innate spellcaster with raw, wild power.', priority: ['cha', 'con', 'dex', 'wis', 'int', 'str'], gear: 'Light crossbow, dagger', icon: '🔥' },
    { name: 'Warlock', hitDie: 8, role: 'Caster bound to an otherworldly patron.', priority: ['cha', 'con', 'dex', 'wis', 'int', 'str'], gear: 'Light crossbow, dagger', icon: '👁️' },
    { name: 'Wizard', hitDie: 6, role: 'Scholar of arcane magic with a deep spellbook.', priority: ['int', 'con', 'dex', 'wis', 'cha', 'str'], gear: 'Quarterstaff, dagger', icon: '📜' },
];

export const GENDERS = ['Male', 'Female', 'Non-Binary'] as const;

export const RACES: { name: string; blurb: string }[] = [
    { name: 'Human', blurb: 'Adaptable and ambitious.' },
    { name: 'Elf', blurb: 'Graceful, long-lived, keen-sensed.' },
    { name: 'Dwarf', blurb: 'Stout, stubborn, hard to kill.' },
    { name: 'Halfling', blurb: 'Small, lucky, and brave.' },
    { name: 'Gnome', blurb: 'Curious tinkerers and illusionists.' },
    { name: 'Half-Elf', blurb: 'Charming wanderers between two worlds.' },
    { name: 'Half-Orc', blurb: 'Fierce, strong, relentless.' },
    { name: 'Tiefling', blurb: 'Infernal heritage, sharp wits.' },
    { name: 'Dragonborn', blurb: 'Proud draconic warriors.' },
];

export function classInfo(name: string | null | undefined): ClassInfo | undefined {
    return CLASSES.find(c => c.name.toLowerCase() === (name ?? '').toLowerCase());
}

export const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];
export const POINT_BUY_BUDGET = 27;
const POINT_COST: Record<number, number> = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };

export function pointCost(stats: CharacterStats): number {
    return ABILITIES.reduce((sum, a) => sum + (POINT_COST[stats[a.key]] ?? 99), 0);
}

export function modifier(score: number): number {
    return Math.floor((score - 10) / 2);
}

export function signed(n: number): string {
    return n >= 0 ? `+${n}` : `${n}`;
}

export function proficiency(level: number): number {
    return Math.ceil(level / 4) + 1;
}

/** Same formula the server uses: max hit die + CON at level 1, then average + CON per level. */
export function previewHp(className: string, level: number, stats: CharacterStats): number {
    const die = classInfo(className)?.hitDie ?? 8;
    const con = modifier(stats.con);
    return Math.max(1, die + con + (level - 1) * (Math.floor(die / 2) + 1 + con));
}

/** Assign the best scores to the class's most important abilities. */
export function suggestStats(className: string, scores: number[] = STANDARD_ARRAY): CharacterStats {
    const order = classInfo(className)?.priority ?? ['str', 'dex', 'con', 'int', 'wis', 'cha'];
    const sorted = [...scores].sort((a, b) => b - a);
    const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    order.forEach((ability, i) => { stats[ability] = sorted[i] ?? 10; });
    return stats;
}

/** 4d6, drop the lowest, six times. */
export function rollScores(): { total: number; dice: number[] }[] {
    return Array.from({ length: 6 }, () => {
        const dice = Array.from({ length: 4 }, () => 1 + Math.floor(Math.random() * 6));
        const kept = [...dice].sort((a, b) => b - a).slice(0, 3);
        return { total: kept.reduce((a, b) => a + b, 0), dice };
    });
}
