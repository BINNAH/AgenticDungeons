/**
 * Conditions, spell concentration, and active spell buff/debuff rules.
 *
 * Pure state helpers wired to `srd/conditions.json`. Mutate the passed-in
 * `GameState` in place; callers persist with `db.saveGameState`.
 */
import type { CombatEventCollector } from '../events';
import { roll } from '../dice';
import { findConditionByName, getCondition } from '../srd';
import type {
    Ability, ActiveCondition, ActiveEffect, CharacterStats, ConditionName, ConcentrationState, GameState,
} from '../types';
import { abilityModifier } from './character';

export const VALID_CONDITIONS: readonly ConditionName[] = [
    'blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated',
    'invisible', 'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained',
    'stunned', 'unconscious', 'hidden', 'turned',
] as const;

const VALID_CONDITION_SET = new Set<string>(VALID_CONDITIONS);

const INCAPACITATING_CONDITIONS = new Set<ConditionName>([
    'incapacitated', 'paralyzed', 'petrified', 'stunned', 'unconscious',
]);

const AUTO_FAIL_STR_DEX_CONDITIONS = new Set<ConditionName>([
    'paralyzed', 'petrified', 'stunned', 'unconscious',
]);

const MELEE_AUTO_CRIT_CONDITIONS = new Set<ConditionName>([
    'paralyzed', 'unconscious',
]);

const EXTRA_CONDITION_DESCS: Partial<Record<ConditionName, string>> = {
    hidden: 'Unseen and unheard. Attack rolls against targets that cannot see you have advantage; attacking or casting reveals your position.',
    turned: 'Must spend its turns trying to move as far away from the cleric as possible and cannot take reactions or willingly move closer. Ends if the creature takes any damage.',
};

/** Resolve a condition name (via SRD conditions.json plus hidden/turned). */
export function normalizeConditionName(raw: string): ConditionName | null {
    const q = raw.trim().toLowerCase();
    if (!q) return null;
    if (VALID_CONDITION_SET.has(q)) return q as ConditionName;
    const srd = findConditionByName(q);
    if (srd && VALID_CONDITION_SET.has(srd.index)) return srd.index as ConditionName;
    return null;
}

/** Human-readable rules summary for a condition. */
export function getConditionDescription(cond: ConditionName): string {
    const srd = getCondition(cond);
    if (srd) return srd.desc.join(' ');
    return EXTRA_CONDITION_DESCS[cond] ?? cond;
}

// ── Condition queries & mutations ────────────────────────────────────

export function getConditions(state: GameState | null | undefined, id: string): ActiveCondition[] {
    return state?.conditions?.[id] ?? [];
}

export function hasCondition(state: GameState | null | undefined, id: string, cond: ConditionName): boolean {
    return getConditions(state, id).some(c => c.condition === cond);
}

/** True when a combatant cannot take actions or reactions due to a condition. */
export function isIncapacitated(state: GameState | null | undefined, id: string): boolean {
    return getConditions(state, id).some(c => INCAPACITATING_CONDITIONS.has(c.condition));
}

/** Apply a condition to a combatant, honoring condition immunities. */
export function addCondition(
    state: GameState,
    id: string,
    entry: ActiveCondition,
    opts?: { conditionImmunities?: string[] },
): { applied: boolean; immune?: boolean } {
    const immunities = opts?.conditionImmunities?.map(c => c.toLowerCase()) ?? [];
    if (immunities.includes(entry.condition)) {
        return { applied: false, immune: true };
    }
    if (!state.conditions) state.conditions = {};
    const list = state.conditions[id] ? [...state.conditions[id]] : [];
    const idx = list.findIndex(c => c.condition === entry.condition);
    if (idx >= 0) {
        list[idx] = { ...list[idx], ...entry };
    } else {
        list.push({ ...entry });
    }
    state.conditions[id] = list;
    return { applied: true };
}

/** Remove one condition from a combatant. Returns true if it was present. */
export function removeCondition(state: GameState, id: string, cond: ConditionName): boolean {
    const list = state.conditions?.[id];
    if (!list?.length) return false;
    const next = list.filter(c => c.condition !== cond);
    if (next.length === list.length) return false;
    if (next.length === 0) {
        delete state.conditions![id];
        if (Object.keys(state.conditions!).length === 0) delete state.conditions;
    } else {
        state.conditions![id] = next;
    }
    return true;
}

