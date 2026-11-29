/**
 * Browser-safe 5e SRD class data: skills, saving throw proficiencies,
 * expertise, unarmored defense, and class features.
 *
 * Shared by the engine and the web UI (via `@agentic-dungeons/engine/class-features`)
 * with zero Node/SQLite dependencies so both sides stay in sync.
 */
import type { Ability, CharacterStats } from './types';

// ── Skills ───────────────────────────────────────────────────────────

export interface SkillDef {
    key: string;
    name: string;
    ability: Ability;
}

/** All 18 5e skills, in standard alphabetical order. */
export const SKILLS: readonly SkillDef[] = [
    { key: 'acrobatics', name: 'Acrobatics', ability: 'dex' },
    { key: 'animal_handling', name: 'Animal Handling', ability: 'wis' },
    { key: 'arcana', name: 'Arcana', ability: 'int' },
    { key: 'athletics', name: 'Athletics', ability: 'str' },
    { key: 'deception', name: 'Deception', ability: 'cha' },
    { key: 'history', name: 'History', ability: 'int' },
    { key: 'insight', name: 'Insight', ability: 'wis' },
    { key: 'intimidation', name: 'Intimidation', ability: 'cha' },
    { key: 'investigation', name: 'Investigation', ability: 'int' },
    { key: 'medicine', name: 'Medicine', ability: 'wis' },
    { key: 'nature', name: 'Nature', ability: 'int' },
    { key: 'perception', name: 'Perception', ability: 'wis' },
    { key: 'performance', name: 'Performance', ability: 'cha' },
    { key: 'persuasion', name: 'Persuasion', ability: 'cha' },
    { key: 'religion', name: 'Religion', ability: 'int' },
    { key: 'sleight_of_hand', name: 'Sleight of Hand', ability: 'dex' },
    { key: 'stealth', name: 'Stealth', ability: 'dex' },
    { key: 'survival', name: 'Survival', ability: 'wis' },
] as const;

