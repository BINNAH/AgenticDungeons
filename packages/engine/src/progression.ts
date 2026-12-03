/**
 * Browser-safe 5e SRD character progression rules: XP thresholds, level-up
 * previews, ASI levels, hit dice, and spell slot tables (levels 1–20).
 *
 * Shared by the engine and the web UI (via `@agentic-dungeons/engine/progression`)
 * with zero Node/SQLite dependencies so both sides stay in sync.
 */
import {
    arcaneRecoveryBudget, cantripDiceCount, channelDivinityMaxUses, destroyUndeadMaxCr,
    getClassFeatures, getFeatureDef, getFeatureMaxUses,
    proficiencyBonus, rageDamageBonus, rageMaxUses, sneakAttackDice,
    type ClassFeatureDef,
} from './class-features';

export const MAX_LEVEL = 20;

/** 5e SRD cumulative XP required for levels 1–20 (index = level - 1). */
export const LEVEL_XP_THRESHOLDS = [
    0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000,
    85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000,
] as const;

/** Cumulative XP threshold for `level` (clamped to 1–20). */
export function xpForLevel(level: number): number {
    const clamped = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level || 1)));
    return LEVEL_XP_THRESHOLDS[clamped - 1];
}

/** Cumulative XP required to reach `level + 1`, or null at max level (20). */
export function xpForNextLevel(level: number): number | null {
    const idx = Math.max(1, Math.floor(level || 1));
    return idx < LEVEL_XP_THRESHOLDS.length ? LEVEL_XP_THRESHOLDS[idx] : null;
}

/** Highest level (1–20) whose XP threshold is <= `xp`. */
export function levelForXp(xp: number): number {
    const safe = Math.max(0, Math.floor(xp || 0));
    let lvl = 1;
    for (let i = 1; i < LEVEL_XP_THRESHOLDS.length; i++) {
        if (safe >= LEVEL_XP_THRESHOLDS[i]) lvl = i + 1;
        else break;
    }
    return lvl;
}

/** True when a character has accumulated enough XP to gain at least one level. */
export function canLevelUp(level: number, xp: number): boolean {
    const next = xpForNextLevel(level);
    return next !== null && (xp || 0) >= next;
}

export interface XpProgress {
    level: number;
    current: number;
    levelFloor: number;
    nextThreshold: number | null;
    /** XP still needed to reach the next level (0 when ready or at max level). */
    needed: number;
    /** Percentage through the current level band (0–100). */
    pct: number;
    canLevelUp: boolean;
}

/** Compute XP bar progress for a character at `level` with cumulative `xp`. */
export function xpProgress(level: number, xp: number): XpProgress {
    const lvl = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level || 1)));
    const current = Math.max(0, Math.floor(xp || 0));
    const levelFloor = xpForLevel(lvl);
    const nextThreshold = xpForNextLevel(lvl);
    if (nextThreshold === null) {
        return { level: lvl, current, levelFloor, nextThreshold: null, needed: 0, pct: 100, canLevelUp: false };
    }
    const span = Math.max(1, nextThreshold - levelFloor);
    const earnedInBand = Math.max(0, current - levelFloor);
    const pct = Math.min(100, Math.round((earnedInBand / span) * 100));
    const needed = Math.max(0, nextThreshold - current);
    return {
        level: lvl,
        current,
        levelFloor,
        nextThreshold,
        needed,
        pct,
        canLevelUp: current >= nextThreshold,
    };
}

// ── Hit Dice & HP per level ──────────────────────────────────────────

/** Hit die size by class (d-N). Falls back to d8. */
export function hitDieSize(charClass: string | null | undefined): number {
    switch ((charClass || '').trim().toLowerCase()) {
        case 'barbarian': return 12;
        case 'fighter': case 'paladin': case 'ranger': return 10;
        case 'wizard': case 'sorcerer': return 6;
        default: return 8;
    }
}

/** Fixed (average) hit die value per 5e SRD: floor(die / 2) + 1. */
export function fixedHitDieValue(charClass: string | null | undefined): number {
    return Math.floor(hitDieSize(charClass) / 2) + 1;
}

/** Fixed HP gain for gaining a level past level 1 (minimum 1 per 5e errata). */
export function averageHpGainPerLevel(charClass: string | null | undefined, conMod: number): number {
    return Math.max(1, fixedHitDieValue(charClass) + conMod);
}

// ── Ability Score Improvements (ASI) ─────────────────────────────────

const STANDARD_ASI_LEVELS = new Set([4, 8, 12, 16, 19]);
const FIGHTER_ASI_LEVELS = new Set([4, 6, 8, 12, 14, 16, 19]);
const ROGUE_ASI_LEVELS = new Set([4, 8, 10, 12, 16, 19]);