/** Clear all conditions on a combatant (e.g. on death or enemy slain). */
export function clearAllConditions(state: GameState, id: string): void {
    if (!state.conditions?.[id]) return;
    delete state.conditions[id];
    if (Object.keys(state.conditions).length === 0) delete state.conditions;
}

/** Clear conditions marked `clearOnDamage` (e.g. Sleep unconscious, Turn Undead turned). */
export function clearConditionsOnDamage(state: GameState, id: string): ConditionName[] {
    const list = state.conditions?.[id];
    if (!list?.length) return [];
    const removed: ConditionName[] = [];
    const kept: ActiveCondition[] = [];
    for (const c of list) {
        if (c.clearOnDamage) removed.push(c.condition);
        else kept.push(c);
    }
    if (removed.length === 0) return [];
    if (kept.length === 0) {
        delete state.conditions![id];
        if (Object.keys(state.conditions!).length === 0) delete state.conditions;
    } else {
        state.conditions![id] = kept;
    }
    return removed;
}

// ── Condition mechanical modifiers (5e SRD) ──────────────────────────

export interface ConditionAttackModifiers {
    advantage: boolean;
    disadvantage: boolean;
    reasons: string[];
    autoCrit: boolean;
}

/** Compute 5e SRD attack roll advantage/disadvantage and melee auto-crit from conditions. */
export function getConditionAttackModifiers(
    state: GameState | null | undefined,
    attackerId: string,
    targetId: string,
    ranged: boolean,
): ConditionAttackModifiers {
    let advantage = false;
    let disadvantage = false;
    const reasons: string[] = [];

    const attackerConds = getConditions(state, attackerId);
    for (const c of attackerConds) {
        if (c.condition === 'invisible' || c.condition === 'hidden') {
            advantage = true;
            reasons.push(c.condition);
        }
        if (
            c.condition === 'blinded'
            || c.condition === 'frightened'
            || c.condition === 'poisoned'
            || c.condition === 'prone'
            || c.condition === 'restrained'
        ) {
            disadvantage = true;
            reasons.push(`attacker ${c.condition}`);
        }
    }

    const targetConds = getConditions(state, targetId);
    let autoCrit = false;
    for (const c of targetConds) {
        if (
            c.condition === 'blinded'
            || c.condition === 'paralyzed'
            || c.condition === 'petrified'
            || c.condition === 'restrained'
            || c.condition === 'stunned'
            || c.condition === 'unconscious'
        ) {
            advantage = true;
            reasons.push(`target ${c.condition}`);
        }
        if (c.condition === 'prone') {
            if (ranged) {
                disadvantage = true;
                reasons.push('target prone (ranged)');
            } else {
                advantage = true;
                reasons.push('target prone (melee)');
            }
        }
        if (c.condition === 'invisible') {
            disadvantage = true;
            reasons.push('target invisible');
        }
        if (!ranged && MELEE_AUTO_CRIT_CONDITIONS.has(c.condition)) {
            autoCrit = true;
        }
    }

    return { advantage, disadvantage, reasons, autoCrit };
}

/** Condition effects on saving throws (auto-fail STR/DEX when paralyzed/stunned/unconscious/petrified; disadv DEX when restrained). */
export function getConditionSaveEffect(
    state: GameState | null | undefined,
    targetId: string,
    ability: Ability,
): { autoFail: boolean; autoFailReason?: ConditionName; disadvantage: boolean; disadvantageReason?: ConditionName } {
    const conds = getConditions(state, targetId);
    if (ability === 'str' || ability === 'dex') {
        const blocker = conds.find(c => AUTO_FAIL_STR_DEX_CONDITIONS.has(c.condition));
        if (blocker) return { autoFail: true, autoFailReason: blocker.condition, disadvantage: false };
    }
    if (ability === 'dex' && conds.some(c => c.condition === 'restrained')) {
        return { autoFail: false, disadvantage: true, disadvantageReason: 'restrained' };
    }
    return { autoFail: false, disadvantage: false };
}

/** Condition sources of disadvantage on ability/skill checks (poisoned, frightened). */
export function getConditionAbilityCheckDisadvantage(
    state: GameState | null | undefined,
    actorId: string,
): ConditionName[] {
    const conds = getConditions(state, actorId);
    const out: ConditionName[] = [];
    for (const c of conds) {
        if (c.condition === 'poisoned' || c.condition === 'frightened') out.push(c.condition);
    }
    return out;
}

// ── Active Spell Effects & Concentration ─────────────────────────────

export function getActiveEffects(state: GameState | null | undefined, id: string): ActiveEffect[] {
    return state?.activeEffects?.[id] ?? [];
}

