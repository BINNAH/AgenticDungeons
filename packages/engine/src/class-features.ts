/**
 * Browser-safe 5e SRD class data: skills, saving throw proficiencies,
 * expertise, unarmored defense, and class features.
 *
 * Shared by the engine and the web UI (via `@agentic-dungeons/engine/class-features`)
 * with zero Node/SQLite dependencies so both sides stay in sync.
 */
import type { Ability, CharacterStats, FightingStyle } from './types';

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

/** Passive Perception: 10 + Perception skill modifier (includes proficiency/expertise). */
export function passivePerception(
    charClass: string | null | undefined,
    level: number,
    stats: CharacterStats | null | undefined,
): number {
    if (!stats) return 10;
    const perc = SKILLS.find(s => s.key === 'perception')!;
    return 10 + skillModifier(charClass, level, stats, perc).total;
}

// ── Fighting Styles ──────────────────────────────────────────────────

export interface FightingStyleDef {
    id: FightingStyle;
    name: string;
    summary: string;
}

export const FIGHTING_STYLES: readonly FightingStyleDef[] = [
    { id: 'dueling', name: 'Dueling', summary: '+2 bonus to damage rolls with a melee weapon wielded in one hand (shields allowed).' },
    { id: 'defense', name: 'Defense', summary: '+1 bonus to AC while wearing armor.' },
    { id: 'archery', name: 'Archery', summary: '+2 bonus to attack rolls with ranged weapons.' },
    { id: 'great_weapon_fighting', name: 'Great Weapon Fighting', summary: 'Reroll 1s and 2s on damage dice with two-handed or versatile two-handed melee weapons.' },
] as const;

export function getFightingStyleDef(style: FightingStyle | null | undefined): FightingStyleDef | undefined {
    if (!style) return undefined;
    return FIGHTING_STYLES.find(s => s.id === style);
}

