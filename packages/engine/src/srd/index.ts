/**
 * SRD 5.1 lookups — typed Map-based access to the bundled reference data.
 *
 * The data is small enough for direct Map lookups with fuzzy name matching.
 * See NOTICE.md at the repo root for the CC-BY-4.0 attribution.
 */
import type { CharacterStats } from '../types';

import weaponsData from './weapons.json' with { type: 'json' };
import armorData from './armor.json' with { type: 'json' };
import monstersData from './monsters.json' with { type: 'json' };
import spellsData from './spells.json' with { type: 'json' };
import conditionsData from './conditions.json' with { type: 'json' };

// ── Types ────────────────────────────────────────────────────────────

export interface SrdWeapon {
    index: string;
    name: string;
    weapon_category: 'Simple' | 'Martial';
    weapon_range: 'Melee' | 'Ranged';
    damage: { damage_dice: string; damage_type: string };
    range: { normal: number; long?: number };
    thrown_range?: { normal: number; long: number };
    properties: string[];
    two_handed_damage?: { damage_dice: string; damage_type: string };
    cost: { quantity: number; unit: string };
    weight: number;
}

export interface SrdArmorClass {
    base: number;
    dex_bonus: boolean;
    max_bonus: number | null;
}

export interface SrdArmor {
    index: string;
    name: string;
    armor_category: 'Light' | 'Medium' | 'Heavy' | 'Shield';
    armor_class: SrdArmorClass;
    str_minimum: number;
    stealth_disadvantage: boolean;
    cost: { quantity: number; unit: string };
    weight: number;
}

export interface SrdMonsterOnHitSave {
    ability: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
    dc: number;
    condition?: string;
    damage_dice?: string;
    damage_type?: string;
    half_on_save?: boolean;
    on_zero_hp?: 'stable_poisoned_paralyzed';
}

export interface SrdMonsterAction {
    name: string;
    desc: string;
    attack_bonus: number;
    damage_dice: string;
    damage_type: string;
    on_hit_save?: SrdMonsterOnHitSave;
}

export interface SrdMonsterMultiattack {
    desc: string;
    attacks: { action: string; count?: number }[];
}

export interface SrdMonster {
    index: string;
    name: string;
    size: string;
    type: string;
    alignment: string;
    armor_class: number;
    hit_points: number;
    hit_dice: string;
    speed: Record<string, number>;
    str: number; dex: number; con: number;
    int: number; wis: number; cha: number;
    challenge_rating: number;
    xp: number;
    damage_vulnerabilities?: string[];
    damage_resistances?: string[];
    damage_immunities?: string[];
    condition_immunities?: string[];
    special_abilities: { name: string; desc: string }[];
    multiattack?: SrdMonsterMultiattack;
    actions: SrdMonsterAction[];
}

export interface SrdSpellDamage {
    damage_dice: string;
    damage_type: string;
    dart_count?: number; // for Magic Missile / Scorching Ray
    upcast_dice?: string; // extra dice per slot above base (e.g. "1d6", "2d8")
    upcast_darts?: number; // extra darts/rays per slot above base
    upcast_step?: number; // slot levels per upcast_dice increment (default 1; Spiritual Weapon = 2)
    add_modifier?: boolean; // add spellcasting ability modifier to damage (e.g. Spiritual Weapon)
}

export interface SrdSpellHealing {
    healing_dice: string;   // e.g. "1d8", "2d8", "0" for flat
    add_modifier: boolean;  // add spellcasting ability modifier?
    set_hp?: number;        // for Revivify: set HP to this value instead of rolling
    upcast_dice?: string;   // extra healing dice per slot above base
    max_targets?: number;   // max creatures healed (default 1; 6 for Prayer of Healing / Mass Healing Word)
}

export interface SrdSpell {
    index: string;
    name: string;
    level: number;
    school: string;
    casting_time: string;
    range: string;
    components: string[];
    material?: string;
    duration: string;
    concentration: boolean;
    desc: string;
    higher_level?: string;
    attack_type?: 'ranged' | 'melee';
    auto_hit?: boolean;
    damage?: SrdSpellDamage;
    healing?: SrdSpellHealing;
    dc?: { type: string; on_success: string };
    area_of_effect?: { type: string; size: number };
    applies_condition?: string;
    repeat_save?: boolean;
    cantrip_scales?: boolean;
    classes: string[];
}

export interface SrdCondition {
    index: string;
    name: string;
    desc: string[];
}

// ── Maps ─────────────────────────────────────────────────────────────