export function addActiveEffect(state: GameState, id: string, effect: ActiveEffect): void {
    if (!state.activeEffects) state.activeEffects = {};
    const list = state.activeEffects[id] ? [...state.activeEffects[id]] : [];
    const idx = list.findIndex(e => e.id === effect.id);
    if (idx >= 0) list[idx] = { ...effect };
    else list.push({ ...effect });
    state.activeEffects[id] = list;
}

export function removeActiveEffect(state: GameState, id: string, effectId: string): ActiveEffect | undefined {
    const list = state.activeEffects?.[id];
    if (!list?.length) return undefined;
    const found = list.find(e => e.id === effectId);
    if (!found) return undefined;
    const next = list.filter(e => e.id !== effectId);
    if (next.length === 0) {
        delete state.activeEffects![id];
        if (Object.keys(state.activeEffects!).length === 0) delete state.activeEffects;
    } else {
        state.activeEffects![id] = next;
    }
    return found;
}

export function clearAllEffectsForTarget(state: GameState, id: string): void {
    if (!state.activeEffects?.[id]) return;
    delete state.activeEffects[id];
    if (Object.keys(state.activeEffects).length === 0) delete state.activeEffects;
}

export function getConcentration(state: GameState | null | undefined, casterId: string): ConcentrationState | undefined {
    return state?.concentration?.[casterId];
}

/** Drop a caster's concentration and remove every effect/condition tied to it. */
export function dropConcentration(
    state: GameState,
    casterId: string,
    collector?: CombatEventCollector,
    casterName?: string,
): ConcentrationState | undefined {
    const prev = state.concentration?.[casterId];
    if (!prev) return undefined;
    delete state.concentration![casterId];
    if (Object.keys(state.concentration!).length === 0) delete state.concentration;

    // Clear concentration-linked active effects
    if (state.activeEffects) {
        for (const [tid, list] of Object.entries(state.activeEffects)) {
            const kept = list.filter(e => !(e.casterId === casterId && e.concentration && e.spell === prev.spell));
            if (kept.length === 0) delete state.activeEffects[tid];
            else state.activeEffects[tid] = kept;
        }
        if (Object.keys(state.activeEffects).length === 0) delete state.activeEffects;
    }

    // Clear concentration-linked conditions
    if (state.conditions) {
        for (const [tid, list] of Object.entries(state.conditions)) {
            const kept = list.filter(c => !(c.sourceId === casterId && c.spell === prev.spell));
            if (kept.length === 0) delete state.conditions[tid];
            else state.conditions[tid] = kept;
        }
        if (Object.keys(state.conditions).length === 0) delete state.conditions;
    }

    if (collector && casterName) {
        collector.text(`${casterName} loses concentration on ${prev.spellName}.`);
    }
    return prev;
}

/** Start concentrating on a new spell, automatically dropping any prior concentration. */
export function startConcentration(
    state: GameState,
    casterId: string,
    conc: ConcentrationState,
    collector?: CombatEventCollector,
    casterName?: string,
): ConcentrationState | undefined {
    const prev = dropConcentration(state, casterId);
    if (prev && collector && casterName) {
        collector.text(`${casterName} drops concentration on ${prev.spellName} to concentrate on ${conc.spellName}.`);
    }
    if (!state.concentration) state.concentration = {};
    state.concentration[casterId] = { ...conc };
    return prev;
}

/** Compute effective AC with Mage Armor, Shield, Shield of Faith, Haste, Warding Bond. */
export function computeEffectiveAc(
    baseAc: number,
    charId: string,
    stats: CharacterStats | null | undefined,
    hasArmor: boolean,
    hasShield: boolean,
    state: GameState | null | undefined,
): number {
    const effects = getActiveEffects(state, charId);
    if (effects.length === 0) return baseAc;
    let ac = baseAc;
    if (!hasArmor) {
        const dexMod = stats ? abilityModifier(stats.dex) : 0;
        for (const e of effects) {
            if (e.acBase != null) {
                const candidate = e.acBase + dexMod + (hasShield ? 2 : 0);
                if (candidate > ac) ac = candidate;
            }
        }
    }
    for (const e of effects) {
        if (e.acBonus) ac += e.acBonus;
    }
    return ac;
}

/** Return the active Bless/attack-save bonus dice (e.g. "1d4") if present on `id`. */
export function getAttackSaveBonusDice(state: GameState | null | undefined, id: string): string | null {
    const eff = getActiveEffects(state, id).find(e => !!e.attackSaveBonusDice);
    return eff?.attackSaveBonusDice ?? null;
}