/** True if reaching `level` grants an Ability Score Improvement (+2 points, cap 20). */
export function isAsiLevel(charClass: string | null | undefined, level: number): boolean {
    const cls = (charClass || '').trim().toLowerCase();
    if (cls === 'fighter') return FIGHTER_ASI_LEVELS.has(level);
    if (cls === 'rogue') return ROGUE_ASI_LEVELS.has(level);
    return STANDARD_ASI_LEVELS.has(level);
}

// ── Spell Slot Tables (Levels 1–20) ──────────────────────────────────

/** 5e SRD full-caster spell slot progression (Bard, Cleric, Druid, Sorcerer, Wizard). */
export const FULL_CASTER_SLOTS: Record<number, Record<number, number>> = {
    1: { 1: 2 },
    2: { 1: 3 },
    3: { 1: 4, 2: 2 },
    4: { 1: 4, 2: 3 },
    5: { 1: 4, 2: 3, 3: 2 },
    6: { 1: 4, 2: 3, 3: 3 },
    7: { 1: 4, 2: 3, 3: 3, 4: 1 },
    8: { 1: 4, 2: 3, 3: 3, 4: 2 },
    9: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 1 },
    10: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2 },
    11: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1 },
    12: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1 },
    13: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1, 7: 1 },
    14: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1, 7: 1 },
    15: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1, 7: 1, 8: 1 },
    16: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1, 7: 1, 8: 1 },
    17: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2, 6: 1, 7: 1, 8: 1, 9: 1 },
    18: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 3, 6: 1, 7: 1, 8: 1, 9: 1 },
    19: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 3, 6: 2, 7: 1, 8: 1, 9: 1 },
    20: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 3, 6: 2, 7: 2, 8: 1, 9: 1 },
};

/** 5e SRD half-caster spell slot progression (Paladin, Ranger — starts at level 2). */
export const HALF_CASTER_SLOTS: Record<number, Record<number, number>> = {
    2: { 1: 2 },
    3: { 1: 3 },
    4: { 1: 3 },
    5: { 1: 4, 2: 2 },
    6: { 1: 4, 2: 2 },
    7: { 1: 4, 2: 3 },
    8: { 1: 4, 2: 3 },
    9: { 1: 4, 2: 3, 3: 2 },
    10: { 1: 4, 2: 3, 3: 2 },
    11: { 1: 4, 2: 3, 3: 3 },
    12: { 1: 4, 2: 3, 3: 3 },
    13: { 1: 4, 2: 3, 3: 3, 4: 1 },
    14: { 1: 4, 2: 3, 3: 3, 4: 1 },
    15: { 1: 4, 2: 3, 3: 3, 4: 2 },
    16: { 1: 4, 2: 3, 3: 3, 4: 2 },
    17: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 1 },
    18: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 1 },
    19: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2 },
    20: { 1: 4, 2: 3, 3: 3, 4: 3, 5: 2 },
};

/** 5e SRD Warlock Pact Magic slots (slot level → count). */
export const WARLOCK_PACT_SLOTS: Record<number, Record<number, number>> = {
    1: { 1: 1 },
    2: { 1: 2 },
    3: { 2: 2 },
    4: { 2: 2 },
    5: { 3: 2 },
    6: { 3: 2 },
    7: { 4: 2 },
    8: { 4: 2 },
    9: { 5: 2 },
    10: { 5: 2 },
    11: { 5: 3 },
    12: { 5: 3 },
    13: { 5: 3 },
    14: { 5: 3 },
    15: { 5: 3 },
    16: { 5: 3 },
    17: { 5: 4 },
    18: { 5: 4 },
    19: { 5: 4 },
    20: { 5: 4 },
};

const FULL_CASTERS = new Set(['wizard', 'sorcerer', 'bard', 'cleric', 'druid']);
const HALF_CASTERS = new Set(['paladin', 'ranger']);

/** Spell slot maxes by spell level for `charClass` at `level`, or null if the character has no slots yet. */
export function spellSlotsForLevel(charClass: string | null | undefined, level: number): Record<number, number> | null {
    const cls = (charClass || '').trim().toLowerCase();
    const lvl = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level || 1)));
    if (FULL_CASTERS.has(cls)) return { ...FULL_CASTER_SLOTS[lvl] };
    if (HALF_CASTERS.has(cls)) return lvl >= 2 ? { ...HALF_CASTER_SLOTS[lvl] } : null;
    if (cls === 'warlock') return { ...WARLOCK_PACT_SLOTS[lvl] };
    return null;
}

/** Highest spell level a class has slots for at `level`, or 0 if not a caster at this level. */
export function maxSpellLevelForClass(charClass: string | null | undefined, level: number): number {
    const slots = spellSlotsForLevel(charClass, level);
    if (!slots) return 0;
    const levels = Object.keys(slots).map(Number);
    return levels.length ? Math.max(...levels) : 0;
}

// ── Level-Up Gain Preview ────────────────────────────────────────────

export interface SlotChange {
    spellLevel: number;
    from: number;
    to: number;
}