function indexBy<T extends { index: string }>(items: T[]): Map<string, T> {
    return new Map(items.map(item => [item.index, item]));
}

const weapons = indexBy(weaponsData as SrdWeapon[]);
const armor = indexBy(armorData as SrdArmor[]);
const monsters = indexBy(monstersData as unknown as SrdMonster[]);
const spells = indexBy(spellsData as unknown as SrdSpell[]);
const conditions = indexBy(conditionsData as SrdCondition[]);

// ── Lookup by index ──────────────────────────────────────────────────

export function getWeapon(index: string): SrdWeapon | undefined { return weapons.get(index); }
export function getArmor(index: string): SrdArmor | undefined { return armor.get(index); }
export function getMonster(index: string): SrdMonster | undefined { return monsters.get(index); }
export function getSpell(index: string): SrdSpell | undefined { return spells.get(index); }
export function getCondition(index: string): SrdCondition | undefined { return conditions.get(index); }

// ── List helpers ─────────────────────────────────────────────────────

export function listWeapons(): SrdWeapon[] { return [...weapons.values()]; }
export function listArmor(): SrdArmor[] { return [...armor.values()]; }
export function listMonsters(): SrdMonster[] { return [...monsters.values()]; }
export function listConditions(): SrdCondition[] { return [...conditions.values()]; }

export function listSpells(opts?: { className?: string; level?: number }): SrdSpell[] {
    let result = [...spells.values()];
    if (opts?.className) {
        const cls = opts.className.toLowerCase();
        result = result.filter(s => s.classes.includes(cls));
    }
    if (opts?.level !== undefined) {
        result = result.filter(s => s.level === opts.level);
    }
    return result;
}

// ── Fuzzy finders (exact → startsWith → includes) ───────────────────

function fuzzyFind<T extends { index: string; name: string }>(map: Map<string, T>, query: string): T | undefined {
    const q = query.toLowerCase().trim();
    const byIndex = map.get(q);
    if (byIndex) return byIndex;
    const values = [...map.values()];
    return values.find(v => v.name.toLowerCase() === q)
        || values.find(v => v.name.toLowerCase().startsWith(q))
        || values.find(v => v.name.toLowerCase().includes(q))
        || values.find(v => v.index.includes(q));
}

export function findWeaponByName(name: string): SrdWeapon | undefined { return fuzzyFind(weapons, name); }
export function findArmorByName(name: string): SrdArmor | undefined { return fuzzyFind(armor, name); }
export function findMonsterByName(name: string): SrdMonster | undefined { return fuzzyFind(monsters, name); }
export function findSpellByName(name: string): SrdSpell | undefined { return fuzzyFind(spells, name); }
export function findConditionByName(name: string): SrdCondition | undefined { return fuzzyFind(conditions, name); }

// ── Derived helpers ──────────────────────────────────────────────────

/** Determine which ability score a weapon uses for attack/damage. */
export function getWeaponAbility(weapon: SrdWeapon, stats?: CharacterStats | null): 'str' | 'dex' {
    if (weapon.weapon_range === 'Ranged') return 'dex';
    if (weapon.properties.includes('finesse') && stats) {
        const strMod = Math.floor((stats.str - 10) / 2);
        const dexMod = Math.floor((stats.dex - 10) / 2);
        return dexMod > strMod ? 'dex' : 'str';
    }
    if (weapon.properties.includes('finesse')) return 'dex'; // default finesse to DEX if no stats
    return 'str';
}

/** Calculate AC from equipped armor + DEX modifier. */
export function calculateArmorAC(armorPiece: SrdArmor | undefined, hasShield: boolean, dexMod: number): number {
    let ac = 10 + dexMod; // unarmored default
    if (armorPiece && armorPiece.armor_category !== 'Shield') {
        const { base, dex_bonus, max_bonus } = armorPiece.armor_class;
        if (dex_bonus) {
            ac = base + (max_bonus != null ? Math.min(dexMod, max_bonus) : dexMod);
        } else {
            ac = base;
        }
    }
    if (hasShield) ac += 2;
    return ac;
}

/** Get proficiency bonus for a given character level. */
export function getProficiencyBonus(level: number): number {
    return Math.ceil(level / 4) + 1;
}

/** Get spellcasting ability for a class. */
export function getSpellcastingAbility(charClass: string): keyof CharacterStats | null {
    switch (charClass.toLowerCase()) {
        case 'wizard': return 'int';
        case 'sorcerer': case 'warlock': case 'bard': case 'paladin': return 'cha';
        case 'cleric': case 'druid': case 'ranger': return 'wis';
        default: return null;
    }
}