/** Consume a one-shot Guidance (+1d4) effect on `id` if active. */
export function consumeGuidanceBonus(state: GameState, id: string): string | null {
    const eff = getActiveEffects(state, id).find(e => !!e.skillCheckBonusDice);
    if (!eff) return null;
    const dice = eff.skillCheckBonusDice!;
    removeActiveEffect(state, id, eff.id);
    if (eff.concentration && state.concentration?.[eff.casterId]?.spell === eff.spell) {
        dropConcentration(state, eff.casterId);
    }
    return dice;
}

/** Check and consume Guiding Bolt's next-attack advantage against `targetId`. */
export function consumeGuidingBoltAdvantage(state: GameState, targetId: string): boolean {
    const eff = getActiveEffects(state, targetId).find(e => e.grantNextAttackAdvantage);
    if (!eff) return false;
    removeActiveEffect(state, targetId, eff.id);
    return true;
}

/** Check if target is protected by Shield against Magic Missile. */
export function hasShieldSpellActive(state: GameState | null | undefined, targetId: string): boolean {
    return getActiveEffects(state, targetId).some(e => e.spell === 'shield');
}

/** Check if target has Haste active (advantage on DEX saves, +2 AC). */
export function hasHasteActive(state: GameState | null | undefined, targetId: string): boolean {
    return getActiveEffects(state, targetId).some(e => e.spell === 'haste');
}

/** Check if caster has an active Spiritual Weapon. */
export function getSpiritualWeaponEffect(state: GameState | null | undefined, casterId: string): ActiveEffect | undefined {
    return getActiveEffects(state, casterId).find(e => e.spell === 'spiritual-weapon');
}

/** Expire turn-timed effects owned by `casterId` at the start or end of their turn. */
export function expireEffectsOnCasterTurn(state: GameState, casterId: string, timing: 'start' | 'end'): string[] {
    if (!state.activeEffects) return [];
    const expired: string[] = [];
    for (const [tid, list] of Object.entries(state.activeEffects)) {
        const kept: ActiveEffect[] = [];
        for (const e of list) {
            if (e.casterId === casterId && e.expiresOnCasterTurn === timing) {
                expired.push(e.spellName);
            } else {
                kept.push(e);
            }
        }
        if (kept.length === 0) delete state.activeEffects[tid];
        else state.activeEffects[tid] = kept;
    }
    if (Object.keys(state.activeEffects).length === 0) delete state.activeEffects;
    return expired;
}

/** Expire target-turn-timed effects (e.g. Command) at the end of `targetId`'s turn. */
export function expireEffectsOnTargetTurn(state: GameState, targetId: string, timing: 'end'): string[] {
    const list = state.activeEffects?.[targetId];
    if (!list?.length) return [];
    const expired: string[] = [];
    const kept: ActiveEffect[] = [];
    for (const e of list) {
        if (e.expiresOnTargetTurn === timing) expired.push(e.spellName);
        else kept.push(e);
    }
    if (kept.length === 0) {
        delete state.activeEffects![targetId];
        if (Object.keys(state.activeEffects!).length === 0) delete state.activeEffects;
    } else {
        state.activeEffects![targetId] = kept;
    }
    return expired;
}