export interface LevelGainPreview {
    fromLevel: number;
    toLevel: number;
    proficiencyChange: { from: number; to: number } | null;
    isAsi: boolean;
    newFeatures: ClassFeatureDef[];
    scalingNotes: string[];
    slotChanges: SlotChange[];
}

/** Describe everything mechanically gained when advancing from `fromLevel` to `toLevel`. */
export function describeLevelGains(
    charClass: string | null | undefined,
    fromLevel: number,
    toLevel: number,
): LevelGainPreview {
    const cls = (charClass || '').trim().toLowerCase();
    const oldProf = proficiencyBonus(fromLevel);
    const newProf = proficiencyBonus(toLevel);
    const proficiencyChange = newProf > oldProf ? { from: oldProf, to: newProf } : null;
    const isAsi = isAsiLevel(cls, toLevel);

    const oldFeatureIds = new Set(getClassFeatures(cls, fromLevel).map(f => f.id));
    const newFeatures = getClassFeatures(cls, toLevel).filter(f => !oldFeatureIds.has(f.id));

    const scalingNotes: string[] = [];
    if (cls === 'rogue') {
        const oldDice = sneakAttackDice(fromLevel);
        const newDice = sneakAttackDice(toLevel);
        if (newDice > oldDice) scalingNotes.push(`Sneak Attack: ${oldDice}d6 → ${newDice}d6`);
    }
    if (cls === 'barbarian') {
        const oldUses = rageMaxUses(fromLevel);
        const newUses = rageMaxUses(toLevel);
        if (oldUses !== newUses) {
            scalingNotes.push(`Rage uses: ${oldUses ?? 'unlimited'} → ${newUses ?? 'unlimited'} per long rest`);
        }
        const oldDmg = rageDamageBonus(fromLevel);
        const newDmg = rageDamageBonus(toLevel);
        if (newDmg > oldDmg) scalingNotes.push(`Rage melee damage: +${oldDmg} → +${newDmg}`);
    }
    if (cls === 'fighter') {
        scalingNotes.push(`Second Wind: 1d10+${fromLevel} → 1d10+${toLevel}`);
        const surge = getFeatureDef('action_surge');
        if (surge && fromLevel >= surge.minLevel) {
            const oldUses = getFeatureMaxUses(surge, fromLevel);
            const newUses = getFeatureMaxUses(surge, toLevel);
            if (oldUses != null && newUses != null && newUses > oldUses) {
                scalingNotes.push(`Action Surge: ${oldUses} → ${newUses} uses per short rest`);
            }
        }
    }
    if (cls === 'wizard') {
        const oldBudget = arcaneRecoveryBudget(fromLevel);
        const newBudget = arcaneRecoveryBudget(toLevel);
        if (newBudget > oldBudget) {
            scalingNotes.push(`Arcane Recovery: up to ${oldBudget} → ${newBudget} slot levels`);
        }
    }
    if (cls === 'cleric' && fromLevel >= 2) {
        scalingNotes.push(`Preserve Life pool: ${5 * fromLevel} → ${5 * toLevel} HP`);
        const oldUses = channelDivinityMaxUses(fromLevel);
        const newUses = channelDivinityMaxUses(toLevel);
        if (newUses > oldUses) {
            scalingNotes.push(`Channel Divinity: ${oldUses} → ${newUses} uses per short rest`);
        }
        const oldDestroy = destroyUndeadMaxCr(fromLevel);
        const newDestroy = destroyUndeadMaxCr(toLevel);
        if (newDestroy > oldDestroy && oldDestroy > 0) {
            scalingNotes.push(`Destroy Undead: CR ≤ ${oldDestroy} → CR ≤ ${newDestroy}`);
        }
    }
    if (FULL_CASTERS.has(cls) || cls === 'warlock') {
        const oldCantrip = cantripDiceCount(fromLevel);
        const newCantrip = cantripDiceCount(toLevel);
        if (newCantrip > oldCantrip) {
            scalingNotes.push(`Damage cantrips: ${oldCantrip} → ${newCantrip} dice`);
        }
    }

    const oldSlots = spellSlotsForLevel(cls, fromLevel) ?? {};
    const newSlots = spellSlotsForLevel(cls, toLevel) ?? {};
    const allSlotLevels = Array.from(new Set([...Object.keys(oldSlots), ...Object.keys(newSlots)].map(Number))).sort((a, b) => a - b);
    const slotChanges: SlotChange[] = [];
    for (const sl of allSlotLevels) {
        const from = oldSlots[sl] ?? 0;
        const to = newSlots[sl] ?? 0;
        if (from !== to) slotChanges.push({ spellLevel: sl, from, to });
    }

    return {
        fromLevel,
        toLevel,
        proficiencyChange,
        isAsi,
        newFeatures,
        scalingNotes,
        slotChanges,
    };
}
