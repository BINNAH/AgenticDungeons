/**
 * Character creation rules: hit points, starting equipment, default spells.
 */
import type { Ability, CharacterInventory, CharacterStats, SpellSlotLevel, SpellSlotState } from '../types';

/** Ability modifier for a score. */
export function abilityModifier(score: number): number {
    return Math.floor((score - 10) / 2);
}

/** Ability modifier from a stat block, 0 when stats are missing. */
export function getMod(stats: CharacterStats | null | undefined, ability: keyof CharacterStats): number {
    if (!stats) return 0;
    return abilityModifier(stats[ability]);
}

/** Hit die size by class (d-N). Falls back to d8. */
export function hitDieSize(charClass: string | null): number {
    switch ((charClass || '').toLowerCase()) {
        case 'barbarian': return 12;
        case 'fighter': case 'paladin': case 'ranger': return 10;
        case 'wizard': case 'sorcerer': return 6;
        default: return 8;
    }
}

/** Calculate default HP max from class, level, and CON modifier */
export function calculateHpMax(charClass: string | null, level: number, stats: CharacterStats | null): number {
    const conMod = stats ? abilityModifier(stats.con) : 0;
    const hitDie = hitDieSize(charClass);
    // Level 1: max hit die + CON mod. Higher levels: avg + CON mod per level.
    return Math.max(1, hitDie + conMod + (level - 1) * (Math.floor(hitDie / 2) + 1 + conMod));
}

// ── Starting Equipment ──────────────────────────────────────────────