/** Resolve Dispel Magic against all magical effects and spell-caused conditions on `targetId`. */
export function dispelMagicOnTarget(
    state: GameState,
    targetId: string,
    slotLevel: number,
    spellMod: number,
): { dispelled: string[]; resisted: string[]; hpMaxReduction: number } {
    const dispelled: string[] = [];
    const resisted: string[] = [];
    let hpMaxReduction = 0;

    // Group by spell so a single check resolves both effect & condition from the same spell
    const effects = [...getActiveEffects(state, targetId)];
    const checkedSpells = new Map<string, boolean>();

    const checkDispel = (spell: string, spellName: string, effLevel: number): boolean => {
        if (checkedSpells.has(spell)) return checkedSpells.get(spell)!;
        if (effLevel <= slotLevel) {
            checkedSpells.set(spell, true);
            dispelled.push(spellName);
            return true;
        }
        const dc = 10 + effLevel;
        const r = roll('1d20');
        const ok = r.total + spellMod >= dc;
        checkedSpells.set(spell, ok);
        if (ok) dispelled.push(`${spellName} (check ${r.total}+${spellMod} vs DC ${dc})`);
        else resisted.push(`${spellName} (check ${r.total}+${spellMod} vs DC ${dc})`);
        return ok;
    };

    for (const eff of effects) {
        if (checkDispel(eff.spell, eff.spellName, eff.slotLevel)) {
            removeActiveEffect(state, targetId, eff.id);
            if (eff.hpMaxBonus) hpMaxReduction += eff.hpMaxBonus;
        }
    }

    const conds = [...getConditions(state, targetId)];
    for (const cond of conds) {
        if (!cond.spell) continue;
        // Infer level from caster's concentration if available, otherwise assume <= slotLevel (3rd or lower)
        const concLevel = cond.sourceId && state.concentration?.[cond.sourceId]?.spell === cond.spell
            ? state.concentration[cond.sourceId].slotLevel
            : 2;
        if (checkDispel(cond.spell, cond.condition, concLevel)) {
            removeCondition(state, targetId, cond.condition);
        }
    }

    // If target itself was concentrating on a self-targeted spell that got dispelled, drop concentration
    const targetConc = state.concentration?.[targetId];
    if (targetConc && checkedSpells.get(targetConc.spell)) {
        dropConcentration(state, targetId);
    }

    return { dispelled, resisted, hpMaxReduction };
}

const COMBAT_ONLY_SPELLS = new Set([
    'shield', 'guiding-bolt', 'ray-of-frost', 'spiritual-weapon', 'command',
    'spirit-guardians', 'bless', 'hold-person', 'web', 'haste', 'bestow-curse', 'sanctuary',
]);

const COMBAT_ONLY_CONDITIONS = new Set<ConditionName>([
    'hidden', 'turned', 'prone', 'restrained', 'frightened', 'grappled', 'stunned',
]);

/** Clean up combat-scoped conditions, concentration, and short buffs when a fight ends. */
export function cleanupCombatTransientState(state: GameState, partyIds: Set<string>): void {
    if (state.conditions) {
        for (const [id, list] of Object.entries(state.conditions)) {
            if (!partyIds.has(id)) {
                delete state.conditions[id];
                continue;
            }
            const kept = list.filter(c => !COMBAT_ONLY_CONDITIONS.has(c.condition) && (!c.spell || !COMBAT_ONLY_SPELLS.has(c.spell)));
            if (kept.length === 0) delete state.conditions[id];
            else state.conditions[id] = kept;
        }
        if (Object.keys(state.conditions).length === 0) delete state.conditions;
    }

    if (state.activeEffects) {
        for (const [id, list] of Object.entries(state.activeEffects)) {
            if (!partyIds.has(id)) {
                delete state.activeEffects[id];
                continue;
            }
            const kept = list.filter(e => !COMBAT_ONLY_SPELLS.has(e.spell));
            if (kept.length === 0) delete state.activeEffects[id];
            else state.activeEffects[id] = kept;
        }
        if (Object.keys(state.activeEffects).length === 0) delete state.activeEffects;
    }

    if (state.concentration) {
        for (const [cid, conc] of Object.entries(state.concentration)) {
            if (!partyIds.has(cid) || COMBAT_ONLY_SPELLS.has(conc.spell)) {
                delete state.concentration[cid];
            }
        }
        if (Object.keys(state.concentration).length === 0) delete state.concentration;
    }
}

/** Clear all temporary buffs/effects on a long rest (returning any Aid max HP reductions per PC). */
export function clearEffectsOnLongRest(state: GameState, partyIds: Set<string>): Record<string, number> {
    const aidReductions: Record<string, number> = {};
    if (state.activeEffects) {
        for (const [id, list] of Object.entries(state.activeEffects)) {
            if (!partyIds.has(id)) continue;
            for (const eff of list) {
                if (eff.hpMaxBonus) aidReductions[id] = (aidReductions[id] ?? 0) + eff.hpMaxBonus;
            }
            delete state.activeEffects[id];
        }
        if (Object.keys(state.activeEffects).length === 0) delete state.activeEffects;
    }
    if (state.concentration) {
        for (const cid of Object.keys(state.concentration)) {
            if (partyIds.has(cid)) delete state.concentration[cid];
        }
        if (Object.keys(state.concentration).length === 0) delete state.concentration;
    }
    if (state.conditions) {
        for (const id of Object.keys(state.conditions)) {
            if (partyIds.has(id)) delete state.conditions[id];
        }
        if (Object.keys(state.conditions).length === 0) delete state.conditions;
    }
    return aidReductions;
}