/** Default Fighting Style for Fighters if none was explicitly chosen. */
export function effectiveFightingStyle(
    charClass: string | null | undefined,
    chosen?: FightingStyle | null,
): FightingStyle | null {
    if (chosen) return chosen;
    return normClass(charClass) === 'fighter' ? 'dueling' : null;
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
    | 'fighting_style'
    | 'second_wind'
    | 'action_surge'
    | 'improved_critical'
    | 'extra_attack'
    | 'sneak_attack'
    | 'expertise'
    | 'cunning_action'
    | 'fast_hands'
    | 'uncanny_dodge'
    | 'arcane_recovery'
    | 'sculpt_spells'
    | 'disciple_of_life'
    | 'channel_divinity'
    | 'preserve_life'
    | 'turn_undead'
    | 'destroy_undead';

export type FeatureActionCost = 'action' | 'bonus' | 'reaction' | 'free' | 'out_of_combat';

export interface ClassFeatureDef {
    id: FeatureId;
    name: string;
    className: string;
    minLevel: number;
    kind: 'active' | 'passive';
    actionCost?: FeatureActionCost;
    recharge?: 'short' | 'long';
    /** Shared resource pool key when multiple features spend from the same pool (e.g. Channel Divinity). */
    poolId?: FeatureId;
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

/** 5e SRD Champion Fighter Improved Critical threshold (19 at L3+, else 20). */
export function critThreshold(charClass: string | null | undefined, level: number): number {
    if (normClass(charClass) === 'fighter' && level >= 3) return 19;
    return 20;
}

/** 5e SRD Extra Attack weapon attacks per Attack action. */
export function extraAttacksCount(charClass: string | null | undefined, level: number): number {
    const cls = normClass(charClass);
    if (cls === 'fighter') {
        if (level >= 20) return 4;
        if (level >= 11) return 3;
        if (level >= 5) return 2;
    }
    if ((cls === 'barbarian' || cls === 'paladin' || cls === 'ranger' || cls === 'monk') && level >= 5) {
        return 2;
    }
    return 1;
}

/** 5e SRD damage cantrip die multiplier by character level (1 at L1–4, 2 at L5–10, 3 at L11–16, 4 at L17+). */
export function cantripDiceCount(level: number): number {
    if (level >= 17) return 4;
    if (level >= 11) return 3;
    if (level >= 5) return 2;
    return 1;
}

/** 5e SRD Life Domain Cleric Disciple of Life bonus healing (+2 + spell slot level on leveled healing spells). */
export function discipleOfLifeBonus(charClass: string | null | undefined, slotLevel: number): number {
    if (normClass(charClass) !== 'cleric' || slotLevel < 1) return 0;
    return 2 + slotLevel;
}

/** 5e SRD Cleric Channel Divinity uses per short or long rest. */
export function channelDivinityMaxUses(level: number): number {
    if (level >= 18) return 3;
    if (level >= 6) return 2;
    return 1;
}

/** 5e SRD Cleric Destroy Undead CR threshold (0 below L5, 1/2 at L5). */
export function destroyUndeadMaxCr(level: number): number {
    if (level >= 17) return 4;
    if (level >= 14) return 3;
    if (level >= 11) return 2;
    if (level >= 8) return 1;
    if (level >= 5) return 0.5;
    return 0;
}

/** True for classes that prepare a daily list of spells (Wizard, Cleric, Druid, Paladin). */
export function isPreparedCaster(charClass: string | null | undefined): boolean {
    const cls = normClass(charClass);
    return cls === 'wizard' || cls === 'cleric' || cls === 'druid' || cls === 'paladin';
}

/** Life Domain Cleric always-prepared domain spells unlocked by character level. */
export function lifeDomainAlwaysPrepared(charClass: string | null | undefined, level: number): string[] {
    if (normClass(charClass) !== 'cleric') return [];
    const spells = ['bless', 'cure-wounds'];
    if (level >= 3) spells.push('lesser-restoration', 'spiritual-weapon');
    if (level >= 5) spells.push('beacon-of-hope', 'revivify');
    return spells;
}

/** Max number of prepared spells (not counting always-prepared domain spells) for prepared casters. */
export function maxPreparedSpells(
    charClass: string | null | undefined,
    level: number,
    stats: CharacterStats | null | undefined,
): number | null {
    const cls = normClass(charClass);
    const lvl = Math.max(1, level || 1);
    const mod = (ab: Ability) => (stats ? Math.floor((stats[ab] - 10) / 2) : 2);
    if (cls === 'wizard') return Math.max(1, lvl + mod('int'));
    if (cls === 'cleric' || cls === 'druid') return Math.max(1, lvl + mod('wis'));
    if (cls === 'paladin') return lvl >= 2 ? Math.max(1, Math.floor(lvl / 2) + mod('cha')) : null;
    return null;
}

/** Canonical storage key for a feature's rest-tracked use counter. */
export function featurePoolId(id: FeatureId): FeatureId {
    return getFeatureDef(id)?.poolId ?? id;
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
    {
        id: 'extra_attack',
        name: 'Extra Attack',
        className: 'barbarian',
        minLevel: 5,
        kind: 'passive',
        summary: 'Attack twice, instead of once, whenever you take the Attack action on your turn.',
    },

    // Fighter (Champion)
    {
        id: 'fighting_style',
        name: 'Fighting Style',
        className: 'fighter',
        minLevel: 1,
        kind: 'passive',
        summary: 'Specialized martial training: Dueling (+2 one-handed melee damage), Defense (+1 AC in armor), Archery (+2 ranged attacks), or Great Weapon Fighting (reroll 1–2 on two-handed damage).',
    },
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
    {
        id: 'improved_critical',
        name: 'Improved Critical',
        className: 'fighter',
        minLevel: 3,
        kind: 'passive',
        summary: 'Champion: weapon attacks score a critical hit on a natural roll of 19 or 20.',
    },
    {
        id: 'extra_attack',
        name: 'Extra Attack',
        className: 'fighter',
        minLevel: 5,
        kind: 'passive',
        summary: 'Attack twice, instead of once, whenever you take the Attack action on your turn.',
    },

    // Rogue (Thief)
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
        summary: 'Dash, Disengage, or Hide as a bonus action in combat without spending your main action.',
    },
    {
        id: 'fast_hands',
        name: 'Fast Hands',
        className: 'rogue',
        minLevel: 3,
        kind: 'passive',
        summary: 'Thief: use a potion or consumable as a bonus action in combat instead of spending your Action.',
    },
    {
        id: 'uncanny_dodge',
        name: 'Uncanny Dodge',
        className: 'rogue',
        minLevel: 5,
        kind: 'active',
        actionCost: 'reaction',
        summary: 'Use your reaction once per round to halve the damage of an attack that hits you from an attacker you can see.',
    },

    // Wizard (School of Evocation)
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
    {
        id: 'sculpt_spells',
        name: 'Sculpt Spells',
        className: 'wizard',
        minLevel: 2,
        kind: 'passive',
        summary: 'Evocation: allies caught in your Evocation area spells automatically succeed on their saving throw and take no damage.',
    },

    // Cleric (Life Domain)
    {
        id: 'disciple_of_life',
        name: 'Disciple of Life',
        className: 'cleric',
        minLevel: 1,
        kind: 'passive',
        summary: 'Life Domain: leveled healing spells restore an extra 2 + spell slot level HP to each target.',
    },
    {
        id: 'preserve_life',
        name: 'Channel Divinity: Preserve Life',
        className: 'cleric',
        minLevel: 2,
        kind: 'active',
        actionCost: 'action',
        recharge: 'short',
        poolId: 'channel_divinity',
        maxUses: channelDivinityMaxUses,
        summary: 'Restore up to 5 × Cleric level HP to a wounded ally, up to half their max HP (shares Channel Divinity pool).',
    },
    {
        id: 'turn_undead',
        name: 'Channel Divinity: Turn Undead',
        className: 'cleric',
        minLevel: 2,
        kind: 'active',
        actionCost: 'action',
        recharge: 'short',
        poolId: 'channel_divinity',
        maxUses: channelDivinityMaxUses,
        summary: 'Each undead within 30 ft must pass a WIS save or be turned (flees, cannot attack; destroyed if CR ≤ 1/2 at Lv 5+). Shares Channel Divinity pool.',
    },
    {
        id: 'destroy_undead',
        name: 'Destroy Undead',
        className: 'cleric',
        minLevel: 5,
        kind: 'passive',
        summary: 'Undead of CR 1/2 or lower that fail their save against Turn Undead are instantly destroyed.',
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