/** Get default starting equipment for a class. */
export function getStartingEquipment(charClass: string): CharacterInventory {
    switch ((charClass || '').toLowerCase()) {
        case 'barbarian': return {
            equipped: { weapon: 'greataxe' },
            items: [
                { index: 'greataxe', name: 'Greataxe', quantity: 1, type: 'weapon' },
                { index: 'handaxe', name: 'Handaxe', quantity: 2, type: 'weapon' },
                { index: 'javelin', name: 'Javelin', quantity: 4, type: 'weapon' },
            ],
            gold: 10,
        };
        case 'fighter': return {
            equipped: { weapon: 'longsword', armor: 'chain-mail', shield: true },
            items: [
                { index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' },
                { index: 'chain-mail', name: 'Chain Mail', quantity: 1, type: 'armor' },
                { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
                { index: 'crossbow-light', name: 'Crossbow, light', quantity: 1, type: 'weapon' },
            ],
            gold: 10,
        };
        case 'paladin': return {
            equipped: { weapon: 'longsword', armor: 'chain-mail', shield: true },
            items: [
                { index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' },
                { index: 'chain-mail', name: 'Chain Mail', quantity: 1, type: 'armor' },
                { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
                { index: 'javelin', name: 'Javelin', quantity: 5, type: 'weapon' },
            ],
            gold: 10,
        };
        case 'ranger': return {
            equipped: { weapon: 'longbow', armor: 'scale-mail' },
            items: [
                { index: 'longbow', name: 'Longbow', quantity: 1, type: 'weapon' },
                { index: 'shortsword', name: 'Shortsword', quantity: 1, type: 'weapon' },
                { index: 'scale-mail', name: 'Scale Mail', quantity: 1, type: 'armor' },
            ],
            gold: 10,
        };
        case 'rogue': return {
            equipped: { weapon: 'rapier', armor: 'leather-armor' },
            items: [
                { index: 'rapier', name: 'Rapier', quantity: 1, type: 'weapon' },
                { index: 'shortbow', name: 'Shortbow', quantity: 1, type: 'weapon' },
                { index: 'dagger', name: 'Dagger', quantity: 2, type: 'weapon' },
                { index: 'leather-armor', name: 'Leather Armor', quantity: 1, type: 'armor' },
            ],
            gold: 10,
        };
        case 'cleric': return {
            equipped: { weapon: 'mace', armor: 'scale-mail', shield: true },
            items: [
                { index: 'mace', name: 'Mace', quantity: 1, type: 'weapon' },
                { index: 'scale-mail', name: 'Scale Mail', quantity: 1, type: 'armor' },
                { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
                { index: 'crossbow-light', name: 'Crossbow, light', quantity: 1, type: 'weapon' },
            ],
            gold: 10,
        };
        case 'wizard': return {
            equipped: { weapon: 'quarterstaff' },
            items: [
                { index: 'quarterstaff', name: 'Quarterstaff', quantity: 1, type: 'weapon' },
                { index: 'dagger', name: 'Dagger', quantity: 1, type: 'weapon' },
            ],
            gold: 10,
        };
        case 'sorcerer': case 'warlock': return {
            equipped: { weapon: 'crossbow-light' },
            items: [
                { index: 'crossbow-light', name: 'Crossbow, light', quantity: 1, type: 'weapon' },
                { index: 'dagger', name: 'Dagger', quantity: 2, type: 'weapon' },
            ],
            gold: 10,
        };
        case 'bard': return {
            equipped: { weapon: 'rapier', armor: 'leather-armor' },
            items: [
                { index: 'rapier', name: 'Rapier', quantity: 1, type: 'weapon' },
                { index: 'dagger', name: 'Dagger', quantity: 1, type: 'weapon' },
                { index: 'leather-armor', name: 'Leather Armor', quantity: 1, type: 'armor' },
            ],
            gold: 10,
        };
        case 'druid': return {
            equipped: { weapon: 'scimitar', armor: 'leather-armor', shield: true },
            items: [
                { index: 'scimitar', name: 'Scimitar', quantity: 1, type: 'weapon' },
                { index: 'leather-armor', name: 'Leather Armor', quantity: 1, type: 'armor' },
                { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
            ],
            gold: 10,
        };
        case 'monk': return {
            equipped: { weapon: 'shortsword' },
            items: [
                { index: 'shortsword', name: 'Shortsword', quantity: 1, type: 'weapon' },
                { index: 'dart', name: 'Dart', quantity: 10, type: 'weapon' },
            ],
            gold: 5,
        };
        default: return {
            equipped: { weapon: 'club' },
            items: [
                { index: 'club', name: 'Club', quantity: 1, type: 'weapon' },
            ],
            gold: 5,
        };
    }
}

// ── Default Spell State ─────────────────────────────────────────────

/** Spell slot progression for levels 1-5 (full casters). */
const FULL_CASTER_SLOTS: Record<number, Record<number, number>> = {
    1: { 1: 2 },
    2: { 1: 3 },
    3: { 1: 4, 2: 2 },
    4: { 1: 4, 2: 3 },
    5: { 1: 4, 2: 3, 3: 2 },
};

/** Half-caster spell slot progression (Paladin, Ranger — start at level 2). */
const HALF_CASTER_SLOTS: Record<number, Record<number, number>> = {
    2: { 1: 2 },
    3: { 1: 3 },
    4: { 1: 3 },
    5: { 1: 4, 2: 2 },
};

/** Get default spell state for a spellcasting class at a given level. */
export function getDefaultSpellState(charClass: string, level: number): SpellSlotState | null {
    let slotTable: Record<number, number> | undefined;
    let cantrips: string[] = [];
    let knownSpells: string[] = [];

    switch ((charClass || '').toLowerCase()) {
        case 'wizard':
            slotTable = FULL_CASTER_SLOTS[Math.min(level, 5)];
            cantrips = ['fire-bolt', 'ray-of-frost', 'mage-hand'];
            knownSpells = ['magic-missile', 'burning-hands', 'shield', 'sleep', 'mage-armor'];
            break;
        case 'sorcerer':
            slotTable = FULL_CASTER_SLOTS[Math.min(level, 5)];
            cantrips = ['fire-bolt', 'ray-of-frost', 'light', 'prestidigitation'];
            knownSpells = ['magic-missile', 'burning-hands', 'shield'];
            break;
        case 'bard':
            slotTable = FULL_CASTER_SLOTS[Math.min(level, 5)];
            cantrips = ['light', 'prestidigitation', 'mage-hand'];
            knownSpells = ['sleep'];
            break;
        case 'cleric':
            slotTable = FULL_CASTER_SLOTS[Math.min(level, 5)];
            cantrips = ['sacred-flame', 'guidance', 'light'];
            if (level >= 4) cantrips.push('spare-the-dying');
            // Clerics are prepared casters — WIS mod + level spells, but we pre-populate a good default set
            knownSpells = ['cure-wounds', 'healing-word', 'guiding-bolt', 'bless', 'shield-of-faith'];
            if (level >= 3) knownSpells.push('spiritual-weapon', 'hold-person', 'lesser-restoration', 'prayer-of-healing');
            if (level >= 5) knownSpells.push('spirit-guardians', 'revivify', 'mass-healing-word', 'dispel-magic');
            break;
        case 'druid':
            slotTable = FULL_CASTER_SLOTS[Math.min(level, 5)];
            break;
        case 'warlock':
            // Warlock is special (Pact Magic) but simplify for now
            slotTable = { 1: Math.min(level, 2) };
            cantrips = ['fire-bolt', 'prestidigitation'];
            knownSpells = ['burning-hands'];
            break;
        case 'paladin': case 'ranger':
            if (level < 2) return null; // half-casters get spells at level 2
            slotTable = HALF_CASTER_SLOTS[Math.min(level, 5)];
            break;
        default:
            return null; // not a spellcaster
    }

    if (!slotTable) return null;

    const slots: Record<number, SpellSlotLevel> = {};
    for (const [lvl, max] of Object.entries(slotTable)) {
        slots[Number(lvl)] = { max, used: 0 };
    }

    return { slots, knownSpells, preparedSpells: knownSpells, cantrips };
}

// ── Suggested ability scores ─────────────────────────────────────────

/** The 5e standard array. */
export const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];

/** The abilities each class cares about most, best first. */
export const CLASS_ABILITY_PRIORITY: Record<string, Ability[]> = {
    barbarian: ['str', 'con', 'dex', 'wis', 'cha', 'int'],
    bard: ['cha', 'dex', 'con', 'wis', 'int', 'str'],
    cleric: ['wis', 'con', 'str', 'cha', 'dex', 'int'],
    druid: ['wis', 'con', 'dex', 'int', 'cha', 'str'],
    fighter: ['str', 'con', 'dex', 'wis', 'cha', 'int'],
    monk: ['dex', 'wis', 'con', 'str', 'int', 'cha'],
    paladin: ['str', 'cha', 'con', 'wis', 'dex', 'int'],
    ranger: ['dex', 'wis', 'con', 'str', 'int', 'cha'],
    rogue: ['dex', 'int', 'con', 'cha', 'wis', 'str'],
    sorcerer: ['cha', 'con', 'dex', 'wis', 'int', 'str'],
    warlock: ['cha', 'con', 'dex', 'wis', 'int', 'str'],
    wizard: ['int', 'con', 'dex', 'wis', 'cha', 'str'],
};

/** Assign the best scores to the abilities the class cares about most. */
export function suggestStats(charClass: string | null | undefined, scores: number[] = STANDARD_ARRAY): CharacterStats {
    const order = CLASS_ABILITY_PRIORITY[(charClass ?? '').toLowerCase()] ?? ['str', 'dex', 'con', 'int', 'wis', 'cha'];
    const sorted = [...scores].sort((a, b) => b - a);
    const stats: CharacterStats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    order.forEach((ability, i) => { stats[ability] = sorted[i] ?? 10; });
    return stats;
}

// ── Skill Proficiencies & XP Progression ─────────────────────────────

/** Default class skill proficiencies (5e SRD style). */
export const CLASS_SKILL_PROFICIENCIES: Record<string, string[]> = {
    barbarian: ['athletics', 'intimidation', 'nature', 'survival'],
    bard: ['deception', 'insight', 'perception', 'performance', 'persuasion'],
    cleric: ['insight', 'medicine', 'persuasion', 'religion'],
    druid: ['animal_handling', 'medicine', 'nature', 'perception', 'survival'],
    fighter: ['athletics', 'intimidation', 'perception', 'survival'],
    monk: ['acrobatics', 'athletics', 'insight', 'stealth'],
    paladin: ['athletics', 'insight', 'intimidation', 'persuasion', 'religion'],
    ranger: ['animal_handling', 'athletics', 'nature', 'perception', 'stealth', 'survival'],
    rogue: ['acrobatics', 'deception', 'investigation', 'perception', 'sleight_of_hand', 'stealth'],
    sorcerer: ['arcana', 'deception', 'intimidation', 'persuasion'],
    warlock: ['arcana', 'deception', 'history', 'intimidation', 'investigation'],
    wizard: ['arcana', 'history', 'insight', 'investigation'],
};

/** Whether a character's class grants proficiency in a normalized skill name (e.g. "sleight_of_hand"). */
export function isProficientInSkill(charClass: string | null | undefined, skill: string): boolean {
    const list = CLASS_SKILL_PROFICIENCIES[(charClass ?? '').toLowerCase()];
    return !!list && list.includes(skill.toLowerCase().replace(/\s+/g, '_'));
}

/** 5e SRD cumulative XP required for levels 1–20 (index = level - 1). */
export const LEVEL_XP_THRESHOLDS = [
    0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000,
    85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000,
] as const;

/** Cumulative XP required to reach `level + 1`, or null at max level (20). */
export function xpForNextLevel(level: number): number | null {
    const idx = Math.max(1, Math.floor(level));
    return idx < LEVEL_XP_THRESHOLDS.length ? LEVEL_XP_THRESHOLDS[idx] : null;
}