/** Default class skill proficiencies (5e SRD style). */
export const CLASS_SKILL_PROFICIENCIES: Record<string, readonly string[]> = {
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

/** Class skills that grant Expertise (double proficiency bonus) from level 1. */
export const CLASS_SKILL_EXPERTISE: Record<string, readonly string[]> = {
    rogue: ['sleight_of_hand', 'stealth'],
};

/** 5e saving throw proficiencies per class. */
export const SAVE_PROFICIENCIES: Record<string, readonly Ability[]> = {
    barbarian: ['str', 'con'],
    bard: ['dex', 'cha'],
    cleric: ['wis', 'cha'],
    druid: ['int', 'wis'],
    fighter: ['str', 'con'],
    monk: ['str', 'dex'],
    paladin: ['wis', 'cha'],
    ranger: ['str', 'dex'],
    rogue: ['dex', 'int'],
    sorcerer: ['con', 'cha'],
    warlock: ['wis', 'cha'],
    wizard: ['int', 'wis'],
};

function normClass(charClass: string | null | undefined): string {
    return (charClass ?? '').trim().toLowerCase();
}

function normSkill(skill: string): string {
    return skill.trim().toLowerCase().replace(/\s+/g, '_');
}

export function proficiencyBonus(level: number): number {
    return Math.ceil(Math.max(1, level) / 4) + 1;
}

export function isProficientInSkill(charClass: string | null | undefined, skill: string): boolean {
    const list = CLASS_SKILL_PROFICIENCIES[normClass(charClass)];
    return !!list && list.includes(normSkill(skill));
}

export function hasSkillExpertise(charClass: string | null | undefined, level: number, skill: string): boolean {
    if (level < 1) return false;
    const list = CLASS_SKILL_EXPERTISE[normClass(charClass)];
    return !!list && list.includes(normSkill(skill));
}

export function isProficientInSave(charClass: string | null | undefined, ability: Ability): boolean {
    const list = SAVE_PROFICIENCIES[normClass(charClass)];
    return !!list && list.includes(ability);
}

/** Total modifier for a skill check (ability mod + prof or 2× prof with Expertise). */
export function skillModifier(
    charClass: string | null | undefined,
    level: number,
    stats: CharacterStats,
    skill: SkillDef,
): { total: number; proficient: boolean; expertise: boolean } {
    const base = Math.floor((stats[skill.ability] - 10) / 2);
    const proficient = isProficientInSkill(charClass, skill.key);
    const expertise = proficient && hasSkillExpertise(charClass, level, skill.key);
    const prof = proficiencyBonus(level);
    const bonus = expertise ? prof * 2 : proficient ? prof : 0;
    return { total: base + bonus, proficient, expertise };
}

/** Total modifier for a saving throw (ability mod + prof if proficient). */
export function saveModifier(
    charClass: string | null | undefined,
    level: number,
    stats: CharacterStats,
    ability: Ability,
): { total: number; proficient: boolean } {
    const base = Math.floor((stats[ability] - 10) / 2);
    const proficient = isProficientInSave(charClass, ability);
    return { total: base + (proficient ? proficiencyBonus(level) : 0), proficient };
}

// ── Unarmored Defense ────────────────────────────────────────────────

/**
 * Unarmored AC formula when wearing no armor.
 * - Barbarian: 10 + DEX + CON (shield allowed)
 * - Monk: 10 + DEX + WIS (only without shield)
 * - Everyone else: 10 + DEX (+2 if shield)
 */
export function unarmoredAc(
    charClass: string | null | undefined,
    stats: CharacterStats,
    hasShield: boolean,
): number {
    const dex = Math.floor((stats.dex - 10) / 2);
    const cls = normClass(charClass);
    if (cls === 'barbarian') {
        const con = Math.floor((stats.con - 10) / 2);
        return 10 + dex + con + (hasShield ? 2 : 0);
    }
    if (cls === 'monk' && !hasShield) {
        const wis = Math.floor((stats.wis - 10) / 2);
        return 10 + dex + wis;
    }
    return 10 + dex + (hasShield ? 2 : 0);
}

// ── Class Features ───────────────────────────────────────────────────

export type FeatureId =
    | 'rage'
    | 'unarmored_defense'
    | 'reckless_attack'
    | 'danger_sense'
    | 'second_wind'
    | 'action_surge'
    | 'sneak_attack'
    | 'expertise'
    | 'cunning_action'
    | 'arcane_recovery'
    | 'preserve_life';

export type FeatureActionCost = 'action' | 'bonus' | 'free' | 'out_of_combat';

export interface ClassFeatureDef {
    id: FeatureId;
    name: string;
    className: string;
    minLevel: number;
    kind: 'active' | 'passive';
    actionCost?: FeatureActionCost;
    recharge?: 'short' | 'long';
    /** Maximum uses per rest at `level`, or null if unlimited / passive. */
    maxUses?: (level: number) => number | null;
    summary: string;
}

/** 5e SRD Rage uses per long rest (null = unlimited at level 20). */
export function rageMaxUses(level: number): number | null {
    if (level >= 20) return null;
    if (level >= 17) return 6;
    if (level >= 12) return 5;
    if (level >= 6) return 4;
    if (level >= 3) return 3;
    return 2;
}

/** 5e SRD Rage melee STR damage bonus. */
export function rageDamageBonus(level: number): number {
    if (level >= 16) return 4;
    if (level >= 9) return 3;
    return 2;
}

/** 5e SRD Rogue Sneak Attack d6 count. */
export function sneakAttackDice(level: number): number {
    return Math.ceil(Math.max(1, level) / 2);
}

/** 5e SRD Wizard Arcane Recovery total slot levels. */
export function arcaneRecoveryBudget(level: number): number {
    return Math.ceil(Math.max(1, level) / 2);
}

export const CLASS_FEATURES: readonly ClassFeatureDef[] = [
    // Barbarian
    {
        id: 'rage',
        name: 'Rage',
        className: 'barbarian',
        minLevel: 1,
        kind: 'active',
        actionCost: 'bonus',
        recharge: 'long',
        maxUses: rageMaxUses,
        summary: '+2 melee STR damage, half physical damage taken, and advantage on STR checks & saves. Bonus action (no heavy armor).',
    },
    {
        id: 'unarmored_defense',
        name: 'Unarmored Defense',
        className: 'barbarian',
        minLevel: 1,
        kind: 'passive',
        summary: 'While wearing no armor, AC equals 10 + DEX + CON (shields still apply).',
    },
    {
        id: 'reckless_attack',
        name: 'Reckless Attack',
        className: 'barbarian',
        minLevel: 2,
        kind: 'active',
        actionCost: 'free',
        summary: 'Gain advantage on melee STR attacks this turn, but attacks against you have advantage until your next turn.',
    },
    {
        id: 'danger_sense',
        name: 'Danger Sense',
        className: 'barbarian',
        minLevel: 2,
        kind: 'passive',
        summary: 'Advantage on Dexterity saving throws against effects you can see.',
    },

    // Fighter
    {
        id: 'second_wind',
        name: 'Second Wind',
        className: 'fighter',
        minLevel: 1,
        kind: 'active',
        actionCost: 'bonus',
        recharge: 'short',
        maxUses: () => 1,
        summary: 'Regain 1d10 + Fighter level HP as a bonus action (1/short or long rest).',
    },
    {
        id: 'action_surge',
        name: 'Action Surge',
        className: 'fighter',
        minLevel: 2,
        kind: 'active',
        actionCost: 'free',
        recharge: 'short',
        maxUses: level => (level >= 17 ? 2 : 1),
        summary: 'Take one additional action on your turn in combat (1/short or long rest).',
    },

    // Rogue
    {
        id: 'sneak_attack',
        name: 'Sneak Attack',
        className: 'rogue',
        minLevel: 1,
        kind: 'passive',
        summary: 'Once per turn, add extra d6 damage to a finesse or ranged weapon hit when you have advantage or an ally is fighting alongside you.',
    },
    {
        id: 'expertise',
        name: 'Expertise',
        className: 'rogue',
        minLevel: 1,
        kind: 'passive',
        summary: 'Double proficiency bonus on Stealth and Sleight of Hand checks.',
    },
    {
        id: 'cunning_action',
        name: 'Cunning Action',
        className: 'rogue',
        minLevel: 2,
        kind: 'active',
        actionCost: 'bonus',
        summary: 'Dash or Disengage as a bonus action in combat without spending your main action.',
    },

    // Wizard
    {
        id: 'arcane_recovery',
        name: 'Arcane Recovery',
        className: 'wizard',
        minLevel: 1,
        kind: 'active',
        actionCost: 'out_of_combat',
        recharge: 'long',
        maxUses: () => 1,
        summary: 'Out of combat, recover expended spell slots with combined levels up to half your Wizard level (rounded up), once per long rest.',
    },

    // Cleric
    {
        id: 'preserve_life',
        name: 'Channel Divinity: Preserve Life',
        className: 'cleric',
        minLevel: 2,
        kind: 'active',
        actionCost: 'action',
        recharge: 'short',
        maxUses: level => (level >= 18 ? 3 : level >= 6 ? 2 : 1),
        summary: 'Restore up to 5 × Cleric level HP to a wounded ally, up to half their max HP (1/short or long rest).',
    },
];

/** Features unlocked by a class at the given level. */
export function getClassFeatures(charClass: string | null | undefined, level: number): ClassFeatureDef[] {
    const cls = normClass(charClass);
    if (!cls) return [];
    const lvl = Math.max(1, level || 1);
    return CLASS_FEATURES.filter(f => f.className === cls && lvl >= f.minLevel);
}

/** Max uses for a feature at `level`, or null if passive/unlimited. */
export function getFeatureMaxUses(feature: ClassFeatureDef, level: number): number | null {
    return feature.maxUses ? feature.maxUses(Math.max(1, level || 1)) : null;
}

/** Look up a feature definition by id. */
export function getFeatureDef(id: FeatureId): ClassFeatureDef | undefined {
    return CLASS_FEATURES.find(f => f.id === id);
}
