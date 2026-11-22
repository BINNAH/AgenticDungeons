/**
 * Character creation rules: hit points, starting equipment, default spells.
 */
import type { CharacterInventory, CharacterStats, SpellSlotLevel, SpellSlotState } from '../types';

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
