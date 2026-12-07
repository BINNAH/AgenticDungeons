/**
 * Combat rules: initiative, attacks, spells, damage, healing, death saves,
 * and NPC turn resolution. Used by the combat actions and by any action that
 * consumes a combat turn (potions, stabilizing).
 *
 * These functions mutate the passed-in GameState and characters. Callers are
 * responsible for saving the state afterwards. Death also saves immediately
 * when a campaign is supplied, atomically moving possessions onto the scene.
 */
import { deriveAc, type GameDB } from '../db';
import { getCampaignTemplate } from '../campaigns';
import type {
    Ability, BattleGridTemplate, CampaignCharacter, CharacterInventory, CharacterStats, CombatState, CombatantEntry, Enemy, GameState, GridCoord, DyingState,
} from '../types';
import { roll, randomFloat, type RollResult } from '../dice';
import { requestPlayerRoll, type PlayerRollHost, type PlayerRollRequest } from '../player-roll';
import { CombatEventCollector, type CombatEvent, type GridInitToken, type InitiativeEntry, type InitiativeRequest, type SubRoll } from '../events';
import {
    findSpellByName, getMonster, getProficiencyBonus, getSpell, getSpellcastingAbility, getWeapon, getWeaponAbility,
    type SrdMonsterAction,
} from '../srd';
import { allyCombatSpeechAllowed, effectiveAllyChattiness, type NpcBrain, type NpcDecision } from '../npc/brain';
import {
    cantripDiceCount, critThreshold, discipleOfLifeBonus, effectiveFightingStyle,
    extraAttacksCount, isPreparedCaster, isProficientInSave, rageDamageBonus, sneakAttackDice,
} from '../class-features';
import { abilityModifier, calculateHpMax, getMod, xpForNextLevel } from './character';
import {
    addActiveEffect, addCondition, clearAllConditions, clearAllEffectsForTarget,
    clearConditionsOnDamage, cleanupCombatTransientState, computeEffectiveAc,
    consumeGuidingBoltAdvantage, dispelMagicOnTarget, dropConcentration,
    expireEffectsOnCasterTurn, expireEffectsOnTargetTurn, getActiveEffects,
    getAttackSaveBonusDice, getConditionAttackModifiers, getConditionSaveEffect,
    getConditions, getSpiritualWeaponEffect, hasCondition,
    hasHasteActive, hasShieldSpellActive, isIncapacitated, removeActiveEffect,
    removeCondition, startConcentration,
} from './effects';
import {
    buildLivingCombatantMap, checkLineOfSightAndCover, computeAoeTiles, coordEq,
    findGridPath, findOpportunityAttackersForStep, formatCoord, getCharacterWeaponRange,
    getCombatantSpeed, getMonsterActionRange, gridDistanceFt, hasHostileWithin5Ft,
    inBounds, initBattleGrid, isTileWalkable, normalizeAoeShape, occupantAt, parseCoord,
    parseSpellRangeFt, placeJoinedEnemyOnGrid, resolveMoveIntent, stepCostFt, tileAt,
    truncatePathToBudget, type CombatantSide, type CoverLevel,
} from './grid';
import { ensureNpcState, findNpcHere, markNpcAttacked, npcToEnemy, syncNpcFromEnemy } from './npc';
import { addGroundItem, sceneKey } from './scene';
import { debug, findByName, findCharacter } from '../util';

/** What the combat rules need from the host. `ActionContext` satisfies this. */
export interface CombatDeps extends PlayerRollHost {
    db: GameDB;
    campaignId?: string | null;
    npcBrain?: NpcBrain;
    onInitiative?: (request: InitiativeRequest) => Promise<void>;
    onCharacterUpdated?: (characterId: string) => void;
    /** True when this player character's player isn't here. See autopilotIds. */
    playerAway?: (characterId: string) => boolean;
}

// ── Helpers ──────────────────────────────────────────────────────────

/** Build subRolls from a RollResult so a UI can show each die individually. */
function buildSubRolls(dmgRoll: RollResult): SubRoll[] | undefined {
    const allRolls: SubRoll[] = [];
    for (const group of dmgRoll.groups) {
        for (const val of group.kept) {
            allRolls.push({ natural: val, modifier: 0, total: val, formula: `1d${group.sides}` });
        }
    }
    return allRolls.length ? allRolls : undefined;
}

/** Effective max HP; falls back to the class default when unset. */
export function getEffectiveHpMax(char: CampaignCharacter): number {
    return char.hp_max ?? calculateHpMax(char.class, char.level || 1, char.stats);
}

/** Effective current HP. Never null — defaults to max. */
export function getEffectiveHp(char: CampaignCharacter): number {
    return char.hp_current ?? getEffectiveHpMax(char);
}

/** Alive = not permanently dead and above 0 HP. */
export function isAlive(char: CampaignCharacter): boolean {
    if (char.died_at != null) return false;
    return getEffectiveHp(char) > 0;
}

/** Permanently dead (failed death saves). */
export function isDead(char: CampaignCharacter): boolean {
    return char.died_at != null;
}

/** Effective AC including temporary spell buffs (Mage Armor, Shield, Shield of Faith, Haste). */
export function getEffectiveAc(char: CampaignCharacter, state?: GameState): number {
    const base = char.ac ?? 10;
    return computeEffectiveAc(
        base,
        char.id,
        char.stats,
        !!char.inventory?.equipped?.armor,
        !!char.inventory?.equipped?.shield,
        state,
    );
}

/** Scale a dice formula (e.g. "3d6", "1d4+1") by adding `steps` copies of `extraDice` (e.g. "1d6"). */
export function scaleDiceFormula(baseDice: string, extraDice: string | undefined, steps: number): string {
    if (!extraDice || steps <= 0) return baseDice;
    const baseMatch = baseDice.trim().match(/^(\d+)d(\d+)([+-]\d+)?$/i);
    const extraMatch = extraDice.trim().match(/^(\d+)d(\d+)$/i);
    if (baseMatch && extraMatch && baseMatch[2] === extraMatch[2]) {
        const count = Number(baseMatch[1]) + Number(extraMatch[1]) * steps;
        const mod = baseMatch[3] ?? '';
        return `${count}d${baseMatch[2]}${mod}`;
    }
    const extraCount = extraMatch ? `${Number(extraMatch[1]) * steps}d${extraMatch[2]}` : extraDice;
    return `${baseDice}+${extraCount}`;
}

/** Scale a damage cantrip formula by character level (1 die L1–4, 2 dice L5–10, 3 L11–16, 4 L17+). */
export function scaleCantripDice(baseDice: string, casterLevel: number): string {
    const mult = cantripDiceCount(casterLevel);
    if (mult <= 1) return baseDice;
    const m = baseDice.trim().match(/^(\d+)d(\d+)([+-]\d+)?$/i);
    if (!m) return baseDice;
    return `${Number(m[1]) * mult}d${m[2]}${m[3] ?? ''}`;
}

// ── Saving Throws ────────────────────────────────────────────────────

/** Share the pending save's odds with its resolution, without drawing or consuming dice. */
export function pcSaveCheck(
    char: CampaignCharacter, ability: Ability, dc: number, state?: GameState,
): NonNullable<PlayerRollRequest['check']> {
    const condEffect = getConditionSaveEffectForSave(state, char.id, ability);
    const abilityMod = getMod(char.stats, ability);
    const profBonus = isProficientInSave(char.class, ability) ? getProficiencyBonus(char.level || 1) : 0;
    const modifier = abilityMod + profBonus;

    if (condEffect.autoFail) {
        return { dc, modifier, autoFailReason: condEffect.autoFailReason ?? 'Condition prevents this save' };
    }

    const rageAdv = ability === 'str' && (state?.raging?.includes(char.id) ?? false);
    const dangerSenseAdv = ability === 'dex' && (char.class ?? '').toLowerCase() === 'barbarian' && (char.level || 1) >= 2 && !isIncapacitated(state, char.id);
    const hasteAdv = ability === 'dex' && hasHasteActive(state, char.id);
    const hasAdv = rageAdv || dangerSenseAdv || hasteAdv;
    const hasDis = condEffect.disadvantage;
    const mode: RollMode = hasAdv && hasDis ? 'normal' : hasAdv ? 'advantage' : hasDis ? 'disadvantage' : 'normal';

    const blessDice = getAttackSaveBonusDice(state, char.id);
    return { dc, modifier, rollMode: mode, ...(blessDice && { bonus: { dice: blessDice, label: 'Bless' } }) };
}

/** Roll a saving throw for a PC, adding proficiency, Bless, advantage, and conditions. */
export function rollPcSave(
    char: CampaignCharacter, ability: Ability, dc: number, state?: GameState,
): { roll: number; modifier: number; total: number; saved: boolean; rolls?: number[]; rollMode?: RollMode; blessBonus?: number; autoFailReason?: string } {
    const check = pcSaveCheck(char, ability, dc, state);
    const { modifier } = check;
    if (check.autoFailReason) {
        return { roll: 0, modifier, total: 0, saved: false, autoFailReason: check.autoFailReason };
    }
    const r = rollD20(check.rollMode ?? 'normal');
    const blessBonus = check.bonus ? roll(check.bonus.dice).total : 0;
    const total = r.natural + modifier + blessBonus;
    return {
        roll: r.natural,
        modifier: modifier + blessBonus,
        total,
        saved: total >= dc,
        ...rolledFaces(r),
        ...(blessBonus > 0 ? { blessBonus } : {}),
    };
}

function getConditionSaveEffectForSave(state: GameState | undefined, targetId: string, ability: Ability) {
    return getConditionSaveEffect(state, targetId, ability);
}

/** Roll a CON saving throw to maintain spell concentration after taking damage (DC = max(10, floor(dmg/2))). */
export async function checkConcentration(
    char: CampaignCharacter,
    damage: number,
    state: GameState,
    deps: CombatDeps,
    collector: CombatEventCollector,
): Promise<boolean> {
    if (damage <= 0 || !isAlive(char)) return true;
    const conc = state.concentration?.[char.id];
    if (!conc) return true;

    const dc = Math.max(10, Math.floor(damage / 2));
    const conMod = getMod(char.stats, 'con') + (isProficientInSave(char.class, 'con') ? getProficiencyBonus(char.level || 1) : 0);
    await requestPlayerRoll(
        deps,
        char,
        `Concentration save (${conc.spellName})`,
        `1d20 ${conMod >= 0 ? `+${conMod}` : conMod}`,
        pcSaveCheck(char, 'con', dc, state),
    );
    const save = rollPcSave(char, 'con', dc, state);
    collector.add({ type: 'save', target: char.name, ability: 'con', dc, ...save });
    if (save.saved) {
        collector.text(`${char.name} maintains concentration on ${conc.spellName} (CON save ${save.total} vs DC ${dc}).`);
        return true;
    }
    collector.text(`${char.name} fails the concentration save (CON save ${save.total} vs DC ${dc})!`);
    dropConcentration(state, char.id, collector, char.name);
    return false;
}

// ── Death Saves ──────────────────────────────────────────────────────

function getOrInitDying(state: GameState, charId: string): DyingState {
    if (!state.dyingPCs) state.dyingPCs = {};
    if (!state.dyingPCs[charId]) state.dyingPCs[charId] = { successes: 0, failures: 0, stable: false };
    return state.dyingPCs[charId];
}

function clearDying(state: GameState, charId: string): void {
    if (state.dyingPCs) delete state.dyingPCs[charId];
}

function clearRage(state: GameState, charId: string): boolean {
    if (!state.raging?.includes(charId)) return false;
    state.raging = state.raging.filter(id => id !== charId);
    if (state.raging.length === 0) delete state.raging;
    return true;
}

const PHYSICAL_DAMAGE_TYPES = new Set(['bludgeoning', 'piercing', 'slashing']);

function isPhysicalDamage(damageType?: string): boolean {
    if (!damageType) return true;
    return PHYSICAL_DAMAGE_TYPES.has(damageType.toLowerCase());
}

function hasConsciousAlly(characters: CampaignCharacter[], attackerId: string): boolean {
    return characters.some(c => c.id !== attackerId && isAlive(c));
}

function isMeleeStrAttack(char: CampaignCharacter, ability: 'str' | 'dex'): boolean {
    if (ability !== 'str') return false;
    const weaponIndex = char.inventory?.equipped?.weapon;
    if (!weaponIndex) return true; // unarmed strike
    const weapon = getWeapon(weaponIndex);
    return !weapon || weapon.weapon_range === 'Melee';
}

function isSneakAttackWeapon(char: CampaignCharacter): boolean {
    const weaponIndex = char.inventory?.equipped?.weapon;
    if (!weaponIndex) return false;
    const weapon = getWeapon(weaponIndex);
    if (!weapon) return false;
    return weapon.weapon_range === 'Ranged' || weapon.properties.includes('finesse');
}

/** Death leaves possessions at this scene, just like a slain campaign NPC. */
function killPC(
    char: CampaignCharacter, state: GameState, deps: CombatDeps, collector: CombatEventCollector,
    reason?: 'massive_damage',
): void {
    // Stage the scene separately so a failed save cannot leave loot in memory
    // while the database still has the same possessions on the character.
    const nextState: GameState = {
        ...state,
        dyingPCs: { ...state.dyingPCs },
        conditions: state.conditions ? { ...state.conditions } : undefined,
        concentration: state.concentration ? { ...state.concentration } : undefined,
        activeEffects: state.activeEffects ? { ...state.activeEffects } : undefined,
    };
    clearDying(nextState, char.id);
    clearRage(nextState, char.id);
    dropConcentration(nextState, char.id);
    clearAllConditions(nextState, char.id);
    clearAllEffectsForTarget(nextState, char.id);
    const key = sceneKey(state);
    const where = `on ${char.name}`;
    const dropped: string[] = [];
    if (char.inventory && char.inventory.gold > 0) {
        addGroundItem(nextState, key, { index: 'gold', name: 'Gold', type: 'gold', quantity: char.inventory.gold, where });
        dropped.push(`${char.inventory.gold}gp`);
    }
    for (const item of char.inventory?.items ?? []) {
        if (item.quantity <= 0) continue;
        addGroundItem(nextState, key, { ...item, where });
        dropped.push(item.quantity > 1 ? `${item.quantity}× ${item.name}` : item.name);
    }

    const inventory: CharacterInventory = { equipped: {}, items: [], gold: 0 };
    const ac = char.stats ? deriveAc(char.stats, inventory, char.class, char.fighting_style) : 10;
    deps.db.transaction(() => {
        deps.db.markCharacterDead(char.id);
        deps.db.updateCharacter(char.id, { inventory, ac });
        if (deps.campaignId) deps.db.saveGameState(deps.campaignId, nextState);
    });
    state.groundItems = nextState.groundItems;
    state.dyingPCs = nextState.dyingPCs;
    if (nextState.raging) state.raging = nextState.raging;
    else delete state.raging;
    if (nextState.conditions) state.conditions = nextState.conditions;
    else delete state.conditions;
    if (nextState.concentration) state.concentration = nextState.concentration;
    else delete state.concentration;
    if (nextState.activeEffects) state.activeEffects = nextState.activeEffects;
    else delete state.activeEffects;
    char.died_at = Date.now();
    char.inventory = inventory;
    char.ac = ac;
    collector.add({ type: 'character_died', characterId: char.id, name: char.name, ...(reason ? { reason } : {}) });
    collector.text(reason === 'massive_damage' ? `${char.name} takes massive damage and dies instantly!` : `${char.name} has died.`);
    if (dropped.length) {
        collector.text(`Loot on ${char.name}: ${dropped.join(', ')}. Use take_item as the living character taking it.`);
    }
    deps.onCharacterUpdated?.(char.id);
}

/**
 * Apply damage to a PC with death-save rules:
 * - HP drops to 0: enters dying state and drops concentration.
 * - Already dying (HP 0, not stable): adds death save failures. Crit = +2, else +1.
 * - Massive damage (overkill >= hp_max): instant permadeath.
 * - 3 failures: permanent death.
 */
export function damagePC(
    char: CampaignCharacter, damage: number, isCrit: boolean,
    state: GameState, deps: CombatDeps, collector: CombatEventCollector,
): { hp: number; died: boolean } {
    const { db, onCharacterUpdated } = deps;
    if (isDead(char)) return { hp: 0, died: true };

    if (damage > 0) {
        const woken = clearConditionsOnDamage(state, char.id);
        if (woken.length) {
            collector.text(`${char.name} shakes off ${woken.join(', ')} from taking damage.`);
        }
    }

    const currentHp = char.hp_current ?? char.hp_max ?? 0;

    // Already at 0 HP → damage adds death save failures
    if (currentHp <= 0) {
        const dying = getOrInitDying(state, char.id);
        dying.stable = false;
        const addFailures = isCrit ? 2 : 1;
        dying.failures += addFailures;
        collector.text(`${char.name} takes ${damage} damage while dying (+${addFailures} death save failure${addFailures > 1 ? 's' : ''}: ${dying.failures}/3).`);
        collector.add({ type: 'death_save', characterId: char.id, name: char.name, result: 'fail', failures: dying.failures, successes: dying.successes });
        if (dying.failures >= 3) {
            killPC(char, state, deps, collector);
            return { hp: 0, died: true };
        }
        return { hp: 0, died: false };
    }

    const result = db.modifyHp(char.id, -damage);
    if (!result) return { hp: 0, died: false };
    char.hp_current = result.hp;
    onCharacterUpdated?.(char.id);

    if (result.hp === 0) {
        const rageEnded = clearRage(state, char.id);
        // Massive damage rule: overkill >= hp_max → instant death
        const overkill = damage - currentHp;
        if (overkill >= (char.hp_max ?? Infinity)) {
            killPC(char, state, deps, collector, 'massive_damage');
            if (rageEnded) collector.text(`${char.name}'s Rage ends.`);
            return { hp: 0, died: true };
        }
        getOrInitDying(state, char.id);
        collector.add({ type: 'dying_start', characterId: char.id, name: char.name });
        collector.text(`${char.name} drops to 0 HP and falls unconscious.${rageEnded ? ` ${char.name}'s Rage ends.` : ''} Death saves begin.`);
        dropConcentration(state, char.id, collector, char.name);
    }

    return { hp: result.hp, died: false };
}

/** Heal a PC. Any healing clears dying state. The dead can't be healed (needs revivify). */
export function healPC(
    char: CampaignCharacter, amount: number,
    state: GameState, deps: CombatDeps, collector: CombatEventCollector,
): { hp: number; hp_max: number } | null {
    if (isDead(char)) {
        collector.text(`${char.name} is dead. Healing has no effect — they need revivify.`);
        return null;
    }
    const wasDying = !!state.dyingPCs?.[char.id];
    const result = deps.db.modifyHp(char.id, amount);
    if (!result) return null;
    char.hp_current = result.hp;
    deps.onCharacterUpdated?.(char.id);

    if (wasDying && result.hp > 0) {
        clearDying(state, char.id);
        collector.add({ type: 'dying_end', characterId: char.id, name: char.name, reason: 'healed' });
        collector.text(`${char.name} regains consciousness.`);
    }
    return result;
}

/** Request a death save at the start of a dying PC's turn. */
async function runDyingTurn(char: CampaignCharacter, state: GameState, deps: CombatDeps, collector: CombatEventCollector): Promise<void> {
    const { db, onCharacterUpdated } = deps;
    const dying = state.dyingPCs?.[char.id];
    if (!dying) return;
    if (dying.stable) {
        collector.text(`${char.name} is down but stable. Skipping turn.`);
        return;
    }

    // Earlier combatants have already acted. Preserve those outcomes and the
    // current initiative position even if this player stops at their death save.
    if (deps.campaignId) deps.db.saveGameState(deps.campaignId, state);
    try { await requestPlayerRoll(deps, char, 'Death saving throw', '1d20'); }
    catch {
        throw new Error(`Death save canceled. Resume with unit_action for ${char.name} when their player is ready; their death save is still pending.`);
    }
    const d20 = roll('1d20').groups[0].rolls[0];

    if (d20 === 20) {
        db.modifyHp(char.id, 1 - (char.hp_current ?? 0));
        char.hp_current = 1;
        clearDying(state, char.id);
        onCharacterUpdated?.(char.id);
        collector.add({ type: 'death_save', characterId: char.id, name: char.name, roll: 20, result: 'nat_20_revive' });
        collector.text(`${char.name} death save: NAT 20! Regains consciousness at 1 HP.`);
        return;
    }
    if (d20 === 1) {
        dying.failures += 2;
        collector.add({ type: 'death_save', characterId: char.id, name: char.name, roll: 1, result: 'nat_1_fail', failures: dying.failures });
        collector.text(`${char.name} death save: NAT 1! +2 failures (${dying.failures}/3).`);
    } else if (d20 >= 10) {
        dying.successes += 1;
        collector.add({ type: 'death_save', characterId: char.id, name: char.name, roll: d20, result: 'success', successes: dying.successes });
        collector.text(`${char.name} death save: rolled ${d20} — success (${dying.successes}/3).`);
    } else {
        dying.failures += 1;
        collector.add({ type: 'death_save', characterId: char.id, name: char.name, roll: d20, result: 'fail', failures: dying.failures });
        collector.text(`${char.name} death save: rolled ${d20} — failure (${dying.failures}/3).`);
    }

    if (dying.failures >= 3) {
        killPC(char, state, deps, collector);
    } else if (dying.successes >= 3) {
        dying.stable = true;
        dying.successes = 0;
        dying.failures = 0;
        collector.add({ type: 'dying_stable', characterId: char.id, name: char.name });
        collector.text(`${char.name} is stabilized — unconscious but no longer dying.`);
    }
}

// ── Targeting ────────────────────────────────────────────────────────

/** Weighted random pick: higher weight = more likely. */
function weightedPick<T>(items: T[], weights: number[]): T {
    const total = weights.reduce((s, w) => s + w, 0);
    let r = randomFloat() * total;
    for (let i = 0; i < items.length; i++) {
        r -= weights[i];
        if (r <= 0) return items[i];
    }
    return items[items.length - 1];
}

/** Enemies focus tanky characters: higher AC and HP% = more likely to be targeted. */
function pickNpcTarget(livingPCs: CampaignCharacter[]): CampaignCharacter {
    if (livingPCs.length === 1) return livingPCs[0];
    // Tanks draw aggro; squishy casters get left alone (mostly). HP% means
    // enemies finish off wounded targets less often (more fun).
    return weightedPick(livingPCs, livingPCs.map(c => (c.ac ?? 10) * ((c.hp_current ?? c.hp_max ?? 1) / (c.hp_max ?? 1))));
}

/** Allies focus wounded enemies to finish them off. */
function pickAllyTarget(livingEnemies: Enemy[]): Enemy {
    if (livingEnemies.length === 1) return livingEnemies[0];
    return weightedPick(livingEnemies, livingEnemies.map(e => Math.max(0.1, 1 - e.hp / e.hp_max + 0.3)));
}

/** Apply damage to an enemy, honoring SRD immunities, vulnerabilities, resistances, Undead Fortitude, and damage-breaking conditions. */
function applyEnemyDamage(
    enemy: Enemy,
    rawDamage: number,
    damageType: string | undefined,
    isCrit: boolean,
    state: GameState,
    collector: CombatEventCollector,
): { damage: number; note: string; undeadFortitudeSaved: boolean } {
    const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;
    const dtype = damageType?.toLowerCase();
    let damage = rawDamage;
    const notes: string[] = [];

    if (dtype && monster?.damage_immunities?.some(t => t.toLowerCase() === dtype)) {
        damage = 0;
        notes.push(`immune to ${dtype}`);
    } else if (dtype && monster?.damage_vulnerabilities?.some(t => t.toLowerCase() === dtype)) {
        damage = rawDamage * 2;
        notes.push(`vulnerable to ${dtype}: doubled from ${rawDamage}`);
    } else if (dtype && monster?.damage_resistances?.some(t => t.toLowerCase() === dtype)) {
        damage = Math.floor(rawDamage / 2);
        notes.push(`resistant to ${dtype}: halved from ${rawDamage}`);
    }

    if (damage > 0) {
        const cleared = clearConditionsOnDamage(state, enemy.id);
        if (cleared.length) notes.push(`${cleared.join(', ')} ended`);
        if ((dtype === 'fire' || dtype === 'acid') && state.combat?.active
            && monster?.special_abilities?.some(a => a.name.toLowerCase() === 'regeneration')) {
            const set = new Set(state.combat.regenSuppressed ?? []);
            set.add(enemy.id);
            state.combat.regenSuppressed = [...set];
            notes.push('regeneration suppressed');
        }
    }

    let undeadFortitudeSaved = false;
    if (damage > 0 && enemy.hp - damage <= 0) {
        const hasUndeadFortitude = monster?.special_abilities?.some(a => a.name.toLowerCase() === 'undead fortitude');
        if (hasUndeadFortitude && !isCrit && dtype !== 'radiant') {
            const dc = 5 + damage;
            const conMod = abilityModifier(monster!.con);
            const saveRoll = roll('1d20');
            const total = saveRoll.total + conMod;
            const saved = total >= dc;
            collector.add({ type: 'save', target: enemy.name, ability: 'con', dc, roll: saveRoll.total, modifier: conMod, total, saved });
            if (saved) {
                enemy.hp = 1;
                undeadFortitudeSaved = true;
                notes.push(`Undead Fortitude CON save ${total} vs DC ${dc} — drops to 1 HP instead!`);
            } else {
                enemy.hp = 0;
            }
        } else {
            enemy.hp = 0;
        }
    } else {
        enemy.hp = Math.max(0, enemy.hp - damage);
    }

    if (enemy.hp <= 0) {
        clearAllConditions(state, enemy.id);
        clearAllEffectsForTarget(state, enemy.id);
    }

    return { damage, note: notes.length ? ` (${notes.join('; ')})` : '', undeadFortitudeSaved };
}

/** Check if a combatant has their reaction available this round. */
export function canUseReaction(state: GameState, combatantId: string): boolean {
    if (!state.combat?.active) return true;
    if (isIncapacitated(state, combatantId) || hasCondition(state, combatantId, 'turned')) return false;
    return !(state.combat.reactionUsed?.includes(combatantId) ?? false);
}

/** Spend a combatant's reaction until the start of their next turn. */
export function markReactionUsed(state: GameState, combatantId: string): void {
    if (!state.combat?.active) return;
    const set = new Set(state.combat.reactionUsed ?? []);
    set.add(combatantId);
    state.combat.reactionUsed = [...set];
}

/** Roll weapon damage dice with optional Great Weapon Fighting reroll (reroll 1s and 2s once). */
function rollWeaponDamage(formula: string, rerollLow: boolean): RollResult {
    const r = roll(formula);
    if (!rerollLow) return r;
    let totalDelta = 0;
    for (const g of r.groups) {
        for (let i = 0; i < g.rolls.length; i++) {
            if (g.rolls[i] <= 2 && g.sides > 2) {
                const rerolled = roll(`1d${g.sides}`).total;
                totalDelta += rerolled - g.rolls[i];
                g.rolls[i] = rerolled;
                if (i < g.kept.length) g.kept[i] = rerolled;
            }
        }
    }
    return { ...r, total: r.total + totalDelta };
}

/** Apply PC defensive damage mitigations on an incoming attack hit: Rage resistance and Rogue L5 Uncanny Dodge. */
function applyPcAttackMitigation(
    target: CampaignCharacter,
    rawDamage: number,
    damageType: string | undefined,
    attackerHiddenOrInvisible: boolean,
    state: GameState,
): { damage: number; notes: string[] } {
    let damage = rawDamage;
    const notes: string[] = [];

    const rageResisted = (state.raging?.includes(target.id) ?? false) && isPhysicalDamage(damageType);
    if (rageResisted) {
        damage = Math.floor(damage / 2);
        notes.push(`halved from ${rawDamage} by Rage`);
    }

    // Rogue L5 Uncanny Dodge: reaction to halve incoming attack damage from a visible attacker.
    const isRogue5 = (target.class ?? '').toLowerCase() === 'rogue' && (target.level || 1) >= 5;
    const canSeeAttacker = !attackerHiddenOrInvisible && !hasCondition(state, target.id, 'blinded');
    if (isRogue5 && damage > 0 && canSeeAttacker && canUseReaction(state, target.id)) {
        markReactionUsed(state, target.id);
        const before = damage;
        damage = Math.floor(damage / 2);
        notes.push(`halved from ${before} by Uncanny Dodge`);
    }

    return { damage, notes };
}

// ── Attacks ──────────────────────────────────────────────────────────

/** Attack details from the equipped weapon (SRD lookup), versatile 2H, Fighting Styles, or unarmed strike. */
export function getAttackDetails(char: CampaignCharacter): {
    damageDice: string;
    damageType: string;
    ability: 'str' | 'dex';
    attackBonus: number;
    damageBonus: number;
    weaponName: string;
    ranged: boolean;
    twoHanded: boolean;
    fightingStyleNote?: string;
    rerollLowDamageDice: boolean;
} {
    const weaponIndex = char.inventory?.equipped?.weapon;
    const prof = getProficiencyBonus(char.level || 1);
    const hasShield = !!char.inventory?.equipped?.shield;
    const style = effectiveFightingStyle(char.class, char.fighting_style);

    if (weaponIndex) {
        const weapon = getWeapon(weaponIndex);
        if (weapon) {
            const ability = getWeaponAbility(weapon, char.stats);
            const ranged = weapon.weapon_range === 'Ranged';
            const versatileTwoHanded = !ranged && !hasShield && weapon.properties.includes('versatile') && !!weapon.two_handed_damage;
            const twoHanded = versatileTwoHanded || weapon.properties.includes('two-handed');
            const damageDice = versatileTwoHanded ? weapon.two_handed_damage!.damage_dice : weapon.damage.damage_dice;
            let attackBonus = getMod(char.stats, ability) + prof;
            let damageBonus = 0;
            let fightingStyleNote: string | undefined;
            let rerollLowDamageDice = false;

            if (style === 'archery' && ranged) {
                attackBonus += 2;
                fightingStyleNote = '+2 Archery';
            } else if (style === 'dueling' && !ranged && !twoHanded) {
                damageBonus += 2;
                fightingStyleNote = '+2 Dueling';
            } else if (style === 'great_weapon_fighting' && !ranged && twoHanded) {
                rerollLowDamageDice = true;
                fightingStyleNote = 'GWF';
            }

            return {
                damageDice,
                damageType: weapon.damage.damage_type,
                ability,
                attackBonus,
                damageBonus,
                weaponName: versatileTwoHanded ? `${weapon.name} (two-handed)` : weapon.name,
                ranged,
                twoHanded,
                fightingStyleNote,
                rerollLowDamageDice,
            };
        }
    }

    return {
        damageDice: '1',
        damageType: 'bludgeoning',
        ability: 'str',
        attackBonus: getMod(char.stats, 'str') + prof,
        damageBonus: 0,
        weaponName: 'Unarmed Strike',
        ranged: false,
        twoHanded: false,
        rerollLowDamageDice: false,
    };
}

/** A basic NPC weapon attack (also handles Pack Tactics, conditions, auto-crit, Uncanny Dodge, on-hit saves, cover, opportunity attacks, and concentration). */
async function resolveNpcAttack(
    enemy: Enemy, target: CampaignCharacter, action: SrdMonsterAction | undefined,
    state: GameState, deps: CombatDeps, collector: CombatEventCollector,
    opts?: { opportunity?: boolean; cover?: CoverLevel; coverBonus?: number; extraDisadvantage?: boolean },
): Promise<void> {
    const atkBonus = action?.attack_bonus ?? enemy.attack_bonus;
    const damageDice = action?.damage_dice ?? enemy.damage;
    const withAction = action?.name ? ` with ${action.name}` : '';
    const coverBonus = opts?.coverBonus ?? 0;
    const targetAC = getEffectiveAc(target, state) + coverBonus;
    const ranged = !opts?.opportunity && /^Ranged (Weapon|Spell) Attack/i.test(action?.desc ?? '');
    const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;

    // Pack Tactics: advantage if another living, non-incapacitated enemy is fighting alongside this monster.
    const hasPackTactics = monster?.special_abilities?.some(a => a.name.toLowerCase() === 'pack tactics') ?? false;
    const packAllyPresent = hasPackTactics && (state.combat?.enemies ?? []).some(
        e => e.id !== enemy.id && e.hp > 0 && !isIncapacitated(state, e.id),
    );
    const attackerUnseen = hasCondition(state, enemy.id, 'hidden') || hasCondition(state, enemy.id, 'invisible');
    const atkMode = consumeAttackMode(state, enemy.id, target.id, {
        ranged,
        extraAdvantage: packAllyPresent,
        extraDisadvantage: opts?.extraDisadvantage,
    });
    const atkRoll = rollD20(atkMode.mode);

    // Attacking reveals hidden / breaks invisibility
    removeCondition(state, enemy.id, 'hidden');
    removeCondition(state, enemy.id, 'invisible');

    const atkTotal = atkRoll.natural + atkBonus;
    const isFumble = atkRoll.natural === 1;
    const hit = atkRoll.natural === 20 || (!isFumble && atkTotal >= targetAC);
    const isCrit = atkRoll.natural === 20 || (hit && atkMode.autoCrit);
    const oaTag = opts?.opportunity ? ' [Opportunity Attack]' : '';
    const coverTag = coverBonus > 0 ? ` (+${coverBonus} cover)` : '';

    collector.add({
        type: 'attack', attacker: enemy.name, target: target.name,
        ranged,
        ...(opts?.opportunity ? { opportunity: true } : {}),
        ...(opts?.cover && opts.cover !== 'none' ? { cover: opts.cover } : {}),
        roll: atkRoll.natural, modifier: atkBonus, total: atkTotal,
        ...rolledFaces(atkRoll),
        ac: targetAC, hit, fumble: isFumble, crit: isCrit,
    });

    if (!hit) {
        collector.add({ type: 'miss', attacker: enemy.name, target: target.name });
        collector.text(`${enemy.name} attacks ${target.name}${withAction}${oaTag}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atkBonus}) vs AC ${targetAC}${coverTag}. MISS.`);
        return;
    }

    const dmgRoll = roll(damageDice);
    const rawDamage = Math.max(1, isCrit ? critDamage(dmgRoll) : dmgRoll.total);
    const mitigated = applyPcAttackMitigation(target, rawDamage, action?.damage_type, attackerUnseen, state);
    const damage = mitigated.damage;
    const consequences = new CombatEventCollector();
    const result = damage > 0
        ? damagePC(target, damage, isCrit, state, deps, consequences)
        : { hp: getEffectiveHp(target), died: false };

    const resistNote = mitigated.notes.length ? ` (${mitigated.notes.join('; ')})` : '';
    collector.add({
        type: 'damage', attacker: enemy.name, target: target.name,
        amount: damage, formula: damageDice, hp: result.hp, hp_max: target.hp_max ?? 0, killed: result.died,
        subRolls: buildSubRolls(dmgRoll),
    });
    collector.text(`${enemy.name} attacks ${target.name}${withAction}${oaTag}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atkBonus}) vs AC ${targetAC}${coverTag}. ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${damage} damage${resistNote}. ${target.name} HP: ${result.hp}/${target.hp_max ?? 0}.`);
    collector.append(consequences);

    if (damage > 0 && isAlive(target)) {
        await checkConcentration(target, damage, state, deps, collector);
    }

    // On-hit saving throw (Wolf prone, Giant Spider poison, Ghoul paralyze)
    const onHit = action?.on_hit_save;
    if (onHit && isAlive(target)) {
        // Ghoul paralysis: elves are immune
        const elfImmune = onHit.condition === 'paralyzed'
            && enemy.srd_index === 'ghoul'
            && (target.race ?? '').toLowerCase().includes('elf');
        if (!elfImmune) {
            const saveMod = getMod(target.stats, onHit.ability) + (isProficientInSave(target.class, onHit.ability) ? getProficiencyBonus(target.level || 1) : 0);
            await requestPlayerRoll(
                deps,
                target,
                `${onHit.ability.toUpperCase()} saving throw vs ${enemy.name}'s ${action!.name}`,
                `1d20 ${saveMod >= 0 ? `+${saveMod}` : saveMod}`,
                pcSaveCheck(target, onHit.ability, onHit.dc, state),
            );
            const save = rollPcSave(target, onHit.ability, onHit.dc, state);
            collector.add({ type: 'save', target: target.name, ability: onHit.ability, dc: onHit.dc, ...save });

            if (onHit.damage_dice) {
                const extraRoll = roll(onHit.damage_dice);
                const extraDmg = save.saved ? (onHit.half_on_save ? Math.floor(extraRoll.total / 2) : 0) : extraRoll.total;
                const extraConseq = new CombatEventCollector();
                const hpRes = extraDmg > 0 ? damagePC(target, extraDmg, false, state, deps, extraConseq) : { hp: getEffectiveHp(target), died: false };
                collector.add({
                    type: 'damage', attacker: enemy.name, target: target.name,
                    amount: extraDmg, formula: onHit.damage_dice, hp: hpRes.hp, hp_max: target.hp_max ?? 0, killed: hpRes.died,
                    subRolls: buildSubRolls(extraRoll),
                });
                collector.text(`${target.name} ${save.saved ? 'SAVES' : 'FAILS'} (${onHit.ability.toUpperCase()} ${save.total} vs DC ${onHit.dc}) — takes ${extraDmg} ${onHit.damage_type ?? 'bonus'} damage. HP: ${hpRes.hp}/${target.hp_max ?? 0}.`);
                collector.append(extraConseq);

                if (onHit.on_zero_hp === 'stable_poisoned_paralyzed' && hpRes.hp === 0 && !hpRes.died) {
                    const dying = getOrInitDying(state, target.id);
                    dying.stable = true;
                    dying.failures = 0;
                    addCondition(state, target.id, { condition: 'poisoned', sourceId: enemy.id });
                    addCondition(state, target.id, { condition: 'paralyzed', sourceId: enemy.id });
                    collector.add({ type: 'dying_stable', characterId: target.id, name: target.name });
                    collector.text(`${target.name} is stabilized by the spider venom, but poisoned and paralyzed!`);
                } else if (extraDmg > 0 && isAlive(target)) {
                    await checkConcentration(target, extraDmg, state, deps, collector);
                }
            }

            if (!save.saved && onHit.condition && isAlive(target)) {
                const cond = onHit.condition as import('../types').ConditionName;
                const repeat = cond === 'paralyzed' ? { ability: onHit.ability, dc: onHit.dc } : undefined;
                addCondition(state, target.id, { condition: cond, sourceId: enemy.id, ...(repeat ? { saveEndOfTurn: repeat } : {}) });
                collector.text(`${target.name} ${save.autoFailReason ? `automatically fails (${save.autoFailReason})` : `FAILS (${onHit.ability.toUpperCase()} ${save.total} vs DC ${onHit.dc})`} and is now **${cond}**!`);
                if (cond === 'paralyzed' || cond === 'unconscious' || cond === 'stunned') {
                    dropConcentration(state, target.id, collector, target.name);
                }
            } else if (save.saved && !onHit.damage_dice) {
                collector.text(`${target.name} SAVES (${onHit.ability.toUpperCase()} ${save.total} vs DC ${onHit.dc}) and resists being ${onHit.condition}.`);
            }
        }
    }
}

type RollMode = 'normal' | 'advantage' | 'disadvantage';

interface D20Roll {
    natural: number;
    mode: RollMode;
    rolls?: number[];
}

/** Preserve the actual pair for hosts that animate advantage/disadvantage. */
function rolledFaces(roll: D20Roll): { rolls?: number[]; rollMode?: RollMode } {
    return roll.rolls ? { rolls: roll.rolls, rollMode: roll.mode } : {};
}

function rollD20(mode: RollMode = 'normal'): D20Roll {
    if (mode === 'advantage') {
        const r = roll('2d20kh1');
        return { natural: r.total, mode, rolls: r.groups[0].rolls };
    }
    if (mode === 'disadvantage') {
        const r = roll('2d20kl1');
        return { natural: r.total, mode, rolls: r.groups[0].rolls };
    }
    return { natural: roll('1d20').total, mode: 'normal' };
}

function formatD20(r: D20Roll): string {
    if (r.mode === 'normal' || !r.rolls) return `d20: ${r.natural}`;
    return `d20 ${r.mode}: [${r.rolls.join(', ')}] → ${r.natural}`;
}

/** Mark a combatant as dodging until the start of their next turn (attacks against them have disadvantage). */
export function markDodging(state: GameState, combatantId: string): void {
    if (!state.combat?.active) return;
    const set = new Set(state.combat.dodging ?? []);
    set.add(combatantId);
    state.combat.dodging = [...set];
}

/** Grant a combatant advantage on their next attack roll (consumed on attack). */
export function markHelped(state: GameState, combatantId: string): void {
    if (!state.combat?.active) return;
    const set = new Set(state.combat.helped ?? []);
    set.add(combatantId);
    state.combat.helped = [...set];
}

/** Mark a combatant as disengaged for the rest of this turn (immune to opportunity attacks). */
export function markDisengaged(state: GameState, combatantId: string): void {
    if (!state.combat?.active) return;
    const set = new Set(state.combat.disengaged ?? []);
    set.add(combatantId);
    state.combat.disengaged = [...set];
}

/** Add movement speed for the current turn (e.g. Dash or Cunning Dash). */
export function addTurnMovement(state: GameState, characters: CampaignCharacter[], combatantId: string): number {
    const combat = state.combat;
    if (!combat?.active || !combat.grid) return 0;
    const bonus = getCombatantSpeed(combatantId, characters, combat, state);
    combat.movementRemaining = (combat.movementRemaining ?? 0) + bonus;
    combat.movementMax = (combat.movementMax ?? bonus) + bonus;
    return bonus;
}

function initTurnBudget(state: GameState, combatantId: string, characters: CampaignCharacter[]): void {
    const combat = state.combat;
    if (!combat?.grid) return;
    const speed = getCombatantSpeed(combatantId, characters, combat, state);
    if (combat.grid.tokens[combatantId]) combat.grid.tokens[combatantId].speed = speed;
    combat.movementRemaining = speed;
    combat.movementMax = speed;
    combat.actionUsed = false;
}

function clearTurnFlags(state: GameState, combatantId: string, characters: CampaignCharacter[] = []): void {
    const combat = state.combat;
    if (!combat) return;
    if (combat.dodging?.length) combat.dodging = combat.dodging.filter(id => id !== combatantId);
    if (combat.reckless?.length) combat.reckless = combat.reckless.filter(id => id !== combatantId);
    if (combat.actionSurged?.length) combat.actionSurged = combat.actionSurged.filter(id => id !== combatantId);
    if (combat.reactionUsed?.length) combat.reactionUsed = combat.reactionUsed.filter(id => id !== combatantId);
    if (combat.disengaged?.length) combat.disengaged = combat.disengaged.filter(id => id !== combatantId);
    if (combat.counterspellReady?.[combatantId]) {
        delete combat.counterspellReady[combatantId];
        if (Object.keys(combat.counterspellReady).length === 0) delete combat.counterspellReady;
    }
    combat.bonusActionUsed = false;
    combat.sneakAttackUsed = false;
    combat.actionUsed = false;
    expireEffectsOnCasterTurn(state, combatantId, 'start');
    if (combat.grid) initTurnBudget(state, combatantId, characters);
}

/** Compute advantage/disadvantage and auto-crit for an attack, consuming one-shot Help and Guiding Bolt bonuses. */
function consumeAttackMode(
    state: GameState,
    attackerId: string,
    targetId: string,
    opts?: { recklessAttacker?: boolean; ranged?: boolean; extraAdvantage?: boolean; extraDisadvantage?: boolean },
    consume = true,
): { mode: RollMode; autoCrit: boolean } {
    const combat = state.combat;
    const condMods = getConditionAttackModifiers(state, attackerId, targetId, !!opts?.ranged);
    const guidingAdv = consume ? consumeGuidingBoltAdvantage(state, targetId)
        : getActiveEffects(state, targetId).some(e => e.grantNextAttackAdvantage);
    const helped = combat?.active ? (combat.helped?.includes(attackerId) ?? false) : false;
    const recklessSelf = combat?.active && !!opts?.recklessAttacker && (combat.reckless?.includes(attackerId) ?? false);
    const recklessTarget = combat?.active && (combat.reckless?.includes(targetId) ?? false);
    const cursedDis = getActiveEffects(state, attackerId).some(e => e.spell === 'bestow-curse');
    const dodgingTarget = combat?.active && (combat.dodging?.includes(targetId) ?? false) && !isIncapacitated(state, targetId);

    const hasAdv = helped || recklessSelf || recklessTarget || guidingAdv || condMods.advantage || !!opts?.extraAdvantage;
    const hasDis = dodgingTarget || cursedDis || condMods.disadvantage || !!opts?.extraDisadvantage;

    if (consume && helped && combat?.helped) combat.helped = combat.helped.filter(id => id !== attackerId);

    let mode: RollMode = 'normal';
    if (hasAdv && hasDis) mode = 'normal';
    else if (hasAdv) mode = 'advantage';
    else if (hasDis) mode = 'disadvantage';

    return { mode, autoCrit: condMods.autoCrit };
}

/** A critical hit doubles the damage dice, not the flat bonus. */
function critDamage(dmg: RollResult): number {
    return dmg.total * 2 - dmg.modifier;
}

/** Resolve end-of-turn repeat saving throws and condition round countdowns for a combatant. */
async function resolveEndOfTurnConditions(
    combatantId: string,
    combatantName: string,
    pcChar: CampaignCharacter | undefined,
    enemy: Enemy | undefined,
    state: GameState,
    deps: CombatDeps,
    collector: CombatEventCollector,
): Promise<void> {
    expireEffectsOnCasterTurn(state, combatantId, 'end');
    expireEffectsOnTargetTurn(state, combatantId, 'end');

    const conds = [...getConditions(state, combatantId)];
    for (const c of conds) {
        if (c.saveEndOfTurn) {
            const { ability, dc } = c.saveEndOfTurn;
            if (pcChar && isAlive(pcChar)) {
                const mod = getMod(pcChar.stats, ability) + (isProficientInSave(pcChar.class, ability) ? getProficiencyBonus(pcChar.level || 1) : 0);
                await requestPlayerRoll(deps, pcChar, `${ability.toUpperCase()} saving throw to end ${c.condition}`, `1d20 ${mod >= 0 ? `+${mod}` : mod}`, pcSaveCheck(pcChar, ability, dc, state));
                const save = rollPcSave(pcChar, ability, dc, state);
                collector.add({ type: 'save', target: pcChar.name, ability, dc, ...save });
                if (save.saved) {
                    removeCondition(state, combatantId, c.condition);
                    collector.text(`${combatantName} SAVES (${ability.toUpperCase()} ${save.total} vs DC ${dc}) and is no longer ${c.condition}!`);
                } else {
                    collector.text(`${combatantName} FAILS (${ability.toUpperCase()} ${save.total} vs DC ${dc}) and remains ${c.condition}.`);
                }
            } else if (enemy && enemy.hp > 0) {
                const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;
                const saveMod = monster ? abilityModifier(monster[ability]) : 0;
                const r = roll('1d20');
                const total = r.total + saveMod;
                const saved = total >= dc;
                collector.add({ type: 'save', target: enemy.name, ability, dc, roll: r.total, modifier: saveMod, total, saved });
                if (saved) {
                    removeCondition(state, combatantId, c.condition);
                    collector.text(`${enemy.name} SAVES (${ability.toUpperCase()} ${total} vs DC ${dc}) and is no longer ${c.condition}!`);
                } else {
                    collector.text(`${enemy.name} FAILS (${ability.toUpperCase()} ${total} vs DC ${dc}) and remains ${c.condition}.`);
                }
            }
        }
        if (c.roundsLeft != null) {
            c.roundsLeft -= 1;
            if (c.roundsLeft <= 0) {
                removeCondition(state, combatantId, c.condition);
                collector.text(`${combatantName} is no longer ${c.condition}.`);
            }
        }
    }
}

/** Run Spirit Guardians start-of-turn aura saves against an enemy (within 15 ft on a grid). */
function applyStartOfEnemyTurnAuras(
    enemy: Enemy,
    characters: CampaignCharacter[],
    state: GameState,
    collector: CombatEventCollector,
): void {
    const grid = state.combat?.grid;
    const enemyPos = grid?.tokens[enemy.id];
    for (const pc of characters) {
        if (!isAlive(pc)) continue;
        if (grid && enemyPos) {
            const pcPos = grid.tokens[pc.id];
            if (pcPos && gridDistanceFt(pcPos, enemyPos) > 15) continue;
        }
        const auras = getActiveEffects(state, pc.id).filter(e => !!e.aura);
        for (const eff of auras) {
            if (enemy.hp <= 0) return;
            const aura = eff.aura!;
            const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;
            const saveMod = monster ? abilityModifier(monster[aura.saveAbility]) : 0;
            const r = roll('1d20');
            const total = r.total + saveMod;
            const saved = total >= aura.dc;
            const dmgRoll = roll(aura.dice);
            const rawDmg = saved ? Math.floor(dmgRoll.total / 2) : dmgRoll.total;
            const applied = applyEnemyDamage(enemy, rawDmg, aura.damageType, false, state, collector);
            collector.add({ type: 'save', target: enemy.name, ability: aura.saveAbility, dc: aura.dc, roll: r.total, modifier: saveMod, total, saved });
            collector.add({
                type: 'damage', attacker: pc.name, target: enemy.name, spell: eff.spellName,
                amount: applied.damage, formula: aura.dice, hp: enemy.hp, hp_max: enemy.hp_max,
                killed: enemy.hp <= 0, subRolls: buildSubRolls(dmgRoll),
            });
            collector.text(`${eff.spellName} (${pc.name}): ${enemy.name} ${saved ? 'SAVES' : 'FAILS'} (${aura.saveAbility.toUpperCase()} ${total} vs DC ${aura.dc}) — takes ${applied.damage} ${aura.damageType} damage${applied.note}. HP: ${enemy.hp}/${enemy.hp_max}.${enemy.hp <= 0 ? ` ${enemy.name} is slain!` : ''}`);
            syncNpcFromEnemy(state, enemy, collector);
        }
    }
}

// ── Grid Movement & Opportunity Attacks ──────────────────────────────

function currentLocationGridTemplate(state: GameState): BattleGridTemplate | undefined {
    if (!state.templateId || !state.currentLocationId) return undefined;
    return getCampaignTemplate(state.templateId)?.locations.find(l => l.id === state.currentLocationId)?.grid;
}

function isCombatantStanding(id: string, characters: CampaignCharacter[], combat: CombatState): boolean {
    const pc = characters.find(c => c.id === id);
    if (pc) return isAlive(pc);
    const enemy = combat.enemies.find(e => e.id === id);
    return !!enemy && enemy.hp > 0;
}

/**
 * Resolve a melee Opportunity Attack when `moverId` leaves `reactorId`'s melee reach.
 * For human PCs, pops up the player's Roll prompt via `requestPlayerRoll`.
 * Returns true if the mover is still conscious and able to continue moving.
 */
async function resolveOpportunityAttack(
    reactorId: string,
    moverId: string,
    state: GameState,
    characters: CampaignCharacter[],
    deps: CombatDeps,
    collector: CombatEventCollector,
): Promise<boolean> {
    const combat = state.combat;
    if (!combat?.active) return false;
    markReactionUsed(state, reactorId);

    const reactorPc = characters.find(c => c.id === reactorId);
    const reactorEnemy = combat.enemies.find(e => e.id === reactorId);
    const moverPc = characters.find(c => c.id === moverId);
    const moverEnemy = combat.enemies.find(e => e.id === moverId);

    if (reactorEnemy && moverPc) {
        const monster = reactorEnemy.srd_index ? getMonster(reactorEnemy.srd_index) : undefined;
        const meleeAct = monster?.actions?.find(a => /melee/i.test(a.desc)) ?? monster?.actions?.[0];
        await resolveNpcAttack(reactorEnemy, moverPc, meleeAct, state, deps, collector, { opportunity: true });
        return isAlive(moverPc) && !isIncapacitated(state, moverPc.id);
    }

    if (reactorPc && (moverEnemy || moverPc)) {
        const baseAtk = getAttackDetails(reactorPc);
        // If holding a ranged weapon, OA uses an Unarmed Strike (1 + STR) per 5e rules.
        const strMod = getMod(reactorPc.stats, 'str');
        const prof = getProficiencyBonus(reactorPc.level || 1);
        const atk = baseAtk.ranged
            ? {
                weaponName: 'Unarmed Strike',
                attackBonus: strMod + prof,
                damageDice: '1',
                damageType: 'bludgeoning',
                ability: 'str' as const,
                ranged: false,
                damageBonus: 0,
                rerollLowDamageDice: false,
                fightingStyleNote: undefined,
            }
            : baseAtk;
        const targetId = moverEnemy?.id ?? moverPc!.id;
        const targetDisplayName = moverEnemy?.name ?? moverPc!.name;
        const targetAC = moverEnemy ? moverEnemy.ac : getEffectiveAc(moverPc!, state);
        const meleeStr = isMeleeStrAttack(reactorPc, atk.ability);
        const critMin = critThreshold(reactorPc.class, reactorPc.level || 1);
        const publishRoll = (event: CombatEvent) => {
            if (!reactorPc.auto_combat) deps.onPlayerRollResult?.(reactorPc.id, event);
            collector.add(event);
        };

        const modeOptions = { recklessAttacker: false, ranged: false };
        const atkMode = consumeAttackMode(state, reactorPc.id, targetId, modeOptions, false);
        const blessDice = getAttackSaveBonusDice(state, reactorPc.id);
        const attackDice = `${atkMode.mode === 'normal' ? '1d20' : `2d20 (${atkMode.mode})`} ${atk.attackBonus >= 0 ? '+' : ''}${atk.attackBonus}${blessDice ? ` + ${blessDice} (Bless)` : ''}`;
        if (!reactorPc.auto_combat) {
            await requestPlayerRoll(deps, reactorPc, `Opportunity Attack vs ${targetDisplayName}`, attackDice, undefined,
                `${targetDisplayName} is leaving ${reactorPc.name}'s melee reach! Roll your Opportunity Attack.`);
        }
        consumeAttackMode(state, reactorPc.id, targetId, modeOptions);
        const atkRoll = rollD20(atkMode.mode);
        removeCondition(state, reactorPc.id, 'hidden');
        removeCondition(state, reactorPc.id, 'invisible');

        const blessBonus = blessDice ? roll(blessDice).total : 0;
        const totalAtkMod = atk.attackBonus + blessBonus;
        const atkTotal = atkRoll.natural + totalAtkMod;
        const isMiss = atkRoll.natural === 1;
        const natCrit = atkRoll.natural >= critMin;
        const hit = natCrit || (!isMiss && atkTotal >= targetAC);
        const isCrit = natCrit || (hit && atkMode.autoCrit);

        publishRoll({
            type: 'attack', attacker: reactorPc.name, target: targetDisplayName,
            ranged: false, opportunity: true,
            roll: atkRoll.natural, modifier: totalAtkMod, total: atkTotal,
            ...rolledFaces(atkRoll),
            ac: targetAC, hit, crit: isCrit, fumble: isMiss,
        });

        const rolledLine = `${reactorPc.name} makes an Opportunity Attack against ${targetDisplayName} with ${atk.weaponName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalAtkMod}) vs AC ${targetAC}.`;
        if (!hit) {
            collector.add({ type: 'miss', attacker: reactorPc.name, target: targetDisplayName });
            collector.text(`${rolledLine} MISS.`);
            return isCombatantStanding(moverId, characters, combat) && !isIncapacitated(state, moverId);
        }

        const abilityMod = getMod(reactorPc.stats, atk.ability);
        const rageBonus = meleeStr && (state.raging?.includes(reactorPc.id) ?? false) ? rageDamageBonus(reactorPc.level || 1) : 0;
        const damageModifier = abilityMod + atk.damageBonus + rageBonus;
        if (!reactorPc.auto_combat) {
            const damageDice = `${atk.damageDice}${isCrit ? ' (dice total doubled)' : ''} ${damageModifier >= 0 ? '+' : ''}${damageModifier}`;
            await requestPlayerRoll(deps, reactorPc, `Opportunity Attack damage vs ${targetDisplayName}`, damageDice, undefined,
                `${isCrit ? 'Critical hit' : 'Hit'}! ${atkTotal} vs AC ${targetAC}. Roll damage.`);
        }
        const dmgRoll = atk.damageDice === '1'
            ? { total: 1, groups: [], modifier: 0, formula: '1', breakdown: '1' } as RollResult
            : rollWeaponDamage(atk.damageDice, atk.rerollLowDamageDice);
        const rawDamage = Math.max(1, (isCrit ? dmgRoll.total * 2 : dmgRoll.total) + damageModifier);

        if (moverEnemy) {
            const applied = applyEnemyDamage(moverEnemy, rawDamage, atk.damageType, isCrit, state, collector);
            publishRoll({
                type: 'damage', attacker: reactorPc.name, target: targetDisplayName,
                amount: applied.damage, formula: atk.damageDice, hp: moverEnemy.hp, hp_max: moverEnemy.hp_max,
                killed: moverEnemy.hp <= 0, subRolls: buildSubRolls(dmgRoll),
            });
            collector.text(`${rolledLine} ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${applied.damage} damage${applied.note}. ${targetDisplayName} HP: ${moverEnemy.hp}/${moverEnemy.hp_max}.${moverEnemy.hp <= 0 ? ` ${targetDisplayName} is slain!` : ''}`);
            syncNpcFromEnemy(state, moverEnemy, collector);
        } else if (moverPc) {
            const mitigated = applyPcAttackMitigation(moverPc, rawDamage, atk.damageType, false, state);
            const consequences = new CombatEventCollector();
            const res = mitigated.damage > 0 ? damagePC(moverPc, mitigated.damage, isCrit, state, deps, consequences) : { hp: getEffectiveHp(moverPc), died: false };
            publishRoll({
                type: 'damage', attacker: reactorPc.name, target: targetDisplayName,
                amount: mitigated.damage, formula: atk.damageDice, hp: res.hp, hp_max: moverPc.hp_max ?? 0, killed: res.died,
                subRolls: buildSubRolls(dmgRoll),
            });
            collector.text(`${rolledLine} ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${mitigated.damage} damage. ${targetDisplayName} HP: ${res.hp}/${moverPc.hp_max ?? 0}.`);
            collector.append(consequences);
            if (mitigated.damage > 0 && isAlive(moverPc)) {
                await checkConcentration(moverPc, mitigated.damage, state, deps, collector);
            }
        }
        return isCombatantStanding(moverId, characters, combat) && !isIncapacitated(state, moverId);
    }

    return isCombatantStanding(moverId, characters, combat);
}

/**
 * Walk `moverId` step-by-step along `fullPath` (or teleport directly if `opts.teleport`),
 * triggering Opportunity Attacks before leaving any hostile creature's melee reach.
 * Updates `combat.grid.tokens[moverId]` and `combat.movementRemaining` (when `!opts.free`).
 */
export async function resolveCombatMove(
    moverId: string,
    moverName: string,
    moverSide: CombatantSide,
    fullPath: GridCoord[],
    state: GameState,
    characters: CampaignCharacter[],
    deps: CombatDeps,
    collector: CombatEventCollector,
    opts?: { teleport?: boolean; free?: boolean },
): Promise<{ moved: boolean; stoppedByOA: boolean; finalPos: GridCoord; costFt: number; remainingFt: number }> {
    const combat = state.combat!;
    const grid = combat.grid!;
    const token = grid.tokens[moverId];
    const start = fullPath[0] ?? token ?? { x: 0, y: 0 };

    if (fullPath.length <= 1 || !token) {
        return { moved: false, stoppedByOA: false, finalPos: start, costFt: 0, remainingFt: combat.movementRemaining ?? 0 };
    }

    if (opts?.teleport) {
        const dest = fullPath[fullPath.length - 1];
        token.x = dest.x;
        token.y = dest.y;
        const remainingFt = combat.movementRemaining ?? 0;
        collector.add({
            type: 'move', combatantId: moverId, name: moverName,
            path: [start, dest], costFt: 0, remainingFt, teleport: true,
        });
        return { moved: true, stoppedByOA: false, finalPos: dest, costFt: 0, remainingFt };
    }

    let segment: GridCoord[] = [{ ...start }];
    let segmentCost = 0;
    let totalCost = 0;
    let remainingFt = combat.movementRemaining ?? token.speed;
    let stoppedByOA = false;
    let currentPos: GridCoord = { ...start };

    const flushSegment = () => {
        if (segment.length <= 1) return;
        collector.add({
            type: 'move', combatantId: moverId, name: moverName,
            path: segment, costFt: segmentCost, remainingFt,
        });
        segment = [{ ...currentPos }];
        segmentCost = 0;
    };

    for (let i = 1; i < fullPath.length; i++) {
        const from = fullPath[i - 1];
        const to = fullPath[i];
        const { livingIds, sides } = buildLivingCombatantMap(combat, characters);
        const stepCost = stepCostFt(grid, from, to, moverId, moverSide, livingIds, sides, true, false);
        if (!Number.isFinite(stepCost) || (!opts?.free && stepCost > remainingFt)) break;

        // Check Opportunity Attacks before leaving `from`.
        const oaReactors = findOpportunityAttackersForStep(
            grid, from, to, moverId, moverSide, characters, combat, state, livingIds, sides,
            id => canUseReaction(state, id),
        );
        if (oaReactors.length > 0) {
            // Emit movement up to the OA square first so UI plays walk -> OA -> walk!
            flushSegment();
            for (const reactorId of oaReactors) {
                const stillGoing = await resolveOpportunityAttack(reactorId, moverId, state, characters, deps, collector);
                if (!stillGoing) {
                    stoppedByOA = true;
                    break;
                }
            }
            if (stoppedByOA) break;
        }

        // Complete step into `to`
        token.x = to.x;
        token.y = to.y;
        currentPos = { ...to };
        if (!opts?.free) {
            remainingFt = Math.max(0, remainingFt - stepCost);
            combat.movementRemaining = remainingFt;
        }
        totalCost += stepCost;
        segmentCost += stepCost;
        segment.push({ ...to });
    }

    flushSegment();

    if (totalCost > 0) {
        collector.text(`${moverName} moves ${totalCost} ft to ${formatCoord(currentPos)} (${remainingFt} ft movement left).`);
    }
    return { moved: totalCost > 0, stoppedByOA, finalPos: currentPos, costFt: totalCost, remainingFt };
}

/**
 * Smart grid positioning for AI enemies and AI allies:
 * pathfinds to the nearest open tile within `desiredRangeFt` that has line of sight to `targetPos`.
 * If `allowDash` is true and the unit can't reach range in one move, Dashes to close distance.
 */
async function moveAiTowardTarget(
    moverId: string,
    moverName: string,
    moverSide: CombatantSide,
    targetId: string,
    desiredRangeFt: number,
    state: GameState,
    characters: CampaignCharacter[],
    deps: CombatDeps,
    collector: CombatEventCollector,
    allowDash = true,
): Promise<{ inRange: boolean; dashed: boolean; alive: boolean }> {
    const combat = state.combat!;
    const grid = combat.grid;
    if (!grid) return { inRange: true, dashed: false, alive: true };
    const start = grid.tokens[moverId];
    const targetPos = grid.tokens[targetId];
    if (!start || !targetPos) return { inRange: true, dashed: false, alive: true };

    const { livingIds, sides } = buildLivingCombatantMap(combat, characters);
    const hasShotFrom = (pos: GridCoord) =>
        gridDistanceFt(pos, targetPos) <= desiredRangeFt
        && checkLineOfSightAndCover(grid, pos, targetPos, livingIds, [moverId, targetId]).los;

    if (hasShotFrom(start)) {
        return { inRange: true, dashed: false, alive: true };
    }

    const budget = combat.movementRemaining ?? getCombatantSpeed(moverId, characters, combat, state);
    if (budget < 5) return { inRange: false, dashed: false, alive: true };

    // Collect candidate squares within `desiredRangeFt` with LoS to target.
    const radiusSq = Math.min(Math.max(1, Math.floor(desiredRangeFt / 5)), Math.max(grid.width, grid.height));
    let bestPath: { path: GridCoord[]; costFt: number } | null = null;
    for (let y = Math.max(0, targetPos.y - radiusSq); y <= Math.min(grid.height - 1, targetPos.y + radiusSq); y++) {
        for (let x = Math.max(0, targetPos.x - radiusSq); x <= Math.min(grid.width - 1, targetPos.x + radiusSq); x++) {
            const c = { x, y };
            if (!isTileWalkable(tileAt(grid, x, y))) continue;
            if (occupantAt(grid, c, livingIds, moverId)) continue;
            if (!hasShotFrom(c)) continue;
            const p = findGridPath(grid, start, c, moverId, moverSide, livingIds, sides);
            if (p && (!bestPath || p.costFt < bestPath.costFt)) {
                bestPath = p;
            }
        }
    }

    if (!bestPath) return { inRange: false, dashed: false, alive: true };

    if (bestPath.costFt <= budget) {
        const res = await resolveCombatMove(moverId, moverName, moverSide, bestPath.path, state, characters, deps, collector);
        const alive = isCombatantStanding(moverId, characters, combat) && !isIncapacitated(state, moverId);
        return { inRange: alive && hasShotFrom(res.finalPos), dashed: false, alive };
    }

    // Can't reach in normal movement: Dash to close distance if allowed.
    if (allowDash) {
        const extra = addTurnMovement(state, characters, moverId);
        const totalBudget = budget + extra;
        const truncated = truncatePathToBudget(grid, bestPath.path, moverId, moverSide, totalBudget, livingIds, sides);
        collector.text(`${moverName} takes the Dash action to close the distance!`);
        const res = await resolveCombatMove(moverId, moverName, moverSide, truncated.path, state, characters, deps, collector);
        const alive = isCombatantStanding(moverId, characters, combat) && !isIncapacitated(state, moverId);
        return { inRange: false, dashed: true, alive: alive && !res.stoppedByOA };
    }

    const truncated = truncatePathToBudget(grid, bestPath.path, moverId, moverSide, budget, livingIds, sides);
    const res = await resolveCombatMove(moverId, moverName, moverSide, truncated.path, state, characters, deps, collector);
    const alive = isCombatantStanding(moverId, characters, combat) && !isIncapacitated(state, moverId);
    return { inRange: alive && hasShotFrom(res.finalPos), dashed: false, alive };
}

/** Run one enemy turn: start-of-turn auras/regen, condition checks, brain/Multiattack, and end-of-turn saves. */
async function resolveNpcTurn(
    enemy: Enemy, characters: CampaignCharacter[], state: GameState, deps: CombatDeps, collector: CombatEventCollector,
): Promise<void> {
    const combat = state.combat!;
    const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;

    // 1. Spirit Guardians / hostile start-of-turn auras
    applyStartOfEnemyTurnAuras(enemy, characters, state, collector);
    if (enemy.hp <= 0) return;

    // 2. Troll Regeneration at start of turn
    if (monster?.special_abilities?.some(a => a.name.toLowerCase() === 'regeneration')) {
        const suppressed = combat.regenSuppressed?.includes(enemy.id) ?? false;
        if (suppressed) {
            combat.regenSuppressed = combat.regenSuppressed!.filter(id => id !== enemy.id);
            collector.text(`${enemy.name}'s Regeneration is suppressed this turn!`);
        } else if (enemy.hp < enemy.hp_max) {
            const healed = Math.min(10, enemy.hp_max - enemy.hp);
            enemy.hp += healed;
            collector.add({ type: 'heal', caster: enemy.name, target: enemy.name, amount: healed, formula: '10', hp: enemy.hp, hp_max: enemy.hp_max });
            collector.text(`${enemy.name} regenerates ${healed} HP (${enemy.hp}/${enemy.hp_max}).`);
        }
    }

    // 3. Incapacitated / Turned / Commanded skip their attack
    if (isIncapacitated(state, enemy.id)) {
        const conds = getConditions(state, enemy.id).map(c => c.condition).join(', ');
        collector.text(`${enemy.name} is ${conds} and cannot act!`);
        await resolveEndOfTurnConditions(enemy.id, enemy.name, undefined, enemy, state, deps, collector);
        return;
    }
    if (hasCondition(state, enemy.id, 'turned')) {
        collector.text(`${enemy.name} is turned and flees in terror, unable to attack!`);
        await resolveEndOfTurnConditions(enemy.id, enemy.name, undefined, enemy, state, deps, collector);
        return;
    }
    const commandEff = getActiveEffects(state, enemy.id).find(e => e.spell === 'command');
    if (commandEff) {
        collector.text(`${enemy.name} obeys the Command (${commandEff.detail ?? 'Halt'}) and forfeits its turn!`);
        await resolveEndOfTurnConditions(enemy.id, enemy.name, undefined, enemy, state, deps, collector);
        return;
    }

    const livingPCs = characters.filter(isAlive);
    if (livingPCs.length === 0) {
        collector.text(`${enemy.name} has no targets.`);
        return;
    }

    const allyEnemies = combat.enemies.filter(e => e.hp > 0 && e.id !== enemy.id);

    let decision: NpcDecision | null = null;
    if (deps.npcBrain) {
        try {
            decision = await deps.npcBrain.decideEnemyAction({ enemy, monster, livingPCs, allyEnemies, round: combat.round });
        } catch (err) {
            console.warn(`[npc] brain failed for ${enemy.name}, using fallback:`, err);
        }
    }
    debug(`[npc] ${enemy.name} decision: ${decision ? JSON.stringify(decision) : 'fallback'}`);

    if (!decision || decision.action === 'attack') {
        const pickTarget = (): CampaignCharacter | undefined => {
            const aliveNow = characters.filter(isAlive);
            if (aliveNow.length === 0) return undefined;
            if (decision?.target) {
                const q = decision.target.toLowerCase();
                const found = aliveNow.find(c => c.name.toLowerCase().includes(q));
                if (found) return found;
            }
            // On a tactical grid, default to the nearest living PC so enemies move smartly.
            if (combat.grid?.tokens[enemy.id]) {
                const myPos = combat.grid.tokens[enemy.id];
                const sorted = aliveNow.slice().sort((a, b) => {
                    const pa = combat.grid!.tokens[a.id];
                    const pb = combat.grid!.tokens[b.id];
                    if (!pa || !pb) return 0;
                    return gridDistanceFt(myPos, pa) - gridDistanceFt(myPos, pb);
                });
                return sorted[0];
            }
            return pickNpcTarget(aliveNow);
        };

        const gridAttackOpts = (target: CampaignCharacter, act?: SrdMonsterAction) => {
            if (!combat.grid) return undefined;
            const myPos = combat.grid.tokens[enemy.id];
            const tPos = combat.grid.tokens[target.id];
            if (!myPos || !tPos) return undefined;
            const { livingIds, sides } = buildLivingCombatantMap(combat, characters);
            const los = checkLineOfSightAndCover(combat.grid, myPos, tPos, livingIds, [enemy.id, target.id]);
            const range = getMonsterActionRange(act);
            const dist = gridDistanceFt(myPos, tPos);
            const rangedDis = range.isRanged && (
                dist > range.normalFt || hasHostileWithin5Ft(combat.grid, enemy.id, 'npc', livingIds, sides, state)
            );
            return { cover: los.cover, coverBonus: los.coverBonus, extraDisadvantage: rangedDis };
        };

        const hasCustomAttack = !!enemy.npcId && !!monster?.actions?.[0]
            && (enemy.attack_bonus !== monster.actions[0].attack_bonus || enemy.damage !== monster.actions[0].damage_dice);

        // Multiattack when monster has it and brain didn't request a single non-multiattack action
        const useMultiattack = !hasCustomAttack && !!monster?.multiattack
            && (!decision?.actionName || decision.actionName.toLowerCase() === 'multiattack');

        if (useMultiattack && monster?.multiattack) {
            const sequence: SrdMonsterAction[] = [];
            for (const step of monster.multiattack.attacks) {
                const act = monster.actions.find(a => a.name.toLowerCase() === step.action.toLowerCase()) ?? monster.actions[0];
                if (!act) continue;
                for (let i = 0; i < (step.count ?? 1); i++) sequence.push(act);
            }
            const firstTarget = pickTarget();
            let canStrike = true;
            if (firstTarget && combat.grid && sequence[0]) {
                const desiredRange = getMonsterActionRange(sequence[0]).normalFt;
                const moveRes = await moveAiTowardTarget(enemy.id, enemy.name, 'npc', firstTarget.id, desiredRange, state, characters, deps, collector, true);
                canStrike = moveRes.alive && moveRes.inRange && !moveRes.dashed;
            }
            if (canStrike) {
                if (sequence.length > 1) {
                    collector.text(`${enemy.name} uses Multiattack (${sequence.map(a => a.name).join(' + ')})!`);
                }
                for (const act of sequence) {
                    const target = pickTarget();
                    if (!target) break;
                    if (combat.grid) {
                        const desiredRange = getMonsterActionRange(act).normalFt;
                        const moveRes = await moveAiTowardTarget(enemy.id, enemy.name, 'npc', target.id, desiredRange, state, characters, deps, collector, false);
                        if (!moveRes.alive || !moveRes.inRange) break;
                    }
                    await resolveNpcAttack(enemy, target, act, state, deps, collector, gridAttackOpts(target, act));
                }
            }
        } else {
            const target = pickTarget();
            if (target) {
                let chosenAction: SrdMonsterAction | undefined;
                if (!hasCustomAttack) {
                    if (decision?.actionName && monster) {
                        const wanted = decision.actionName.toLowerCase();
                        chosenAction = monster.actions.find(a => a.name.toLowerCase() === wanted);
                    }
                    if (!chosenAction && monster?.actions?.length) chosenAction = monster.actions[0];
                }
                let canStrike = true;
                if (combat.grid) {
                    const desiredRange = getMonsterActionRange(chosenAction).normalFt;
                    const moveRes = await moveAiTowardTarget(enemy.id, enemy.name, 'npc', target.id, desiredRange, state, characters, deps, collector, true);
                    canStrike = moveRes.alive && moveRes.inRange && !moveRes.dashed;
                }
                if (canStrike) {
                    await resolveNpcAttack(enemy, target, chosenAction, state, deps, collector, gridAttackOpts(target, chosenAction));
                }
            }
        }
    } else if (decision.action === 'dodge') {
        markDodging(state, enemy.id);
        collector.text(`${enemy.name} takes the Dodge action. Attacks against ${enemy.name} have disadvantage until next turn.`);
    } else if (decision.action === 'disengage') {
        markDisengaged(state, enemy.id);
        collector.text(`${enemy.name} disengages and retreats.`);
        if (combat.grid) {
            const { livingIds, sides, names } = buildLivingCombatantMap(combat, characters);
            const budget = combat.movementRemaining ?? getCombatantSpeed(enemy.id, characters, combat, state);
            const intent = resolveMoveIntent(combat.grid, enemy.id, 'npc', 'away', budget, livingIds, sides, names);
            if (intent.goal && combat.grid.tokens[enemy.id]) {
                const path = findGridPath(combat.grid, combat.grid.tokens[enemy.id], intent.goal, enemy.id, 'npc', livingIds, sides);
                if (path && path.path.length > 1) {
                    const truncated = truncatePathToBudget(combat.grid, path.path, enemy.id, 'npc', budget, livingIds, sides);
                    await resolveCombatMove(enemy.id, enemy.name, 'npc', truncated.path, state, characters, deps, collector);
                }
            }
        }
    } else if (decision.action === 'dash') {
        addTurnMovement(state, characters, enemy.id);
        collector.text(`${enemy.name} dashes.`);
    } else if (decision.action === 'skip') {
        collector.text(`${enemy.name} does nothing.`);
    }

    await resolveEndOfTurnConditions(enemy.id, enemy.name, undefined, enemy, state, deps, collector);
}

/** Run one AI-controlled ally turn: ask the brain, fall back to a weapon attack. */
async function resolveAllyTurn(
    char: CampaignCharacter, state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
): Promise<void> {
    if (isIncapacitated(state, char.id)) {
        const conds = getConditions(state, char.id).map(c => c.condition).join(', ');
        collector.text(`${char.name} is ${conds} and cannot act!`);
        await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
        return;
    }

    const combat = state.combat!;
    const livingEnemies = combat.enemies.filter(e => e.hp > 0);
    if (livingEnemies.length === 0) {
        collector.text(`${char.name} has no targets.`);
        return;
    }

    let decision: NpcDecision | null = null;
    if (deps.npcBrain) {
        try {
            const allyPCs = characters.filter(c => c.id !== char.id && isAlive(c));
            decision = await deps.npcBrain.decideAllyAction({ character: char, livingEnemies, allyPCs, round: combat.round });
        } catch (err) {
            console.warn(`[npc] brain failed for ally ${char.name}, using fallback:`, err);
        }
    }
    debug(`[npc] ${char.name} (ally) decision: ${decision ? JSON.stringify(decision) : 'fallback'}`);

    const speechEnabled = allyCombatSpeechAllowed(effectiveAllyChattiness(state));
    const emitSpeech = (text: string | undefined, tone?: string) => {
        if (!speechEnabled || !char.auto_combat || !text) return;
        collector.add({ type: 'ally_speech', characterId: char.id, name: char.name, text, ...(tone ? { tone } : {}) });
        collector.text(`${char.name} says: "${text}"`);
    };
    const fallbackSpeech = (line: string) => (deps.npcBrain ? line : undefined);

    // A spell that can't go off (no slot, no such target) falls through to an attack.
    let fellThroughFromCast = false;
    if (decision?.action === 'cast' && decision.spell) {
        const spell = findSpellByName(decision.spell);
        const spellTarget = decision.target?.trim()
            || (spell?.damage && !spell.area_of_effect ? pickAllyTarget(livingEnemies).name : undefined);
        const sub = new CombatEventCollector();
        if (await resolveCast(char, decision.spell, spellTarget, state, characters, deps, sub)) {
            const spellName = spell?.name ?? decision.spell;
            const defaultLine = spellTarget
                ? `I'm casting ${spellName} on ${spellTarget}!`
                : `I'm casting ${spellName}!`;
            emitSpeech(decision.speech ?? fallbackSpeech(defaultLine), decision.tone);
            collector.append(sub);
            await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
            return;
        }
        fellThroughFromCast = true;
    }
    if (decision?.action === 'dodge') {
        emitSpeech(decision.speech ?? fallbackSpeech("I'm taking the Dodge action!"), decision.tone);
        markDodging(state, char.id);
        collector.text(`${char.name} takes the Dodge action. Attacks against ${char.name} have disadvantage until next turn.`);
        await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
        return;
    }
    if (decision?.action === 'disengage') {
        emitSpeech(decision.speech ?? fallbackSpeech("I'm disengaging and falling back!"), decision.tone);
        collector.text(`${char.name} disengages and retreats.`);
        await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
        return;
    }
    if (decision?.action === 'skip') {
        emitSpeech(decision.speech, decision.tone);
        collector.text(`${char.name} holds their action.`);
        await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
        return;
    }

    // Attack (default / fallback, with Extra Attack support)
    let target = pickAllyTarget(livingEnemies);
    if (combat.grid?.tokens[char.id]) {
        const myPos = combat.grid.tokens[char.id];
        const sorted = livingEnemies.slice().sort((a, b) => {
            const pa = combat.grid!.tokens[a.id];
            const pb = combat.grid!.tokens[b.id];
            if (!pa || !pb) return 0;
            return gridDistanceFt(myPos, pa) - gridDistanceFt(myPos, pb);
        });
        if (sorted[0]) target = sorted[0];
    }
    if (decision?.target && !fellThroughFromCast) {
        const q = decision.target.toLowerCase();
        const found = livingEnemies.find(e => e.name.toLowerCase().includes(q));
        if (found) target = found;
    }

    const atk = getAttackDetails(char);
    const attackSpeech = !fellThroughFromCast ? decision?.speech : undefined;
    const defaultAttackLine = atk.weaponName && atk.weaponName !== 'Unarmed Strike'
        ? `I attack ${target.name} with my ${atk.weaponName}!`
        : `I'll take a swing at ${target.name}!`;
    emitSpeech(attackSpeech ?? fallbackSpeech(defaultAttackLine), !fellThroughFromCast ? decision?.tone : undefined);

    // Move into weapon range on a tactical grid before attacking.
    if (combat.grid) {
        const wRange = getCharacterWeaponRange(char);
        const desiredRange = wRange.isRanged ? wRange.normalFt : wRange.reachFt;
        const moveRes = await moveAiTowardTarget(char.id, char.name, 'ally', target.id, desiredRange, state, characters, deps, collector, true);
        if (!moveRes.alive || !moveRes.inRange || moveRes.dashed) {
            await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
            return;
        }
    }

    const numAttacks = extraAttacksCount(char.class, char.level || 1);
    const meleeStr = isMeleeStrAttack(char, atk.ability);
    const critMin = critThreshold(char.class, char.level || 1);

    for (let swing = 0; swing < numAttacks; swing++) {
        if (target.hp <= 0) {
            const nextLiving = combat.enemies.filter(e => e.hp > 0);
            if (nextLiving.length === 0) break;
            target = pickAllyTarget(nextLiving);
            if (combat.grid) {
                const wRange = getCharacterWeaponRange(char);
                const moveRes = await moveAiTowardTarget(char.id, char.name, 'ally', target.id, wRange.isRanged ? wRange.normalFt : wRange.reachFt, state, characters, deps, collector, false);
                if (!moveRes.alive || !moveRes.inRange) break;
            }
        }
        let coverBonus = 0;
        let cover: CoverLevel = 'none';
        let rangedDis = false;
        if (combat.grid && combat.grid.tokens[char.id] && combat.grid.tokens[target.id]) {
            const { livingIds, sides } = buildLivingCombatantMap(combat, characters);
            const los = checkLineOfSightAndCover(combat.grid, combat.grid.tokens[char.id], combat.grid.tokens[target.id], livingIds, [char.id, target.id]);
            cover = los.cover;
            coverBonus = los.coverBonus;
            if (atk.ranged) {
                const wRange = getCharacterWeaponRange(char);
                const dist = gridDistanceFt(combat.grid.tokens[char.id], combat.grid.tokens[target.id]);
                rangedDis = dist > wRange.normalFt || hasHostileWithin5Ft(combat.grid, char.id, 'ally', livingIds, sides, state);
            }
        }
        const effectiveAc = target.ac + coverBonus;
        const atkMode = consumeAttackMode(state, char.id, target.id, { recklessAttacker: meleeStr, ranged: atk.ranged, extraDisadvantage: rangedDis });
        const atkRoll = rollD20(atkMode.mode);
        removeCondition(state, char.id, 'hidden');
        removeCondition(state, char.id, 'invisible');

        const blessDice = getAttackSaveBonusDice(state, char.id);
        const blessBonus = blessDice ? roll(blessDice).total : 0;
        const totalMod = atk.attackBonus + blessBonus;
        const atkTotal = atkRoll.natural + totalMod;
        const isMiss = atkRoll.natural === 1;
        const natCrit = atkRoll.natural >= critMin;
        const hit = natCrit || (!isMiss && atkTotal >= effectiveAc);
        const isCrit = natCrit || (hit && atkMode.autoCrit);

        collector.add({
            type: 'attack', attacker: char.name, target: target.name,
            ranged: atk.ranged,
            ...(cover !== 'none' ? { cover } : {}),
            roll: atkRoll.natural, modifier: totalMod, total: atkTotal,
            ...rolledFaces(atkRoll),
            ac: effectiveAc, hit, fumble: isMiss, crit: isCrit,
        });

        if (!hit) {
            collector.add({ type: 'miss', attacker: char.name, target: target.name });
            collector.text(`${char.name} attacks ${target.name} with ${atk.weaponName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalMod}) vs AC ${target.ac}. MISS.`);
            continue;
        }

        const abilityMod = getMod(char.stats, atk.ability);
        const dmgRoll = rollWeaponDamage(atk.damageDice, atk.rerollLowDamageDice);
        const rageBonus = meleeStr && (state.raging?.includes(char.id) ?? false) ? rageDamageBonus(char.level || 1) : 0;
        let sneakDmg = 0;
        let sneakDiceStr = '';
        const subRolls = [...(buildSubRolls(dmgRoll) ?? [])];
        if (
            (char.class ?? '').toLowerCase() === 'rogue'
            && isSneakAttackWeapon(char)
            && !(state.combat?.sneakAttackUsed)
            && (atkRoll.mode === 'advantage' || (atkRoll.mode !== 'disadvantage' && hasConsciousAlly(characters, char.id)))
        ) {
            sneakDiceStr = `${sneakAttackDice(char.level || 1)}d6`;
            const saRoll = roll(sneakDiceStr);
            sneakDmg = isCrit ? saRoll.total * 2 : saRoll.total;
            if (state.combat?.active) state.combat.sneakAttackUsed = true;
            const saSubs = buildSubRolls(saRoll);
            if (saSubs) subRolls.push(...saSubs);
        }

        const rawDamage = Math.max(1, (isCrit ? dmgRoll.total * 2 : dmgRoll.total) + abilityMod + atk.damageBonus + rageBonus + sneakDmg);
        const applied = applyEnemyDamage(target, rawDamage, atk.damageType, isCrit, state, collector);

        const extras: string[] = [];
        if (atk.fightingStyleNote && atk.damageBonus > 0) extras.push(atk.fightingStyleNote);
        if (rageBonus > 0) extras.push(`+${rageBonus} Rage`);
        if (sneakDmg > 0) extras.push(`+${sneakDmg} Sneak Attack (${sneakDiceStr})`);
        const extraNote = extras.length ? ` (${extras.join(', ')})` : '';

        collector.add({
            type: 'damage', attacker: char.name, target: target.name,
            amount: applied.damage, formula: sneakDiceStr ? `${atk.damageDice}+${sneakDiceStr}` : atk.damageDice,
            hp: target.hp, hp_max: target.hp_max, killed: target.hp <= 0,
            subRolls: subRolls.length ? subRolls : undefined,
        });
        collector.text(`${char.name} attacks ${target.name} with ${atk.weaponName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalMod}) vs AC ${target.ac}. ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${applied.damage} damage${extraNote}${applied.note}. ${target.name} HP: ${target.hp}/${target.hp_max}.${target.hp <= 0 ? ` ${target.name} is slain!` : ''}`);
        syncNpcFromEnemy(state, target, collector);
    }

    await resolveEndOfTurnConditions(char.id, char.name, char, undefined, state, deps, collector);
}

// ── Turn flow ────────────────────────────────────────────────────────

/** Standard 5e CR → XP table (CR 0 through CR 30) for enemies without an SRD entry. */
export const CR_TO_XP: Record<number, number> = {
    0: 10, 0.125: 25, 0.25: 50, 0.5: 100,
    1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800,
    6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900,
    11: 7200, 12: 8400, 13: 10000, 14: 11500, 15: 13000,
    16: 15000, 17: 18000, 18: 20000, 19: 22000, 20: 25000,
    21: 33000, 22: 41000, 23: 50000, 24: 62000, 25: 75000,
    26: 90000, 27: 105000, 28: 120000, 29: 135000, 30: 155000,
};

function enemyXp(e: Enemy): number {
    const monster = e.srd_index ? getMonster(e.srd_index) : undefined;
    if (monster?.xp != null) return monster.xp;
    return CR_TO_XP[e.cr] ?? Math.floor(e.cr * 200);
}

/** Initiative modifier for an enemy: SRD DEX mod when linked, else attack_bonus/2 fallback. */
function enemyInitiativeMod(e: Enemy): number {
    const monster = e.srd_index ? getMonster(e.srd_index) : undefined;
    if (monster) return abilityModifier(monster.dex);
    return Math.floor(e.attack_bonus / 2);
}

/** End combat if all enemies are down (victory) or all player-controlled PCs are down (TPK). */
function checkCombatEnd(combat: CombatState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector): boolean {
    if (combat.enemies.every(e => e.hp <= 0)) {
        const totalXP = combat.enemies.reduce((sum, e) => sum + enemyXp(e), 0);
        const livingPCs = characters.filter(isAlive);
        const xpEach = livingPCs.length > 0 ? Math.floor(totalXP / livingPCs.length) : 0;
        const levelUps: string[] = [];
        if (xpEach > 0) {
            for (const c of livingPCs) {
                const newXp = deps.db.addXp(c.id, xpEach);
                c.xp = newXp ?? ((c.xp ?? 0) + xpEach);
                deps.onCharacterUpdated?.(c.id);
                const nextThreshold = xpForNextLevel(c.level || 1);
                if (nextThreshold != null && c.xp >= nextThreshold) {
                    levelUps.push(`${c.name} (${c.xp}/${nextThreshold} XP — ready for level ${(c.level || 1) + 1}!)`);
                }
            }
        }
        collector.add({ type: 'combat_end', reason: 'victory', xp_total: totalXP, xp_each: xpEach, survivors: livingPCs.length });
        collector.text(`All enemies defeated! Total XP: ${totalXP} (${xpEach} each for ${livingPCs.length} surviving character${livingPCs.length !== 1 ? 's' : ''}).`);
        if (levelUps.length) collector.text(`Level up ready: ${levelUps.join(', ')}`);
        return true;
    }

    // TPK: only player-controlled PCs count (living AI allies don't save you)
    const humanPCs = characters.filter(c => !c.auto_combat);
    if (humanPCs.length > 0 && humanPCs.every(c => c.hp_current != null && c.hp_current <= 0)) {
        collector.add({ type: 'combat_end', reason: 'tpk' });
        collector.text('Total Party Kill! All characters have fallen.');
        return true;
    }

    return false;
}

/**
 * Combat is over. The scene keeps only the enemies still standing, with their
 * wounds, so the slain don't linger as "present" (or come back at full HP in
 * the next fight).
 */
function finishCombat(state: GameState, characters: CampaignCharacter[] = []): void {
    const combat = state.combat!;
    for (const enemy of combat.enemies) syncNpcFromEnemy(state, enemy);
    combat.active = false;
    delete state.raging;
    cleanupCombatTransientState(state, new Set(characters.map(c => c.id)));
    state.enemies = combat.enemies.filter(e => e.hp > 0).map(e => ({ ...e }));
}

/**
 * Player characters in this fight whose player isn't here (`playerAway`). The
 * engine plays their turns the way it plays an AI ally's, so one absent player
 * doesn't stall everyone. Only while someone else is here: if every player
 * character's player is away, nobody is on autopilot and combat waits as usual.
 */
export function autopilotIds(combat: CombatState, characters: CampaignCharacter[], playerAway?: (characterId: string) => boolean): Set<string> {
    if (!playerAway) return new Set();
    const pcs = combat.initiative
        .filter(e => e.type === 'pc')
        .map(e => characters.find(c => c.id === e.id))
        .filter((c): c is CampaignCharacter => c !== undefined && !isDead(c));
    const away = pcs.filter(c => playerAway(c.id));
    return away.length < pcs.length ? new Set(away.map(c => c.id)) : new Set();
}

/** A player character whose player isn't here takes their turn as an AI ally would. */
async function runAutopilotTurn(char: CampaignCharacter, state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector): Promise<void> {
    collector.text(`${char.name}'s player isn't here, so ${char.name} fights on autopilot.`);
    await resolveAllyTurn(char, state, characters, deps, collector);
}

/** Run NPC/ally/dying/autopilot/incapacitated turns until it's an active PC's turn or combat ends. */
async function runNpcTurns(state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector): Promise<void> {
    const combat = state.combat!;
    debug(`[npc] runNpcTurns round=${combat.round} turn=${combat.currentTurn}`);
    const autopilot = autopilotIds(combat, characters, deps.playerAway);

    while (true) {
        const current = combat.initiative[combat.currentTurn];
        if (!current) break;
        // Start of this combatant's turn: previous-round Dodge/Reaction/Shield expire.
        clearTurnFlags(state, current.id, characters);

        // Dying/dead/incapacitated PCs are auto-resolved, not prompted. Only stop for an ACTIVE PC whose player is here.
        if (current.type === 'pc') {
            const pcChar = characters.find(c => c.id === current.id);
            if (!pcChar) break;
            if (isDead(pcChar)) {
                collector.text(`${current.name} is dead. Skipping turn.`);
            } else if ((pcChar.hp_current ?? pcChar.hp_max ?? 1) <= 0) {
                await runDyingTurn(pcChar, state, deps, collector);
                if (isAlive(pcChar)) {
                    // A natural 20 wakes them at 1 HP, and they take this turn.
                    if (!autopilot.has(pcChar.id)) break;
                    await runAutopilotTurn(pcChar, state, characters, deps, collector);
                }
            } else if (isIncapacitated(state, pcChar.id)) {
                const conds = getConditions(state, pcChar.id).map(c => c.condition).join(', ');
                collector.text(`${pcChar.name} is ${conds} and cannot act this turn.`);
                await resolveEndOfTurnConditions(pcChar.id, pcChar.name, pcChar, undefined, state, deps, collector);
            } else if (autopilot.has(pcChar.id)) {
                await runAutopilotTurn(pcChar, state, characters, deps, collector);
            } else {
                break; // active PC — wait for input
            }
        }

        if (current.type === 'npc') {
            const enemy = combat.enemies.find(e => e.id === current.id);
            if (enemy && enemy.hp > 0) {
                await resolveNpcTurn(enemy, characters, state, deps, collector);
            } else if (enemy) {
                collector.text(`${current.name} is dead. Skipping turn.`);
            }
        } else if (current.type === 'ally') {
            const allyChar = characters.find(c => c.id === current.id);
            if (allyChar && isAlive(allyChar)) {
                await resolveAllyTurn(allyChar, state, characters, deps, collector);
            } else if (allyChar && isDead(allyChar)) {
                collector.text(`${current.name} is dead. Skipping turn.`);
            } else if (allyChar) {
                await runDyingTurn(allyChar, state, deps, collector); // AI allies roll death saves too
                if (isAlive(allyChar)) await resolveAllyTurn(allyChar, state, characters, deps, collector);
            }
        }

        if (checkCombatEnd(combat, characters, deps, collector)) {
            finishCombat(state, characters);
            return;
        }

        combat.currentTurn = (combat.currentTurn + 1) % combat.initiative.length;
        if (combat.currentTurn === 0) {
            combat.round++;
            collector.add({ type: 'round', number: combat.round });
            collector.text(`--- Round ${combat.round} ---`);
        }
    }
}

/** Make sure every PC has hp_max and hp_current set before combat. */
function initPartyHp(characters: CampaignCharacter[], deps: CombatDeps): void {
    for (const c of characters) {
        const maxHp = getEffectiveHpMax(c);
        if (c.hp_max == null) {
            deps.db.updateCharacter(c.id, { hp_max: maxHp });
            c.hp_max = maxHp;
            deps.onCharacterUpdated?.(c.id);
        }
        if (c.hp_current == null) {
            deps.db.setHpCurrent(c.id, maxHp);
            c.hp_current = maxHp;
        }
    }
}

/** Roll initiative for the party and the given enemies, sorted highest first. */
async function rollInitiative(characters: CampaignCharacter[], enemies: Enemy[], deps: CombatDeps, opening: CombatEvent[]): Promise<{ order: CombatantEntry[]; entries: InitiativeEntry[] }> {
    const participants: InitiativeRequest['participants'] = [
        ...characters.map(c => ({ id: c.id, name: c.name, characterType: c.auto_combat ? 'ally' as const : 'pc' as const, modifier: getMod(c.stats, 'dex') })),
        ...enemies.map(e => ({ id: e.id, name: e.name, characterType: 'npc' as const, modifier: enemyInitiativeMod(e) })),
    ];
    const rolls = new Map<string, InitiativeEntry>();
    const rollOnce = (id: string): InitiativeEntry => {
        const existing = rolls.get(id);
        if (existing) return { ...existing };
        const participant = participants.find(p => p.id === id);
        if (!participant) throw new Error('That character is not rolling initiative.');
        const { name, characterType, modifier } = participant;
        const natural = roll('1d20').total;
        const entry = { name, characterType, roll: natural, modifier, total: natural + modifier };
        rolls.set(id, entry);
        return { ...entry };
    };
    await deps.onInitiative?.({ participants: structuredClone(participants), opening: structuredClone(opening), roll: rollOnce });
    // Ungated hosts (including MCP) roll everyone immediately.
    const entries = participants.map(p => rollOnce(p.id));
    const order: CombatantEntry[] = participants.map((p, i) => ({ id: p.id, name: p.name, type: p.characterType, initiative: entries[i].total }));

    // Highest first; ties go PCs > allies > enemies.
    const typePriority = { pc: 0, ally: 1, npc: 2 };
    order.sort((a, b) => b.initiative !== a.initiative ? b.initiative - a.initiative : typePriority[a.type] - typePriority[b.type]);
    entries.sort((a, b) => b.total !== a.total ? b.total - a.total : typePriority[a.characterType] - typePriority[b.characterType]);
    return { order, entries };
}

/**
 * Begin combat against the given enemies: roll initiative, emit the opening
 * events, initialize any 2D tactical grid for the current location, and run
 * automatic turns up to the first PC who can act. Mutates `state`.
 */
export async function beginCombat(
    state: GameState, characters: CampaignCharacter[], enemies: Enemy[],
    deps: CombatDeps, collector: CombatEventCollector,
    opener?: { attackerId: string; targetId: string; melee: boolean },
): Promise<void> {
    const combatEnemies = enemies.map(e => ({ ...e }));
    initPartyHp(characters, deps);

    const gridTemplate = currentLocationGridTemplate(state);
    const grid = gridTemplate ? initBattleGrid(gridTemplate, characters, combatEnemies, state, opener) : undefined;

    const partyStatus: CombatEvent = {
        type: 'party_status',
        members: characters.map(c => ({ name: c.name, hp: getEffectiveHp(c), hp_max: getEffectiveHpMax(c), ac: getEffectiveAc(c, state) })),
    };
    const enemyStatus: CombatEvent = {
        type: 'enemy_status',
        enemies: combatEnemies.map(e => ({ name: e.name, hp: e.hp, hp_max: e.hp_max, ac: e.ac })),
    };
    const gridTokens: GridInitToken[] = grid
        ? [
            ...characters.filter(c => grid.tokens[c.id]).map(c => ({
                id: c.id, name: c.name, side: c.auto_combat ? 'ally' as const : 'pc' as const,
                x: grid.tokens[c.id].x, y: grid.tokens[c.id].y, speed: grid.tokens[c.id].speed,
            })),
            ...combatEnemies.filter(e => grid.tokens[e.id]).map(e => ({
                id: e.id, name: e.name, side: 'npc' as const,
                x: grid.tokens[e.id].x, y: grid.tokens[e.id].y, speed: grid.tokens[e.id].speed,
            })),
        ]
        : [];
    const gridInitEvent: CombatEvent | undefined = grid
        ? {
            type: 'grid_init',
            width: grid.width,
            height: grid.height,
            rows: [...grid.rows],
            theme: grid.theme,
            ...(grid.background ? { background: grid.background } : {}),
            landmarks: grid.landmarks.map(l => ({ ...l })),
            tokens: gridTokens,
        }
        : undefined;

    const openingEvents: CombatEvent[] = [{ type: 'combat_start', round: 1 }];
    if (gridInitEvent) openingEvents.push(gridInitEvent);
    openingEvents.push(partyStatus, enemyStatus);

    const { order, entries } = await rollInitiative(characters, combatEnemies, deps, openingEvents);
    state.combat = {
        active: true, round: 1, initiative: order, currentTurn: 0, enemies: combatEnemies, log: [],
        ...(grid ? { grid } : {}),
    };

    collector.add({ type: 'combat_start', round: 1 });
    collector.text('COMBAT BEGINS! Round 1.');
    if (gridInitEvent) collector.add(gridInitEvent);
    collector.add({ type: 'initiative', entries });
    collector.add(partyStatus);
    collector.add(enemyStatus);

    // Stops at the first PC who can act. Enemies, allies, and dying or dead PCs
    // who win initiative resolve here (a dying PC first in line would otherwise
    // hold up combat: they can't act, and no one else can go).
    await runNpcTurns(state, characters, deps, collector);
}

/**
 * Auto-start combat with every enemy in the scene (used when the party attacks
 * out of combat, or walks into an aggro encounter). Saves the game state.
 */
export async function autoStartCombat(
    state: GameState, characters: CampaignCharacter[], campaignId: string,
    deps: CombatDeps, collector: CombatEventCollector,
    opener?: { attackerId: string; targetId: string; melee: boolean },
): Promise<void> {
    await beginCombat(state, characters, state.enemies, deps, collector, opener);
    deps.db.saveGameState(campaignId, state);
}

/**
 * Shared turn advancement for any player action that consumes a combat turn
 * (unit_action, use_consumable, stabilize, Action-cost class features, end_turn).
 * If the actor has Action Surge queued (and `forceEnd` is not set), consumes it
 * and keeps their turn (returning `'surged'`).
 * Otherwise runs end-of-turn saves/expirations, advances initiative, checks
 * for combat end, runs NPC turns up to the next PC, and prompts them.
 */
export async function advancePlayerTurn(
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
    opts?: { forceEnd?: boolean },
): Promise<'advanced' | 'surged'> {
    const combat = state.combat;
    if (!combat?.active) return 'advanced';

    if (checkCombatEnd(combat, characters, deps, collector)) {
        finishCombat(state, characters);
        return 'advanced';
    }

    const current = combat.initiative[combat.currentTurn];
    if (!opts?.forceEnd && current && combat.actionSurged?.includes(current.id)) {
        combat.actionSurged = combat.actionSurged.filter(id => id !== current.id);
        combat.actionUsed = false;
        collector.add({ type: 'turn_prompt', name: current.name, characterType: current.type });
        collector.text(`Action Surge: ${current.name} gets another Action this turn!`);
        return 'surged';
    }

    if (current) {
        const pcChar = characters.find(c => c.id === current.id);
        await resolveEndOfTurnConditions(current.id, current.name, pcChar, undefined, state, deps, collector);
    }

    combat.currentTurn = (combat.currentTurn + 1) % combat.initiative.length;
    if (combat.currentTurn === 0) {
        combat.round++;
        collector.add({ type: 'round', number: combat.round });
        collector.text(`--- Round ${combat.round} ---`);
    }

    await runNpcTurns(state, characters, deps, collector);

    if (combat.active) {
        const next = combat.initiative[combat.currentTurn];
        collector.add({ type: 'turn_prompt', name: next.name, characterType: next.type });
        collector.text(`${next.name}'s turn. What do you do?`);
    }
    return 'advanced';
}

/**
 * Turn-completion gate used by player actions & movement in combat.
 * - Without a tactical grid: main actions advance immediately (legacy theater-of-the-mind).
 * - With a tactical grid: a player's turn stays open while they still have EITHER their
 *   Action OR ≥5 ft of movement remaining; once both are expended, the turn advances automatically!
 */
export async function maybeFinishGridTurn(
    state: GameState,
    characters: CampaignCharacter[],
    deps: CombatDeps,
    collector: CombatEventCollector,
    opts: { spentAction?: boolean } = {},
): Promise<'advanced' | 'surged' | 'open'> {
    const combat = state.combat;
    if (!combat?.active) return 'advanced';

    if (checkCombatEnd(combat, characters, deps, collector)) {
        finishCombat(state, characters);
        return 'advanced';
    }

    // Non-grid combat preserves existing single-action-ends-turn pacing.
    if (!combat.grid) {
        return opts.spentAction ? advancePlayerTurn(state, characters, deps, collector) : 'open';
    }

    const current = combat.initiative[combat.currentTurn];
    if (opts.spentAction) {
        if (current && combat.actionSurged?.includes(current.id)) {
            combat.actionSurged = combat.actionSurged.filter(id => id !== current.id);
            combat.actionUsed = false;
            collector.add({ type: 'turn_prompt', name: current.name, characterType: current.type });
            collector.text(`Action Surge: ${current.name} gets another Action this turn!`);
            return 'surged';
        }
        combat.actionUsed = true;
    }

    const moveLeft = combat.movementRemaining ?? 0;
    const actionDone = !!combat.actionUsed;
    if (actionDone && moveLeft < 5) {
        return advancePlayerTurn(state, characters, deps, collector, { forceEnd: true });
    }

    if (current) {
        if (actionDone && moveLeft >= 5) {
            collector.text(`${current.name} used their Action and still has ${moveLeft} ft of movement left this turn (move with combat_move, or call end_turn if staying put).`);
        } else if (!actionDone && moveLeft >= 5) {
            collector.text(`${current.name} still has their Action and ${moveLeft} ft of movement left this turn.`);
        } else {
            collector.text(`${current.name} has 0 ft movement left, but still has their Action this turn.`);
        }
    }
    return 'open';
}

/**
 * Catch up an absent player's turn or resume a death save that was interrupted.
 * Play the automatic turns after it up to the next active player.
 */
export async function runAutopilotTurns(
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
): Promise<boolean> {
    const combat = state.combat;
    if (!combat?.active) return false;
    const current = combat.initiative[combat.currentTurn];
    if (!current) return false;
    const character = characters.find(c => c.id === current.id);
    const dyingTurn = character && !isDead(character) && !isAlive(character);
    if (!dyingTurn && !autopilotIds(combat, characters, deps.playerAway).has(current.id)) return false;
    await runNpcTurns(state, characters, deps, collector);
    return true;
}

/** Living enemies: the combat roster during a fight, otherwise the scene. */
function enemiesStanding(state: GameState): Enemy[] {
    return (state.combat?.active ? state.combat.enemies : state.enemies).filter(e => e.hp > 0);
}

/** Refusal for a target that matches no one alive. Says who is there, and that nothing was spent. */
function noSuchTarget(actor: string, targetName: string, state: GameState): string {
    const names = enemiesStanding(state).map(e => e.name);
    const here = names.length ? `Enemies still standing: ${names.join(', ')}.` : 'No enemies are standing here.';
    return `No target "${targetName}". ${here} Nothing happened; ${actor} can still act.`;
}

/** Find a living enemy (combat roster first, then the scene) by partial name. */
function findEnemyTarget(state: GameState, targetName: string): Enemy | null {
    const alive = (enemies: Enemy[]) => enemies.filter(e => e.hp > 0);
    return (state.combat ? findByName(alive(state.combat.enemies), targetName) : null)
        ?? findByName(alive(state.enemies), targetName);
}

/**
 * Add an enemy (e.g. a newly-hostile NPC or reinforcement) into an active fight,
 * rolling initiative and preserving `currentTurn` so the acting character doesn't shift.
 */
export function joinActiveCombat(state: GameState, enemy: Enemy, collector: CombatEventCollector): Enemy {
    const combat = state.combat!;
    const existing = combat.enemies.find(e => e.id === enemy.id || (enemy.npcId && e.npcId === enemy.npcId));
    if (existing) return existing;

    const added: Enemy = { ...enemy };
    combat.enemies.push(added);

    const initRoll = roll('1d20');
    const initMod = enemyInitiativeMod(added);
    const total = initRoll.total + initMod;
    const entry: CombatantEntry = { id: added.id, name: added.name, type: 'npc', initiative: total };

    // Insert in descending initiative order (ties go PCs > allies > enemies).
    let insertAt = combat.initiative.findIndex(e => e.initiative < total);
    if (insertAt === -1) insertAt = combat.initiative.length;
    combat.initiative.splice(insertAt, 0, entry);
    if (insertAt <= combat.currentTurn) combat.currentTurn++;

    if (combat.grid) {
        const livingIds = new Set<string>(Object.keys(combat.grid.tokens));
        const pos = placeJoinedEnemyOnGrid(combat.grid, currentLocationGridTemplate(state), added, livingIds, state);
        collector.add({
            type: 'move', combatantId: added.id, name: added.name,
            path: [pos], costFt: 0, remainingFt: combat.grid.tokens[added.id]?.speed ?? 30, teleport: true,
        });
    }

    collector.add({
        type: 'enemy_status',
        enemies: [{ name: added.name, hp: added.hp, hp_max: added.hp_max, ac: added.ac }],
    });
    collector.text(`${added.name} joins the fight (initiative ${total})!`);
    return added;
}

/**
 * Promote a campaign NPC at the current location into a combatant enemy.
 * Returns `{ deadMessage }` if the NPC is already dead, `{ enemy }` if promoted
 * or already present, or `{}` if no NPC here matched.
 */
export function promoteNpcToEnemy(
    state: GameState, targetName: string, collector?: CombatEventCollector,
): { enemy?: Enemy; deadMessage?: string } {
    const found = findNpcHere(state, targetName);
    if (!found) return {};
    const { npc } = found;
    if (found.state.status === 'dead') {
        return { deadMessage: `${npc.name} is already dead.` };
    }

    const npcState = markNpcAttacked(state, npc);

    if (state.combat?.active) {
        const existing = state.combat.enemies.find(e => e.npcId === npc.id && e.hp > 0);
        if (existing) return { enemy: existing };
        const enemy = npcToEnemy(npc, npcState);
        return { enemy: collector ? joinActiveCombat(state, enemy, collector) : enemy };
    }

    const existing = state.enemies.find(e => e.npcId === npc.id && e.hp > 0);
    if (existing) return { enemy: existing };
    const enemy = npcToEnemy(npc, npcState);
    state.enemies.push(enemy);
    return { enemy };
}

/** Recover a malformed attack call without choosing a target on the player's behalf. */
export function missingAttackTarget(actor: string, state: GameState): string {
    const names = enemiesStanding(state).map(e => e.name);
    const here = names.length ? ` Enemies still standing: ${names.join(', ')}.` : '';
    return `Missing target for ${actor}'s attack. No attack was made and no action was spent. Retry unit_action now with target set to the exact name the player chose in their message or clear context; do not ask them to repeat an already clear target. If their choice is ambiguous, ask which target and stop.${here}`;
}

/**
 * Resolve a weapon attack (including Extra Attack, Improved Critical, Fighting Styles,
 * conditions, Bless, Sneak Attack, and monster traits). Returns false when nothing happened
 * (no target, or no one by that name), so the caller doesn't spend the turn.
 */
export async function resolveAttack(
    attacker: CampaignCharacter, targetName: string | undefined,
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
): Promise<boolean> {
    if (!targetName?.trim()) {
        collector.text(missingAttackTarget(attacker.name, state));
        return false;
    }

    let targetEnemy = findEnemyTarget(state, targetName);
    let targetChar: CampaignCharacter | null = null;
    if (!targetEnemy) {
        const promoted = promoteNpcToEnemy(state, targetName, collector);
        if (promoted.deadMessage) {
            collector.text(`${promoted.deadMessage} Nothing happened; ${attacker.name} can still act.`);
            return false;
        }
        if (promoted.enemy) targetEnemy = promoted.enemy;
    }
    if (!targetEnemy) {
        targetChar = findCharacter(characters, targetName);
        if (!targetChar) {
            collector.text(noSuchTarget(attacker.name, targetName, state));
            return false;
        }
    }

    const atk = getAttackDetails(attacker);
    const wRange = getCharacterWeaponRange(attacker);
    const grid = state.combat?.active ? state.combat.grid : undefined;

    // Validate grid range & line of sight before rolling anything.
    const validateGridAttack = (tId: string, tName: string): { ok: true; ranged: boolean; cover: CoverLevel; coverBonus: number; extraDisadvantage: boolean } | { ok: false; message: string } => {
        if (!grid) return { ok: true, ranged: atk.ranged, cover: 'none', coverBonus: 0, extraDisadvantage: false };
        const aPos = grid.tokens[attacker.id];
        const tPos = grid.tokens[tId];
        if (!aPos || !tPos) return { ok: true, ranged: atk.ranged, cover: 'none', coverBonus: 0, extraDisadvantage: false };
        const { livingIds, sides } = buildLivingCombatantMap(state.combat!, characters);
        const distFt = gridDistanceFt(aPos, tPos);
        const los = checkLineOfSightAndCover(grid, aPos, tPos, livingIds, [attacker.id, tId]);
        if (!los.los) {
            return { ok: false, message: `${attacker.name} has no line of sight to ${tName} (blocked by ${los.blocker}). Move into sight with combat_move first. Nothing happened; ${attacker.name} can still act.` };
        }
        const aSide: CombatantSide = attacker.auto_combat ? 'ally' : 'pc';
        const hostileAdjacent = hasHostileWithin5Ft(grid, attacker.id, aSide, livingIds, sides, state);
        if (wRange.isRanged) {
            if (distFt > wRange.longFt) {
                return { ok: false, message: `${tName} is ${distFt} ft away (${atk.weaponName} max range: ${wRange.longFt} ft). Move closer with combat_move first. Nothing happened; ${attacker.name} can still act.` };
            }
            return {
                ok: true,
                ranged: true,
                cover: los.cover,
                coverBonus: los.coverBonus,
                extraDisadvantage: distFt > wRange.normalFt || hostileAdjacent,
            };
        }
        if (distFt <= wRange.reachFt) {
            return { ok: true, ranged: false, cover: los.cover, coverBonus: los.coverBonus, extraDisadvantage: false };
        }
        if (wRange.thrownNormalFt && wRange.thrownLongFt && distFt <= wRange.thrownLongFt) {
            return {
                ok: true,
                ranged: true,
                cover: los.cover,
                coverBonus: los.coverBonus,
                extraDisadvantage: distFt > wRange.thrownNormalFt || hostileAdjacent,
            };
        }
        const moveLeft = state.combat?.movementRemaining ?? 0;
        const moveHint = moveLeft >= 5 ? ` Move closer with combat_move (${moveLeft} ft movement left) or use a ranged weapon/spell.` : ' Out of movement this turn — try a ranged weapon/spell or call end_turn.';
        return { ok: false, message: `${tName} is ${distFt} ft away (${atk.weaponName} reach: ${wRange.reachFt} ft).${moveHint} Nothing happened; ${attacker.name} can still act.` };
    };

    const initialTargetId = targetEnemy?.id ?? targetChar?.id ?? '';
    const initialTargetName = targetEnemy?.name ?? targetChar?.name ?? targetName;
    const initialCheck = validateGridAttack(initialTargetId, initialTargetName);
    if (!initialCheck.ok) {
        collector.text(initialCheck.message);
        return false;
    }

    const numAttacks = extraAttacksCount(attacker.class, attacker.level || 1);
    const meleeStr = isMeleeStrAttack(attacker, atk.ability);
    const critMin = critThreshold(attacker.class, attacker.level || 1);
    const publishRoll = (event: CombatEvent) => {
        if (!attacker.auto_combat) deps.onPlayerRollResult?.(attacker.id, event);
        collector.add(event);
    };

    for (let swing = 0; swing < numAttacks; swing++) {
        // On Extra Attack follow-up swings, if the enemy fell, cleave to the next living enemy in range if any.
        if (swing > 0) {
            if (targetEnemy && targetEnemy.hp <= 0) {
                const remaining = enemiesStanding(state).filter(e => validateGridAttack(e.id, e.name).ok);
                if (remaining.length === 0) break;
                targetEnemy = remaining[0];
            } else if (targetChar && !isAlive(targetChar)) {
                break;
            }
        }

        const targetId = targetEnemy?.id ?? targetChar?.id ?? '';
        const targetDisplayName = targetEnemy?.name || targetChar?.name || targetName;
        const check = swing === 0 ? initialCheck : validateGridAttack(targetId, targetDisplayName);
        if (!check.ok) break;
        const baseTargetAC = targetEnemy ? targetEnemy.ac : getEffectiveAc(targetChar!, state);
        const targetAC = baseTargetAC + check.coverBonus;
        const attackerUnseen = hasCondition(state, attacker.id, 'hidden') || hasCondition(state, attacker.id, 'invisible');

        const modeOptions = { recklessAttacker: meleeStr && !check.ranged, ranged: check.ranged, extraDisadvantage: check.extraDisadvantage };
        const atkMode = consumeAttackMode(state, attacker.id, targetId, modeOptions, false);
        const blessDice = getAttackSaveBonusDice(state, attacker.id);
        const swingTag = numAttacks > 1 ? ` [Attack ${swing + 1}/${numAttacks}]` : '';
        const attackDice = `${atkMode.mode === 'normal' ? '1d20' : `2d20 (${atkMode.mode})`} ${atk.attackBonus >= 0 ? '+' : ''}${atk.attackBonus}${blessDice ? ` + ${blessDice} (Bless)` : ''}`;
        await requestPlayerRoll(deps, attacker, `Attack ${targetDisplayName}${swingTag}`, attackDice);
        consumeAttackMode(state, attacker.id, targetId, modeOptions);
        const atkRoll = rollD20(atkMode.mode);
        removeCondition(state, attacker.id, 'hidden');
        removeCondition(state, attacker.id, 'invisible');

        const blessBonus = blessDice ? roll(blessDice).total : 0;
        const totalAtkMod = atk.attackBonus + blessBonus;
        const atkTotal = atkRoll.natural + totalAtkMod;
        const isMiss = atkRoll.natural === 1;
        const natCrit = atkRoll.natural >= critMin;
        const hit = natCrit || (!isMiss && atkTotal >= targetAC);
        const isCrit = natCrit || (hit && atkMode.autoCrit);

        publishRoll({
            type: 'attack', attacker: attacker.name, target: targetDisplayName,
            ranged: check.ranged,
            ...(check.cover !== 'none' ? { cover: check.cover } : {}),
            roll: atkRoll.natural, modifier: totalAtkMod, total: atkTotal,
            ...rolledFaces(atkRoll),
            ac: targetAC, hit, crit: isCrit, fumble: isMiss,
        });

        const blessNote = blessBonus > 0 ? ` (+${blessBonus} Bless)` : '';
        const coverNote = check.coverBonus > 0 ? ` (+${check.coverBonus} half cover)` : '';
        const rolledLine = `${attacker.name} attacks ${targetDisplayName} with ${atk.weaponName}${swingTag}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalAtkMod}${blessNote}) vs AC ${targetAC}${coverNote}.`;
        if (!hit) {
            collector.add({ type: 'miss', attacker: attacker.name, target: targetDisplayName });
            collector.text(`${rolledLine} MISS.`);
            continue;
        }

        const abilityMod = getMod(attacker.stats, atk.ability);
        const rageBonus = meleeStr && (state.raging?.includes(attacker.id) ?? false) ? rageDamageBonus(attacker.level || 1) : 0;
        const sneakDiceStr = (
            (attacker.class ?? '').toLowerCase() === 'rogue'
            && isSneakAttackWeapon(attacker)
            && !(state.combat?.sneakAttackUsed)
            && (atkRoll.mode === 'advantage' || (atkRoll.mode !== 'disadvantage' && hasConsciousAlly(characters, attacker.id)))
        ) ? `${sneakAttackDice(attacker.level || 1)}d6` : '';
        const damageModifier = abilityMod + atk.damageBonus + rageBonus;
        const damageDice = `${atk.damageDice}${sneakDiceStr ? ` + ${sneakDiceStr}` : ''}${isCrit ? ' (dice total doubled)' : ''} ${damageModifier >= 0 ? '+' : ''}${damageModifier}`;
        await requestPlayerRoll(deps, attacker, `Damage against ${targetDisplayName}${swingTag}`, damageDice, undefined,
            `${isCrit ? 'Critical hit' : 'Hit'}! ${atkTotal} vs AC ${targetAC}. Roll damage.`);
        const dmgRoll = rollWeaponDamage(atk.damageDice, atk.rerollLowDamageDice);
        let sneakDmg = 0;
        const subRolls = [...(buildSubRolls(dmgRoll) ?? [])];
        if (sneakDiceStr) {
            const saRoll = roll(sneakDiceStr);
            sneakDmg = isCrit ? saRoll.total * 2 : saRoll.total;
            if (state.combat?.active) state.combat.sneakAttackUsed = true;
            const saSubs = buildSubRolls(saRoll);
            if (saSubs) subRolls.push(...saSubs);
        }

        const rawDamage = Math.max(1, (isCrit ? dmgRoll.total * 2 : dmgRoll.total) + abilityMod + atk.damageBonus + rageBonus + sneakDmg);
        const formulaParts = [`${atk.damageDice}+${abilityMod}`];
        if (atk.damageBonus > 0 && atk.fightingStyleNote) formulaParts.push(atk.fightingStyleNote);
        if (rageBonus > 0) formulaParts.push(`+${rageBonus} Rage`);
        if (sneakDmg > 0) formulaParts.push(`+${sneakDmg} Sneak Attack (${sneakDiceStr})`);
        const formulaText = formulaParts.join(' ');
        const eventFormula = sneakDiceStr ? `${atk.damageDice}+${sneakDiceStr}` : atk.damageDice;

        if (targetEnemy) {
            const applied = applyEnemyDamage(targetEnemy, rawDamage, atk.damageType, isCrit, state, collector);
            publishRoll({
                type: 'damage', attacker: attacker.name, target: targetDisplayName,
                amount: applied.damage, formula: eventFormula, hp: targetEnemy.hp, hp_max: targetEnemy.hp_max,
                killed: targetEnemy.hp <= 0, subRolls: subRolls.length ? subRolls : undefined,
            });
            collector.text(`${rolledLine} ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${applied.damage} damage (${formulaText})${applied.note}. ${targetDisplayName} HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetDisplayName} is slain!` : ''}`);
            syncNpcFromEnemy(state, targetEnemy, collector);
        } else if (targetChar) {
            const mitigated = applyPcAttackMitigation(targetChar, rawDamage, atk.damageType, attackerUnseen, state);
            const damage = mitigated.damage;
            const consequences = new CombatEventCollector();
            const result = damage > 0
                ? damagePC(targetChar, damage, isCrit, state, deps, consequences)
                : { hp: getEffectiveHp(targetChar), died: false };
            const resistNote = mitigated.notes.length ? ` (${mitigated.notes.join('; ')})` : '';
            publishRoll({
                type: 'damage', attacker: attacker.name, target: targetDisplayName,
                amount: damage, formula: eventFormula, hp: result.hp, hp_max: targetChar.hp_max ?? 0, killed: result.died,
                subRolls: subRolls.length ? subRolls : undefined,
            });
            collector.text(`${rolledLine} ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${damage} damage (${formulaText})${resistNote}. ${targetDisplayName} HP: ${result.hp}/${targetChar.hp_max ?? 0}.`);
            collector.append(consequences);
            if (damage > 0 && isAlive(targetChar)) {
                await checkConcentration(targetChar, damage, state, deps, collector);
            }
        }
    }
    return true;
}

/**
 * Resolve a spell: healing, buffs, save-only conditions, auto-hit, attack-roll,
 * multi-ray, Sleep hp_pool, and AoE saving-throw spells. Supports upcasting,
 * cantrip scaling, concentration, Disciple of Life, and Evocation Sculpt Spells.
 * Returns false when nothing happened so the caller doesn't spend the turn/slot.
 */
export async function resolveCast(
    caster: CampaignCharacter, spellName: string, targetName: string | undefined,
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
    opts?: { slotLevel?: number },
): Promise<boolean> {
    const { db, onCharacterUpdated } = deps;
    if (state.raging?.includes(caster.id)) {
        collector.text(`${caster.name} can't cast spells while raging. Nothing happened; ${caster.name} can still act.`);
        return false;
    }
    const spell = findSpellByName(spellName);
    if (!spell) {
        collector.text(`${caster.name} casts ${spellName}. (Spell not in SRD data — DM narrates the effect.)`);
        return true;
    }

    const castAbility = getSpellcastingAbility(caster.class || '') || 'int';
    const spellMod = getMod(caster.stats, castAbility);
    const prof = getProficiencyBonus(caster.level || 1);
    const saveDC = 8 + spellMod + prof;
    const isEvocationSculpt = (caster.class ?? '').toLowerCase() === 'wizard'
        && (caster.level || 1) >= 2
        && spell.school === 'evocation'
        && !!spell.area_of_effect
        && !!spell.dc;

    // Spiritual Weapon repeat attack: uses bonus action without spending another slot if already active in combat.
    const existingSpiritualWeapon = spell.index === 'spiritual-weapon'
        ? getSpiritualWeaponEffect(state, caster.id)
        : undefined;
    const isSpiritualWeaponRepeat = !!existingSpiritualWeapon && (state.combat?.active ?? false);

    // Find and validate target(s) BEFORE spending any spell slot.
    let healTarget: CampaignCharacter | null = null;
    let healNpc: ReturnType<typeof findNpcHere> = undefined;
    let targetEnemy: Enemy | null = null;
    let targetNpcToPromote: string | null = null;
    let targetChar: CampaignCharacter | null = null;

    const isSleep = spell.damage?.damage_type === 'hp_pool';
    const isSpiritGuardians = spell.index === 'spirit-guardians';
    const isSaveOnly = !spell.damage && !spell.healing && !!spell.dc && spell.index !== 'sanctuary';
    const grid = state.combat?.active ? state.combat.grid : undefined;
    const isGridAoe = !!grid && !!spell.area_of_effect && !isSpiritGuardians;

    // For AoE spells on a tactical grid, compute the affected template & creatures inside it.
    let gridAoePlan: {
        shape: ReturnType<typeof normalizeAoeShape>;
        sizeFt: number;
        origin: GridCoord;
        targetPoint: GridCoord;
        tiles: GridCoord[];
        enemiesInAoe: Enemy[];
        pcsInAoe: CampaignCharacter[];
    } | null = null;

    if (isGridAoe && grid) {
        const casterPos = grid.tokens[caster.id];
        const spellRangeFt = parseSpellRangeFt(spell.range);
        const isSelfOrigin = spellRangeFt === 0;
        const shape = normalizeAoeShape(spell.area_of_effect!.type);
        const sizeFt = spell.area_of_effect!.size;

        if (casterPos) {
            let aimPoint: GridCoord | null = null;
            if (targetName?.trim()) {
                const raw = targetName.trim();
                const coordMatch = raw.match(/\b([A-Za-z]\d{1,2})\b/);
                if (coordMatch) {
                    const parsed = parseCoord(coordMatch[1]);
                    if (parsed && inBounds(grid, parsed)) aimPoint = parsed;
                }
                if (!aimPoint) {
                    const eMatch = findEnemyTarget(state, raw);
                    if (eMatch && grid.tokens[eMatch.id]) aimPoint = { ...grid.tokens[eMatch.id] };
                }
                if (!aimPoint) {
                    const cMatch = findCharacter(characters, raw);
                    if (cMatch && grid.tokens[cMatch.id]) aimPoint = { ...grid.tokens[cMatch.id] };
                }
                if (!aimPoint) {
                    const lm = grid.landmarks.find(l => raw.toLowerCase().includes(l.name.toLowerCase()) || raw.toLowerCase().includes(l.id.replace(/_/g, ' ')));
                    if (lm) aimPoint = { x: lm.x + Math.floor((lm.w ?? 1) / 2), y: lm.y + Math.floor((lm.h ?? 1) / 2) };
                }
                if (!aimPoint) {
                    const lower = raw.toLowerCase();
                    let dx = 0; let dy = 0;
                    if (lower.includes('north')) dy -= 1;
                    if (lower.includes('south')) dy += 1;
                    if (lower.includes('east')) dx += 1;
                    if (lower.includes('west')) dx -= 1;
                    if (dx !== 0 || dy !== 0) {
                        aimPoint = {
                            x: Math.max(0, Math.min(grid.width - 1, casterPos.x + dx * 2)),
                            y: Math.max(0, Math.min(grid.height - 1, casterPos.y + dy * 2)),
                        };
                    }
                }
            }
            if (!aimPoint) {
                const nearestEnemy = enemiesStanding(state)
                    .filter(e => grid.tokens[e.id])
                    .sort((a, b) => gridDistanceFt(casterPos, grid.tokens[a.id]) - gridDistanceFt(casterPos, grid.tokens[b.id]))[0];
                if (nearestEnemy) {
                    aimPoint = { ...grid.tokens[nearestEnemy.id] };
                } else {
                    collector.text(`${caster.name} can't cast ${spell.name}: no enemies or aim point on the battlefield. Nothing happened; ${caster.name} can still act.`);
                    return false;
                }
            }

            if (!isSelfOrigin) {
                const distFt = gridDistanceFt(casterPos, aimPoint);
                if (distFt > spellRangeFt) {
                    collector.text(`${formatCoord(aimPoint)} is ${distFt} ft away (${spell.name} range: ${spellRangeFt} ft). Move closer with combat_move or choose a closer point. Nothing happened; ${caster.name} can still act.`);
                    return false;
                }
                const { livingIds } = buildLivingCombatantMap(state.combat!, characters);
                const los = checkLineOfSightAndCover(grid, casterPos, aimPoint, livingIds, [caster.id]);
                if (!los.los) {
                    collector.text(`${caster.name} has no line of sight to ${formatCoord(aimPoint)} (blocked by ${los.blocker}). Nothing happened; ${caster.name} can still act.`);
                    return false;
                }
            }

            const { origin, tiles } = computeAoeTiles(grid, shape, sizeFt, casterPos, aimPoint, isSelfOrigin);
            const tileKeys = new Set(tiles.map(t => `${t.x},${t.y}`));
            const enemiesInAoe = enemiesStanding(state).filter(e => {
                const p = grid.tokens[e.id];
                return p && tileKeys.has(`${p.x},${p.y}`);
            });
            const pcsInAoe = characters.filter(c => {
                if (!isAlive(c)) return false;
                if (isSelfOrigin && c.id === caster.id) return false;
                const p = grid.tokens[c.id];
                return p && tileKeys.has(`${p.x},${p.y}`);
            });

            gridAoePlan = { shape, sizeFt, origin, targetPoint: aimPoint, tiles, enemiesInAoe, pcsInAoe };
        }
    }

    if (spell.healing) {
        if (spell.healing.max_targets && spell.healing.max_targets > 1 && !targetName) {
            const living = characters.filter(c => c.died_at == null);
            if (living.length === 0) {
                collector.text(`No living party members to heal with ${spell.name}. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
            healTarget = living[0];
        } else {
            healTarget = targetName ? findCharacter(characters, targetName) : caster;
            if (!healTarget && targetName) {
                healNpc = findNpcHere(state, targetName);
                if (healNpc && healNpc.state.status === 'dead' && spell.healing.set_hp == null) {
                    collector.text(`${healNpc.npc.name} is dead. Healing has no effect — they need revivify. Nothing happened; ${caster.name} can still act.`);
                    return false;
                }
            }
            if (!healTarget && !healNpc) {
                collector.text(`${caster.name} can't cast ${spell.name} on "${targetName}": no party member or NPC here by that name. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
        }
        // Guard Revivify against living targets!
        if (spell.healing.set_hp != null) {
            if (healTarget && healTarget.died_at == null) {
                collector.text(`${healTarget.name} is still alive — ${spell.name} only works on a creature that has died. Use Cure Wounds or Healing Word instead. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
            if (healNpc && healNpc.state.status !== 'dead') {
                collector.text(`${healNpc.npc.name} is still alive — ${spell.name} only works on the dead. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
        }
    } else if (spell.index === 'mage-armor') {
        targetChar = targetName ? findCharacter(characters, targetName) : caster;
        if (!targetChar) {
            collector.text(`${caster.name} can't cast ${spell.name} on "${targetName}": no party member by that name. Nothing happened; ${caster.name} can still act.`);
            return false;
        }
        if (targetChar.inventory?.equipped?.armor) {
            collector.text(`${targetChar.name} is wearing armor — Mage Armor only works on an unarmored target. Nothing happened; ${caster.name} can still act.`);
            return false;
        }
    } else if (isSpiritGuardians) {
        // Self-aura: valid with or without enemies standing right now.
    } else if (isGridAoe) {
        // Validated above via gridAoePlan.
    } else if (isSleep) {
        if (enemiesStanding(state).length === 0) {
            collector.text(`${caster.name} can't cast ${spell.name}: no enemies are standing here. Nothing happened; ${caster.name} can still act.`);
            return false;
        }
    } else if (spell.damage || isSaveOnly) {
        if (targetName) {
            targetEnemy = findEnemyTarget(state, targetName);
            if (!targetEnemy) {
                const npcMatch = findNpcHere(state, targetName);
                if (npcMatch) {
                    if (npcMatch.state.status === 'dead') {
                        collector.text(`${npcMatch.npc.name} is already dead. Nothing happened; ${caster.name} can still act.`);
                        return false;
                    }
                    targetNpcToPromote = targetName;
                } else {
                    targetChar = findCharacter(characters, targetName);
                    if (!targetChar) {
                        collector.text(noSuchTarget(caster.name, targetName, state));
                        return false;
                    }
                }
            }
        } else if (spell.attack_type || spell.auto_hit || (spell.dc && !spell.area_of_effect)) {
            collector.text(`${caster.name} tries to cast ${spell.name}... at what target? Nothing happened; ${caster.name} can still act.`);
            return false;
        } else if (enemiesStanding(state).length === 0) {
            collector.text(`${caster.name} can't cast ${spell.name}: no enemies are standing here. Nothing happened.`);
            return false;
        }

        // Hold Person only targets humanoids
        if (spell.index === 'hold-person' && targetEnemy) {
            const m = targetEnemy.srd_index ? getMonster(targetEnemy.srd_index) : undefined;
            if (m && m.type.toLowerCase() !== 'humanoid') {
                collector.text(`${targetEnemy.name} is a ${m.type}, not a humanoid — Hold Person has no effect. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
        }
        // Command does not affect undead
        if (spell.index === 'command' && targetEnemy) {
            const m = targetEnemy.srd_index ? getMonster(targetEnemy.srd_index) : undefined;
            if (m && m.type.toLowerCase() === 'undead') {
                collector.text(`${targetEnemy.name} is undead — Command has no effect on undead. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
        }
    }

    // Single-target grid range & line-of-sight check before spending any slot.
    if (grid && !isGridAoe && !isSpiritGuardians) {
        const singleTargetId = healTarget?.id ?? targetEnemy?.id ?? targetChar?.id;
        const singleTargetName = healTarget?.name ?? targetEnemy?.name ?? targetChar?.name;
        const spellRangeFt = parseSpellRangeFt(spell.range);
        if (singleTargetId && singleTargetId !== caster.id && spellRangeFt > 0) {
            const cPos = grid.tokens[caster.id];
            const tPos = grid.tokens[singleTargetId];
            if (cPos && tPos) {
                const distFt = gridDistanceFt(cPos, tPos);
                if (distFt > spellRangeFt) {
                    collector.text(`${singleTargetName} is ${distFt} ft away (${spell.name} range: ${spellRangeFt} ft). Move closer with combat_move first. Nothing happened; ${caster.name} can still act.`);
                    return false;
                }
                const { livingIds } = buildLivingCombatantMap(state.combat!, characters);
                const los = checkLineOfSightAndCover(grid, cPos, tPos, livingIds, [caster.id, singleTargetId]);
                if (!los.los) {
                    collector.text(`${caster.name} has no line of sight to ${singleTargetName} (blocked by ${los.blocker}). Nothing happened; ${caster.name} can still act.`);
                    return false;
                }
            }
        }
    }

    // Verify the caster knows/has prepared the spell before spending a slot.
    const spellState = db.getSpellState(caster.id) ?? caster.spell_state;
    if (!spellState) {
        collector.text(`${caster.name} cannot cast spells. Nothing happened; ${caster.name} can still act.`);
        return false;
    }
    const minSlotLevel = opts?.slotLevel != null ? Math.max(spell.level, Math.floor(opts.slotLevel)) : spell.level;
    if (opts?.slotLevel != null && opts.slotLevel < spell.level) {
        collector.text(`${spell.name} is a level ${spell.level} spell and cannot be cast with a level ${opts.slotLevel} slot. Nothing happened; ${caster.name} can still act.`);
        return false;
    }

    if (!isSpiritualWeaponRepeat) {
        if (spell.level === 0) {
            if (!spellState.cantrips.includes(spell.index)) {
                const known = spellState.cantrips.map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
                collector.text(`${caster.name} doesn't know the cantrip ${spell.name}. Cantrips: ${known}. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
        } else {
            const preparedCaster = isPreparedCaster(caster.class);
            const hasPrepared = spellState.preparedSpells.includes(spell.index);
            const hasKnown = spellState.knownSpells.includes(spell.index);
            if (preparedCaster) {
                if (!hasPrepared) {
                    if (hasKnown) {
                        const prepList = spellState.preparedSpells.map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
                        collector.text(`${caster.name} knows ${spell.name} but doesn't have it prepared. Prepared spells: ${prepList}. Use prepare_spells out of combat to prepare it. Nothing happened; ${caster.name} can still act.`);
                    } else {
                        const prepList = spellState.preparedSpells.map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
                        collector.text(`${caster.name} doesn't know or have ${spell.name} prepared. Prepared spells: ${prepList}. Nothing happened; ${caster.name} can still act.`);
                    }
                    return false;
                }
            } else if (!hasKnown && !hasPrepared) {
                const known = [...new Set([...spellState.preparedSpells, ...spellState.knownSpells])]
                    .map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
                collector.text(`${caster.name} doesn't know ${spell.name}. Known spells: ${known}. Nothing happened; ${caster.name} can still act.`);
                return false;
            }
            if (!Object.entries(spellState.slots).some(([level, slot]) => Number(level) >= minSlotLevel && slot.used < slot.max)) {
                collector.text(`${caster.name} tries to cast ${spell.name} but has no level ${minSlotLevel} spell slots remaining! Nothing happened; ${caster.name} can still act.`);
                return false;
            }
        }
    }

    // Preview slot level for player roll prompt
    const previewSlotLevel = spell.level === 0 ? 0
        : isSpiritualWeaponRepeat ? existingSpiritualWeapon!.slotLevel
        : Object.keys(spellState.slots).map(Number).filter(l => l >= minSlotLevel && spellState.slots[l].used < spellState.slots[l].max).sort((a, b) => a - b)[0] ?? spell.level;

    // Ask before spending slots or changing HP.
    const previewDamageDice = spell.damage
        ? (spell.level === 0 && spell.cantrip_scales
            ? scaleCantripDice(spell.damage.damage_dice, caster.level || 1)
            : scaleDiceFormula(
                spell.damage.damage_dice,
                spell.damage.upcast_dice,
                Math.floor(Math.max(0, previewSlotLevel - spell.level) / (spell.damage.upcast_step ?? 1)),
            ))
        : null;
    const previewHealDice = spell.healing && spell.healing.set_hp == null && spell.healing.healing_dice !== '0'
        ? scaleDiceFormula(spell.healing.healing_dice, spell.healing.upcast_dice, Math.max(0, previewSlotLevel - spell.level))
        : null;
    const previewDarts = spell.damage?.dart_count
        ? spell.damage.dart_count + (spell.damage.upcast_darts ?? 0) * Math.max(0, previewSlotLevel - spell.level)
        : undefined;

    const dice = !isSpiritGuardians && previewDamageDice
        ? `${spell.attack_type ? 'd20 attack + ' : ''}${previewDarts ? `${previewDarts} × ` : ''}${previewDamageDice} ${isSleep ? 'HP pool' : 'damage'}`
        : previewHealDice ? `${previewHealDice} healing` : null;
    if (dice) await requestPlayerRoll(deps, caster, spell.name, dice);
    const sculptProtectsTargetChar = isEvocationSculpt && !!targetChar && targetChar.id !== caster.id;
    if ((spell.damage || isSaveOnly) && spell.dc && targetChar && !sculptProtectsTargetChar && !isSpiritGuardians) {
        await requestPlayerRoll(deps, targetChar, `${spell.dc.type.toUpperCase()} saving throw against ${spell.name}`, 'd20 saving throw');
    }

    // Spend spell slot (unless cantrip or Spiritual Weapon repeat)
    let spentLevel = spell.level;
    if (spell.level > 0 && !isSpiritualWeaponRepeat) {
        const used = db.useSpellSlotAtLeast(caster.id, minSlotLevel);
        if (used == null) {
            collector.text(`${caster.name} tries to cast ${spell.name} but has no level ${minSlotLevel} spell slots remaining! Nothing happened; ${caster.name} can still act.`);
            return false;
        }
        spentLevel = used;
        const upcast = spentLevel > spell.level ? ` (upcasting ${spell.name})` : '';
        collector.text(`${caster.name} expends a level ${spentLevel} spell slot${upcast}.`);
        onCharacterUpdated?.(caster.id);
    } else if (isSpiritualWeaponRepeat) {
        spentLevel = existingSpiritualWeapon!.slotLevel;
    }

    // Casting a spell reveals hidden / breaks invisibility
    removeCondition(state, caster.id, 'hidden');
    removeCondition(state, caster.id, 'invisible');

    // Promote a targeted scene NPC now that the spell is definitely going off.
    if (targetNpcToPromote) {
        targetEnemy = promoteNpcToEnemy(state, targetNpcToPromote, collector).enemy ?? null;
    }

    // ── Healing ──
    if (spell.healing) {
        if (spell.healing.set_hp != null) {
            if (healTarget) {
                const healed = spell.healing.set_hp;
                db.reviveCharacter(healTarget.id);
                healTarget.died_at = null;
                if (state.dyingPCs?.[healTarget.id]) delete state.dyingPCs[healTarget.id];
                const hpResult = db.modifyHp(healTarget.id, healed - (healTarget.hp_current ?? 0));
                if (hpResult) healTarget.hp_current = hpResult.hp;
                collector.text(`${caster.name} casts ${spell.name} on ${healTarget.name}! ${healTarget.name} returns with ${healed} HP.`);
                onCharacterUpdated?.(healTarget.id);
                return true;
            }
            if (healNpc) {
                const npcState = ensureNpcState(state, healNpc.npc);
                const hp = Math.min(npcState.hp_max, spell.healing.set_hp);
                npcState.status = 'alive';
                npcState.hp = hp;
                collector.text(`${caster.name} casts ${spell.name} on ${healNpc.npc.name}! ${healNpc.npc.name} returns with ${hp} HP.`);
                return true;
            }
        }

        const upcastSteps = Math.max(0, spentLevel - spell.level);
        const healDice = scaleDiceFormula(spell.healing.healing_dice, spell.healing.upcast_dice, upcastSteps);
        const healRoll = healDice !== '0' ? roll(healDice) : { total: 0 };
        let bonus = 0;
        if (spell.healing.add_modifier) {
            const ability = getSpellcastingAbility(caster.class || '');
            if (ability && caster.stats) bonus = getMod(caster.stats, ability);
        }
        const lifeBonus = discipleOfLifeBonus(caster.class, spentLevel);
        const totalBonus = bonus + lifeBonus;
        const healed = Math.max(1, healRoll.total + totalBonus);
        const formula = healDice + (totalBonus > 0 ? `+${totalBonus}` : '');
        const lifeNote = lifeBonus > 0 ? ` (includes +${lifeBonus} Disciple of Life)` : '';

        // Multi-target healing (Prayer of Healing, Mass Healing Word)
        if (spell.healing.max_targets && spell.healing.max_targets > 1 && !healNpc) {
            const livingParty = characters.filter(c => c.died_at == null);
            const targets: CampaignCharacter[] = [];
            if (healTarget && livingParty.some(c => c.id === healTarget!.id)) targets.push(healTarget);
            for (const c of livingParty) {
                if (targets.length >= spell.healing.max_targets) break;
                if (!targets.some(t => t.id === c.id)) targets.push(c);
            }
            const lines: string[] = [];
            for (const t of targets) {
                const hpResult = healPC(t, healed, state, deps, collector);
                const hp = hpResult?.hp ?? getEffectiveHp(t);
                const hp_max = hpResult?.hp_max ?? getEffectiveHpMax(t);
                collector.add({ type: 'heal', caster: caster.name, target: t.name, amount: healed, formula, hp, hp_max });
                lines.push(`${t.name} (${hp}/${hp_max} HP)`);
                onCharacterUpdated?.(t.id);
            }
            collector.text(`${caster.name} casts ${spell.name}, restoring ${healed} HP (${formula} = ${healed})${lifeNote} to: ${lines.join(', ')}.`);
            return true;
        }

        if (healTarget) {
            const hpResult = healPC(healTarget, healed, state, deps, collector);
            const hp = hpResult?.hp ?? 0;
            const hp_max = hpResult?.hp_max ?? 0;
            collector.add({ type: 'heal', caster: caster.name, target: healTarget.name, amount: healed, formula, hp, hp_max });
            collector.text(`${caster.name} casts ${spell.name} on ${healTarget.name}, restoring ${healed} HP (${formula} = ${healed})${lifeNote}. ${healTarget.name} HP: ${hp}/${hp_max}.`);
            onCharacterUpdated?.(healTarget.id);
            return true;
        }

        if (healNpc) {
            const npcState = ensureNpcState(state, healNpc.npc);
            npcState.hp = Math.min(npcState.hp_max, npcState.hp + healed);
            for (const e of [...state.enemies, ...(state.combat?.enemies ?? [])]) {
                if (e.npcId === healNpc.npc.id) e.hp = npcState.hp;
            }
            collector.add({ type: 'heal', caster: caster.name, target: healNpc.npc.name, amount: healed, formula, hp: npcState.hp, hp_max: npcState.hp_max });
            collector.text(`${caster.name} casts ${spell.name} on ${healNpc.npc.name}, restoring ${healed} HP (${formula} = ${healed})${lifeNote}. ${healNpc.npc.name} HP: ${npcState.hp}/${npcState.hp_max}.`);
            return true;
        }
    }

    // ── Spirit Guardians (self-centered concentration aura) ──
    if (isSpiritGuardians && spell.damage) {
        const upcastSteps = Math.max(0, spentLevel - spell.level);
        const auraDice = scaleDiceFormula(spell.damage.damage_dice, spell.damage.upcast_dice, upcastSteps);
        startConcentration(state, caster.id, {
            spell: spell.index, spellName: spell.name, targets: [], slotLevel: spentLevel, saveDc: saveDC,
        }, collector, caster.name);
        addActiveEffect(state, caster.id, {
            id: 'spirit-guardians',
            spell: spell.index,
            spellName: spell.name,
            casterId: caster.id,
            slotLevel: spentLevel,
            concentration: true,
            aura: { dice: auraDice, damageType: spell.damage.damage_type, saveAbility: 'wis', dc: saveDC },
        });
        collector.text(`${caster.name} casts Spirit Guardians (concentration)! Spectral spirits whirl around ${caster.name} — hostile creatures starting their turn nearby must pass a DC ${saveDC} WIS save or take ${auraDice} radiant damage (half on save).`);
        return true;
    }

    // ── Sleep (hp_pool ascending-HP targeting) ──
    if (isSleep && spell.damage) {
        if (gridAoePlan) {
            collector.add({
                type: 'aoe', caster: caster.name, spell: spell.name,
                shape: gridAoePlan.shape, sizeFt: gridAoePlan.sizeFt,
                origin: gridAoePlan.origin, targetPoint: gridAoePlan.targetPoint, tiles: gridAoePlan.tiles,
            });
        }
        const upcastSteps = Math.max(0, spentLevel - spell.level);
        const poolDice = scaleDiceFormula(spell.damage.damage_dice, spell.damage.upcast_dice, upcastSteps);
        const poolRoll = roll(poolDice);
        let remaining = poolRoll.total;
        const poolEnemies = gridAoePlan ? gridAoePlan.enemiesInAoe : enemiesStanding(state);
        const candidates = poolEnemies
            .filter(e => {
                const m = e.srd_index ? getMonster(e.srd_index) : undefined;
                if (m?.type.toLowerCase() === 'undead') return false;
                if (m?.condition_immunities?.some(c => c.toLowerCase() === 'charmed' || c.toLowerCase() === 'unconscious')) return false;
                return !hasCondition(state, e.id, 'unconscious');
            })
            .sort((a, b) => a.hp - b.hp);

        const putToSleep: string[] = [];
        for (const e of candidates) {
            if (e.hp <= remaining) {
                remaining -= e.hp;
                addCondition(state, e.id, { condition: 'unconscious', sourceId: caster.id, spell: spell.index, clearOnDamage: true, roundsLeft: 10 });
                putToSleep.push(`${e.name} (${e.hp} HP)`);
            }
        }
        if (putToSleep.length > 0) {
            collector.text(`${caster.name} casts Sleep (${poolDice} = ${poolRoll.total} HP pool)! Falls unconscious: ${putToSleep.join(', ')}. (Damage wakes a sleeper.)`);
        } else {
            collector.text(`${caster.name} casts Sleep (${poolDice} = ${poolRoll.total} HP pool), but no standing enemy in the area has low enough HP to fall asleep.`);
        }
        return true;
    }

    // ── Save-only spells (Hold Person, Command, Web, Bestow Curse) ──
    if (isSaveOnly && spell.dc) {
        if (gridAoePlan) {
            collector.add({
                type: 'aoe', caster: caster.name, spell: spell.name,
                shape: gridAoePlan.shape, sizeFt: gridAoePlan.sizeFt,
                origin: gridAoePlan.origin, targetPoint: gridAoePlan.targetPoint, tiles: gridAoePlan.tiles,
            });
        }
        const saveAbility = spell.dc.type.toLowerCase() as Ability;
        if (spell.concentration) {
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: [], slotLevel: spentLevel, saveDc: saveDC,
            }, collector, caster.name);
        }

        const targetsToSave: Enemy[] = [];
        if (gridAoePlan) {
            targetsToSave.push(...gridAoePlan.enemiesInAoe);
        } else if (targetEnemy) {
            targetsToSave.push(targetEnemy);
            // Upcast extra targets for Hold Person / Command
            const extraTargets = Math.max(0, spentLevel - spell.level);
            if ((spell.index === 'hold-person' || spell.index === 'command') && extraTargets > 0) {
                for (const e of enemiesStanding(state)) {
                    if (targetsToSave.length >= 1 + extraTargets) break;
                    if (e.id === targetEnemy.id) continue;
                    const m = e.srd_index ? getMonster(e.srd_index) : undefined;
                    if (spell.index === 'hold-person' && m && m.type.toLowerCase() !== 'humanoid') continue;
                    if (spell.index === 'command' && m && m.type.toLowerCase() === 'undead') continue;
                    targetsToSave.push(e);
                }
            }
        } else if (!targetChar) {
            targetsToSave.push(...enemiesStanding(state));
        }

        collector.text(`${caster.name} casts ${spell.name}! DC ${saveDC} ${spell.dc.type.toUpperCase()} save.`);

        const affectedIds: string[] = [];
        for (const e of targetsToSave) {
            const m = e.srd_index ? getMonster(e.srd_index) : undefined;
            const saveMod = m ? abilityModifier(m[saveAbility]) : 0;
            const condSave = getConditionSaveEffect(state, e.id, saveAbility);
            let saveRollTotal = 0;
            let saveTotal = 0;
            let saved = false;
            if (!condSave.autoFail) {
                const r = rollD20(condSave.disadvantage ? 'disadvantage' : 'normal');
                saveRollTotal = r.natural;
                saveTotal = r.natural + saveMod;
                saved = saveTotal >= saveDC;
            }
            collector.add({ type: 'save', target: e.name, ability: saveAbility, dc: saveDC, roll: saveRollTotal, modifier: saveMod, total: saveTotal, saved });
            if (saved) {
                collector.text(`${e.name} SAVES (${saveAbility.toUpperCase()} ${saveTotal} vs DC ${saveDC}) against ${spell.name}.`);
                continue;
            }
            affectedIds.push(e.id);
            if (spell.applies_condition) {
                const condName = spell.applies_condition as import('../types').ConditionName;
                const repeatSave = spell.repeat_save ? { ability: saveAbility, dc: saveDC }
                    : spell.index === 'web' ? { ability: 'str' as Ability, dc: saveDC }
                    : undefined;
                const res = addCondition(state, e.id, {
                    condition: condName, sourceId: caster.id, spell: spell.index,
                    ...(repeatSave ? { saveEndOfTurn: repeatSave } : {}),
                }, { conditionImmunities: m?.condition_immunities });
                if (res.immune) {
                    collector.text(`${e.name} FAILS (${saveTotal} vs DC ${saveDC}), but is immune to ${condName}!`);
                } else {
                    collector.text(`${e.name} FAILS (${saveAbility.toUpperCase()} ${saveTotal} vs DC ${saveDC}) and is now **${condName}**!`);
                }
            } else if (spell.index === 'command') {
                addActiveEffect(state, e.id, {
                    id: 'command', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                    expiresOnTargetTurn: 'end', detail: 'Halt',
                });
                collector.text(`${e.name} FAILS (${saveAbility.toUpperCase()} ${saveTotal} vs DC ${saveDC}) and must obey the Command on its next turn!`);
            } else if (spell.index === 'bestow-curse') {
                addActiveEffect(state, e.id, {
                    id: 'bestow-curse', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                    concentration: true, detail: 'cursed (disadvantage on attacks)',
                });
                collector.text(`${e.name} FAILS (${saveAbility.toUpperCase()} ${saveTotal} vs DC ${saveDC}) and is cursed (disadvantage on attacks)!`);
            }
        }

        if (targetChar) {
            const save = rollPcSave(targetChar, saveAbility, saveDC, state);
            collector.add({ type: 'save', target: targetChar.name, ability: saveAbility, dc: saveDC, ...save });
            if (save.saved) {
                collector.text(`${targetChar.name} SAVES (${saveAbility.toUpperCase()} ${save.total} vs DC ${saveDC}) against ${spell.name}.`);
            } else {
                affectedIds.push(targetChar.id);
                if (spell.applies_condition) {
                    const condName = spell.applies_condition as import('../types').ConditionName;
                    const repeatSave = spell.repeat_save ? { ability: saveAbility, dc: saveDC } : undefined;
                    addCondition(state, targetChar.id, {
                        condition: condName, sourceId: caster.id, spell: spell.index,
                        ...(repeatSave ? { saveEndOfTurn: repeatSave } : {}),
                    });
                    if (condName === 'paralyzed' || condName === 'unconscious' || condName === 'stunned') {
                        dropConcentration(state, targetChar.id, collector, targetChar.name);
                    }
                    collector.text(`${targetChar.name} FAILS (${saveAbility.toUpperCase()} ${save.total} vs DC ${saveDC}) and is now **${condName}**!`);
                } else if (spell.index === 'command') {
                    addActiveEffect(state, targetChar.id, {
                        id: 'command', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                        expiresOnTargetTurn: 'end', detail: 'Halt',
                    });
                    collector.text(`${targetChar.name} FAILS (${saveAbility.toUpperCase()} ${save.total} vs DC ${saveDC}) and must obey the Command!`);
                } else if (spell.index === 'bestow-curse') {
                    addActiveEffect(state, targetChar.id, {
                        id: 'bestow-curse', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                        concentration: true, detail: 'cursed (disadvantage on attacks)',
                    });
                    collector.text(`${targetChar.name} FAILS (${saveAbility.toUpperCase()} ${save.total} vs DC ${saveDC}) and is cursed!`);
                }
            }
        }

        if (spell.concentration && state.concentration?.[caster.id]) {
            state.concentration[caster.id].targets = affectedIds;
        }
        return true;
    }

    // ── Core Buff & Utility Spells ──
    if (!spell.damage) {
        const allyTarget = targetName ? findCharacter(characters, targetName) : caster;

        if (spell.index === 'mage-armor' && targetChar) {
            addActiveEffect(state, targetChar.id, {
                id: 'mage-armor', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                acBase: 13,
            });
            const newAc = getEffectiveAc(targetChar, state);
            collector.text(`${caster.name} casts Mage Armor on ${targetChar.name}. Base AC becomes 13 + DEX (effective AC ${newAc}) for 8 hours.`);
            return true;
        }

        if (spell.index === 'shield') {
            addActiveEffect(state, caster.id, {
                id: 'shield', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                acBonus: 5, expiresOnCasterTurn: 'start',
            });
            const newAc = getEffectiveAc(caster, state);
            collector.text(`${caster.name} casts Shield! +5 AC (effective AC ${newAc}) and immunity to Magic Missile until the start of ${caster.name}'s next turn.`);
            return true;
        }

        if (spell.index === 'shield-of-faith') {
            const target = allyTarget ?? caster;
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: [target.id], slotLevel: spentLevel,
            }, collector, caster.name);
            addActiveEffect(state, target.id, {
                id: 'shield-of-faith', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                acBonus: 2, concentration: true,
            });
            const newAc = getEffectiveAc(target, state);
            collector.text(`${caster.name} casts Shield of Faith on ${target.name} (concentration)! +2 AC (effective AC ${newAc}).`);
            return true;
        }

        if (spell.index === 'bless') {
            const maxTargets = 3 + Math.max(0, spentLevel - 1);
            const living = characters.filter(isAlive);
            const blessed: CampaignCharacter[] = [];
            if (allyTarget && isAlive(allyTarget)) blessed.push(allyTarget);
            for (const c of living) {
                if (blessed.length >= maxTargets) break;
                if (!blessed.some(b => b.id === c.id)) blessed.push(c);
            }
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: blessed.map(b => b.id), slotLevel: spentLevel,
            }, collector, caster.name);
            for (const b of blessed) {
                addActiveEffect(state, b.id, {
                    id: 'bless', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                    attackSaveBonusDice: '1d4', concentration: true,
                });
            }
            collector.text(`${caster.name} casts Bless (concentration) on ${blessed.map(b => b.name).join(', ')}! +1d4 to attack rolls and saving throws.`);
            return true;
        }

        if (spell.index === 'guidance') {
            const target = allyTarget ?? caster;
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: [target.id], slotLevel: spentLevel,
            }, collector, caster.name);
            addActiveEffect(state, target.id, {
                id: 'guidance', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                skillCheckBonusDice: '1d4', concentration: true,
            });
            collector.text(`${caster.name} casts Guidance on ${target.name} (concentration)! +1d4 on their next ability/skill check.`);
            return true;
        }

        if (spell.index === 'aid') {
            const bonus = 5 * Math.max(1, spentLevel - 1);
            const living = characters.filter(c => c.died_at == null);
            const targets: CampaignCharacter[] = [];
            if (allyTarget && allyTarget.died_at == null) targets.push(allyTarget);
            for (const c of living) {
                if (targets.length >= 3) break;
                if (!targets.some(t => t.id === c.id)) targets.push(c);
            }
            const summary: string[] = [];
            for (const t of targets) {
                const prevAid = getActiveEffects(state, t.id).find(e => e.id === 'aid');
                const prevBonus = prevAid?.hpMaxBonus ?? 0;
                const delta = Math.max(0, bonus - prevBonus);
                if (delta > 0) {
                    const newMax = getEffectiveHpMax(t) + delta;
                    const newCur = getEffectiveHp(t) + delta;
                    db.updateCharacter(t.id, { hp_max: newMax, hp_current: newCur });
                    t.hp_max = newMax;
                    t.hp_current = newCur;
                    onCharacterUpdated?.(t.id);
                }
                addActiveEffect(state, t.id, {
                    id: 'aid', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                    hpMaxBonus: Math.max(bonus, prevBonus),
                });
                summary.push(`${t.name} (${t.hp_current}/${t.hp_max} HP)`);
            }
            collector.text(`${caster.name} casts Aid (+${bonus} max & current HP for 8 hours) on ${summary.join(', ')}.`);
            return true;
        }

        if (spell.index === 'invisibility') {
            const maxTargets = 1 + Math.max(0, spentLevel - 2);
            const targets: CampaignCharacter[] = [];
            if (allyTarget && isAlive(allyTarget)) targets.push(allyTarget);
            else if (isAlive(caster)) targets.push(caster);
            for (const c of characters.filter(isAlive)) {
                if (targets.length >= maxTargets) break;
                if (!targets.some(t => t.id === c.id)) targets.push(c);
            }
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: targets.map(t => t.id), slotLevel: spentLevel,
            }, collector, caster.name);
            for (const t of targets) {
                addCondition(state, t.id, { condition: 'invisible', sourceId: caster.id, spell: spell.index });
            }
            collector.text(`${caster.name} casts Invisibility (concentration) on ${targets.map(t => t.name).join(', ')}! Attacking or casting a spell ends invisibility.`);
            return true;
        }

        if (spell.index === 'haste') {
            const target = allyTarget ?? caster;
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: [target.id], slotLevel: spentLevel,
            }, collector, caster.name);
            addActiveEffect(state, target.id, {
                id: 'haste', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                acBonus: 2, concentration: true, detail: 'speed doubled, adv DEX saves, +2 AC',
            });
            collector.text(`${caster.name} casts Haste on ${target.name} (concentration)! +2 AC (effective AC ${getEffectiveAc(target, state)}), advantage on DEX saves, doubled speed.`);
            return true;
        }

        if (spell.index === 'fly') {
            const maxTargets = 1 + Math.max(0, spentLevel - 3);
            const targets: CampaignCharacter[] = [];
            if (allyTarget && isAlive(allyTarget)) targets.push(allyTarget);
            else if (isAlive(caster)) targets.push(caster);
            for (const c of characters.filter(isAlive)) {
                if (targets.length >= maxTargets) break;
                if (!targets.some(t => t.id === c.id)) targets.push(c);
            }
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: targets.map(t => t.id), slotLevel: spentLevel,
            }, collector, caster.name);
            for (const t of targets) {
                addActiveEffect(state, t.id, {
                    id: 'fly', spell: spell.index, spellName: spell.name, casterId: caster.id, slotLevel: spentLevel,
                    concentration: true, detail: '60 ft flying speed',
                });
            }
            collector.text(`${caster.name} casts Fly (concentration) on ${targets.map(t => t.name).join(', ')} (60 ft flying speed).`);
            return true;
        }

        if (spell.index === 'misty-step') {
            const freedGrapple = removeCondition(state, caster.id, 'grappled');
            const freedRestrain = removeCondition(state, caster.id, 'restrained');
            const freedNote = freedGrapple || freedRestrain ? ' Escapes grapple/restraint!' : '';
            let teleNote = 'teleporting up to 30 feet in a swirl of silvery mist.';
            if (grid && targetName?.trim() && grid.tokens[caster.id]) {
                const { livingIds, sides, names } = buildLivingCombatantMap(state.combat!, characters);
                const intent = resolveMoveIntent(grid, caster.id, caster.auto_combat ? 'ally' : 'pc', targetName, 30, livingIds, sides, names);
                if (intent.goal && gridDistanceFt(grid.tokens[caster.id], intent.goal) <= 30 && !coordEq(grid.tokens[caster.id], intent.goal)) {
                    await resolveCombatMove(caster.id, caster.name, caster.auto_combat ? 'ally' : 'pc', [grid.tokens[caster.id], intent.goal], state, characters, deps, collector, { teleport: true, free: true });
                    teleNote = `teleporting to ${formatCoord(intent.goal)} in a swirl of silvery mist (no opportunity attacks).`;
                }
            }
            collector.text(`${caster.name} casts Misty Step as a bonus action, ${teleNote}${freedNote}`);
            return true;
        }

        if (spell.index === 'lesser-restoration') {
            const target = allyTarget ?? caster;
            const curable: import('../types').ConditionName[] = ['paralyzed', 'poisoned', 'blinded', 'deafened'];
            const cured = curable.find(c => removeCondition(state, target.id, c));
            if (cured) {
                collector.text(`${caster.name} casts Lesser Restoration on ${target.name}, ending the **${cured}** condition!`);
            } else {
                collector.text(`${caster.name} casts Lesser Restoration on ${target.name}, cleansing any disease or minor affliction.`);
            }
            return true;
        }

        if (spell.index === 'dispel-magic') {
            const enemyT = targetName ? findEnemyTarget(state, targetName) : null;
            const pcT = !enemyT && targetName ? findCharacter(characters, targetName) : (!enemyT ? caster : null);
            const targetId = enemyT?.id ?? pcT?.id;
            const displayName = enemyT?.name ?? pcT?.name ?? targetName ?? 'the area';
            if (targetId) {
                const res = dispelMagicOnTarget(state, targetId, spentLevel, spellMod);
                if (pcT && res.hpMaxReduction > 0) {
                    const newMax = Math.max(1, getEffectiveHpMax(pcT) - res.hpMaxReduction);
                    const newCur = Math.min(getEffectiveHp(pcT), newMax);
                    db.updateCharacter(pcT.id, { hp_max: newMax, hp_current: newCur });
                    pcT.hp_max = newMax;
                    pcT.hp_current = newCur;
                    onCharacterUpdated?.(pcT.id);
                }
                const parts: string[] = [];
                if (res.dispelled.length) parts.push(`Dispelled: ${res.dispelled.join(', ')}.`);
                if (res.resisted.length) parts.push(`Resisted: ${res.resisted.join(', ')}.`);
                if (parts.length === 0) parts.push('No active spell effects were present on the target.');
                collector.text(`${caster.name} casts Dispel Magic on ${displayName}. ${parts.join(' ')}`);
            } else {
                collector.text(`${caster.name} casts Dispel Magic on ${displayName}, ending magical effects of level ${spentLevel} or lower.`);
            }
            return true;
        }

        if (spell.index === 'counterspell') {
            const enemyT = targetName ? findEnemyTarget(state, targetName) : null;
            const pcT = !enemyT && targetName ? findCharacter(characters, targetName) : null;
            if (state.combat?.active) {
                if (!state.combat.counterspellReady) state.combat.counterspellReady = {};
                state.combat.counterspellReady[caster.id] = spentLevel;
            }
            if (pcT && state.concentration?.[pcT.id]) {
                const conc = state.concentration[pcT.id];
                if (conc.slotLevel <= spentLevel) {
                    dropConcentration(state, pcT.id, collector, pcT.name);
                    collector.text(`${caster.name} casts Counterspell (level ${spentLevel}) and counters ${pcT.name}'s ${conc.spellName}!`);
                    return true;
                }
                const dc = 10 + conc.slotLevel;
                const r = roll('1d20');
                const ok = r.total + spellMod >= dc;
                if (ok) dropConcentration(state, pcT.id, collector, pcT.name);
                collector.text(`${caster.name} casts Counterspell against ${pcT.name}'s ${conc.spellName} (check ${r.total}+${spellMod} vs DC ${dc}): ${ok ? 'COUNTERED!' : 'FAILED!'}`);
                return true;
            }
            const who = enemyT?.name ?? targetName ?? 'the incoming spell';
            collector.text(`${caster.name} casts Counterspell (level ${spentLevel} reaction) against ${who}! Spells of level ${spentLevel} or lower fail automatically (higher levels require a spellcasting check vs DC 10 + spell level).`);
            return true;
        }

        if (spell.concentration) {
            startConcentration(state, caster.id, {
                spell: spell.index, spellName: spell.name, targets: allyTarget ? [allyTarget.id] : [], slotLevel: spentLevel,
            }, collector, caster.name);
        }
        collector.text(`${caster.name} casts ${spell.name}${spell.concentration ? ' (concentration)' : ''}. ${spell.desc}`);
        return true;
    }

    const spellDamage = spell.damage;
    const upcastSteps = spell.level > 0
        ? Math.floor(Math.max(0, spentLevel - spell.level) / (spellDamage.upcast_step ?? 1))
        : 0;
    const scaledDamageDice = spell.level === 0 && spell.cantrip_scales
        ? scaleCantripDice(spellDamage.damage_dice, caster.level || 1)
        : scaleDiceFormula(spellDamage.damage_dice, spellDamage.upcast_dice, upcastSteps);

    // ── Auto-hit (Magic Missile) ──
    if (spell.auto_hit && spellDamage.dart_count) {
        const dartCount = spellDamage.dart_count + (spellDamage.upcast_darts ?? 0) * Math.max(0, spentLevel - spell.level);
        const targetId = targetEnemy?.id ?? targetChar?.id ?? '';
        const targetDisplayName = targetEnemy?.name ?? targetChar?.name ?? targetName ?? 'the target';
        if (hasShieldSpellActive(state, targetId)) {
            collector.text(`${caster.name} casts ${spell.name} (${dartCount} darts) at ${targetDisplayName}, but Shield blocks every dart for 0 damage!`);
            return true;
        }
        let totalDamage = 0;
        const subRolls: SubRoll[] = [];
        for (let i = 0; i < dartCount; i++) {
            const dmg = roll(spellDamage.damage_dice);
            totalDamage += dmg.total;
            subRolls.push({ natural: dmg.groups[0]?.rolls[0] ?? dmg.total, modifier: dmg.modifier, total: dmg.total, formula: spellDamage.damage_dice });
        }

        if (targetEnemy) {
            const applied = applyEnemyDamage(targetEnemy, totalDamage, spellDamage.damage_type, false, state, collector);
            collector.add({
                type: 'damage', attacker: caster.name, target: targetEnemy.name, spell: spell.name,
                amount: applied.damage, formula: `${dartCount}x(${spellDamage.damage_dice})`,
                hp: targetEnemy.hp, hp_max: targetEnemy.hp_max, killed: targetEnemy.hp <= 0, subRolls,
            });
            collector.text(`${caster.name} casts ${spell.name}! ${dartCount} darts strike ${targetEnemy.name} for ${applied.damage} ${spellDamage.damage_type} damage${applied.note}. ${targetEnemy.name} HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetEnemy.name} is slain!` : ''}`);
            syncNpcFromEnemy(state, targetEnemy, collector);
        } else if (targetChar) {
            collector.text(`${caster.name} casts ${spell.name}! ${dartCount} darts strike ${targetChar.name} for ${totalDamage} ${spellDamage.damage_type} damage.`);
            damagePC(targetChar, totalDamage, false, state, deps, collector);
            if (totalDamage > 0 && isAlive(targetChar)) {
                await checkConcentration(targetChar, totalDamage, state, deps, collector);
            }
        }
        return true;
    }

    // ── Spell Attack Roll (Fire Bolt, Ray of Frost, Guiding Bolt, Inflict Wounds, Spiritual Weapon, Scorching Ray) ──
    if (spell.attack_type) {
        if (spell.index === 'spiritual-weapon' && !isSpiritualWeaponRepeat) {
            addActiveEffect(state, caster.id, {
                id: 'spiritual-weapon', spell: spell.index, spellName: spell.name, casterId: caster.id,
                slotLevel: spentLevel, detail: scaledDamageDice,
            });
        }
        const attackDice = isSpiritualWeaponRepeat ? (existingSpiritualWeapon!.detail ?? scaledDamageDice) : scaledDamageDice;
        const rayCount = spellDamage.dart_count
            ? spellDamage.dart_count + (spellDamage.upcast_darts ?? 0) * Math.max(0, spentLevel - spell.level)
            : 1;
        const isRangedSpell = spell.attack_type === 'ranged';
        const spellAttackBonus = spellMod + prof;

        for (let ray = 0; ray < rayCount; ray++) {
            if (ray > 0 && targetEnemy && targetEnemy.hp <= 0) {
                const remaining = enemiesStanding(state);
                if (remaining.length === 0) break;
                targetEnemy = remaining[0];
            }
            const baseTargetAC = targetEnemy ? targetEnemy.ac : getEffectiveAc(targetChar!, state);
            const targetDisplayName = targetEnemy?.name || targetChar?.name || targetName || 'the target';
            const targetId = targetEnemy?.id ?? targetChar?.id ?? '';
            let coverBonus = 0;
            let cover: CoverLevel = 'none';
            let rangedDis = false;
            if (grid && grid.tokens[caster.id] && grid.tokens[targetId]) {
                const { livingIds, sides } = buildLivingCombatantMap(state.combat!, characters);
                const los = checkLineOfSightAndCover(grid, grid.tokens[caster.id], grid.tokens[targetId], livingIds, [caster.id, targetId]);
                cover = los.cover;
                coverBonus = los.coverBonus;
                if (isRangedSpell) {
                    rangedDis = hasHostileWithin5Ft(grid, caster.id, caster.auto_combat ? 'ally' : 'pc', livingIds, sides, state);
                }
            }
            const targetAC = baseTargetAC + coverBonus;

            const atkMode = consumeAttackMode(state, caster.id, targetId, { ranged: isRangedSpell, extraDisadvantage: rangedDis });
            const atkRoll = rollD20(atkMode.mode);
            const blessDice = getAttackSaveBonusDice(state, caster.id);
            const blessBonus = blessDice ? roll(blessDice).total : 0;
            const totalMod = spellAttackBonus + blessBonus;
            const atkTotal = atkRoll.natural + totalMod;
            const isMiss = atkRoll.natural === 1;
            const hit = atkRoll.natural === 20 || (!isMiss && atkTotal >= targetAC);
            const isCrit = atkRoll.natural === 20 || (hit && atkMode.autoCrit);

            collector.add({
                type: 'attack', attacker: caster.name, target: targetDisplayName,
                ranged: isRangedSpell,
                ...(cover !== 'none' ? { cover } : {}),
                roll: atkRoll.natural, modifier: totalMod, total: atkTotal,
                ...rolledFaces(atkRoll),
                ac: targetAC, hit, crit: isCrit, fumble: isMiss, spell: spell.name,
            });

            const rayTag = rayCount > 1 ? ` [Ray ${ray + 1}/${rayCount}]` : '';
            if (!hit) {
                collector.add({ type: 'miss', attacker: caster.name, target: targetDisplayName });
                collector.text(`${caster.name} casts ${spell.name}${rayTag} at ${targetDisplayName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalMod}) vs AC ${targetAC}. MISS.`);
                continue;
            }

            const dmgRoll = roll(attackDice);
            const modBonus = spellDamage.add_modifier ? spellMod : 0;
            const rawDamage = Math.max(1, (isCrit ? critDamage(dmgRoll) : dmgRoll.total) + modBonus);
            const effectNotes: string[] = [];

            if (spell.index === 'guiding-bolt') {
                addActiveEffect(state, targetId, {
                    id: 'guiding-bolt', spell: spell.index, spellName: spell.name, casterId: caster.id,
                    slotLevel: spentLevel, grantNextAttackAdvantage: true, expiresOnCasterTurn: 'end',
                });
                effectNotes.push('next attack against target has advantage');
            } else if (spell.index === 'ray-of-frost') {
                addActiveEffect(state, targetId, {
                    id: 'ray-of-frost', spell: spell.index, spellName: spell.name, casterId: caster.id,
                    slotLevel: spentLevel, slowedNote: '-10 ft speed', expiresOnCasterTurn: 'start',
                });
                effectNotes.push('speed reduced by 10 ft');
            }

            const extraSuffix = effectNotes.length ? ` (${effectNotes.join('; ')})` : '';
            const formulaStr = modBonus > 0 ? `${attackDice}+${modBonus}` : attackDice;

            if (targetEnemy) {
                const applied = applyEnemyDamage(targetEnemy, rawDamage, spellDamage.damage_type, isCrit, state, collector);
                collector.add({
                    type: 'damage', attacker: caster.name, target: targetDisplayName, spell: spell.name,
                    amount: applied.damage, formula: formulaStr,
                    hp: targetEnemy.hp, hp_max: targetEnemy.hp_max, killed: targetEnemy.hp <= 0,
                    subRolls: buildSubRolls(dmgRoll),
                });
                collector.text(`${caster.name} casts ${spell.name}${rayTag} at ${targetDisplayName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalMod}) vs AC ${targetAC}. ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${applied.damage} ${spellDamage.damage_type} damage${applied.note}${extraSuffix}. ${targetDisplayName} HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetDisplayName} is slain!` : ''}`);
                syncNpcFromEnemy(state, targetEnemy, collector);
            } else if (targetChar) {
                collector.text(`${caster.name} casts ${spell.name}${rayTag} at ${targetDisplayName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${totalMod}) vs AC ${targetAC}. ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${rawDamage} ${spellDamage.damage_type} damage${extraSuffix}.`);
                damagePC(targetChar, rawDamage, isCrit, state, deps, collector);
                if (rawDamage > 0 && isAlive(targetChar)) {
                    await checkConcentration(targetChar, rawDamage, state, deps, collector);
                }
            }
        }
        return true;
    }

    // ── Saving throw (Burning Hands, Sacred Flame, Thunderwave, Fireball, Lightning Bolt) ──
    if (spell.dc) {
        if (gridAoePlan) {
            collector.add({
                type: 'aoe', caster: caster.name, spell: spell.name,
                shape: gridAoePlan.shape, sizeFt: gridAoePlan.sizeFt,
                origin: gridAoePlan.origin, targetPoint: gridAoePlan.targetPoint, tiles: gridAoePlan.tiles,
            });
        }
        const saveAbility = spell.dc.type.toLowerCase() as Ability;
        const halfOnSave = (spell.dc.on_success || '').toLowerCase().includes('half');
        const ignoresCover = spell.index === 'sacred-flame';
        const dmgRoll = roll(scaledDamageDice);
        const sculptTag = isEvocationSculpt ? ' (Sculpt Spells protects allies)' : '';
        const aoeTag = gridAoePlan
            ? ` [${gridAoePlan.sizeFt} ft ${gridAoePlan.shape} at ${formatCoord(gridAoePlan.targetPoint)} — ${gridAoePlan.tiles.length} squares]`
            : '';
        collector.text(`${caster.name} casts ${spell.name}${aoeTag}! DC ${saveDC} ${spell.dc.type.toUpperCase()} save. Damage: ${dmgRoll.total} ${spellDamage.damage_type} (${halfOnSave ? 'half' : 'no damage'} on save)${sculptTag}. ${spell.desc}`);

        const damageAfterSave = (saved: boolean) => saved ? (halfOnSave ? Math.floor(dmgRoll.total / 2) : 0) : dmgRoll.total;
        const dexCoverBonusFor = (targetId: string): number => {
            if (!grid || saveAbility !== 'dex' || ignoresCover) return 0;
            const origin = gridAoePlan ? gridAoePlan.origin : grid.tokens[caster.id];
            const tPos = grid.tokens[targetId];
            if (!origin || !tPos) return 0;
            const { livingIds } = buildLivingCombatantMap(state.combat!, characters);
            return checkLineOfSightAndCover(grid, origin, tPos, livingIds, [caster.id, targetId]).coverBonus;
        };

        const applyToEnemy = (enemy: Enemy) => {
            const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;
            const coverBonus = dexCoverBonusFor(enemy.id);
            const saveMod = (monster ? abilityModifier(monster[saveAbility]) : 0) + coverBonus;
            const condSave = getConditionSaveEffect(state, enemy.id, saveAbility);
            let saveRollNum = 0;
            let saveTotal = 0;
            let saved = false;
            if (!condSave.autoFail) {
                const r = rollD20(condSave.disadvantage ? 'disadvantage' : 'normal');
                saveRollNum = r.natural;
                saveTotal = r.natural + saveMod;
                saved = saveTotal >= saveDC;
            }
            const rawFinal = damageAfterSave(saved);
            const applied = applyEnemyDamage(enemy, rawFinal, spellDamage.damage_type, false, state, collector);
            collector.add({ type: 'save', target: enemy.name, ability: saveAbility, dc: saveDC, roll: saveRollNum, modifier: saveMod, total: saveTotal, saved });
            collector.add({
                type: 'damage', attacker: caster.name, target: enemy.name, spell: spell.name,
                amount: applied.damage, formula: scaledDamageDice,
                hp: enemy.hp, hp_max: enemy.hp_max, killed: enemy.hp <= 0,
                subRolls: buildSubRolls(dmgRoll),
            });
            const coverNote = coverBonus > 0 ? ' (+2 cover)' : '';
            collector.text(`${enemy.name} ${saved ? 'SAVES' : 'FAILS'} (rolled ${saveTotal}${coverNote}) — takes ${applied.damage} damage${applied.note}. HP: ${enemy.hp}/${enemy.hp_max}.${enemy.hp <= 0 ? ` ${enemy.name} is slain!` : ''}`);
            syncNpcFromEnemy(state, enemy, collector);
        };

        const applyToPc = async (targetPc: CampaignCharacter) => {
            if (isEvocationSculpt && targetPc.id !== caster.id) {
                collector.add({ type: 'save', target: targetPc.name, ability: saveAbility, dc: saveDC, roll: 20, modifier: 0, total: 20, saved: true });
                collector.text(`Sculpt Spells protects ${targetPc.name}: automatic save and 0 damage from ${spell.name}.`);
                return;
            }
            if (gridAoePlan && targetPc.id !== caster.id && !targetPc.auto_combat) {
                await requestPlayerRoll(deps, targetPc, `${saveAbility.toUpperCase()} saving throw against ${spell.name}`, 'd20 saving throw');
            }
            const coverBonus = dexCoverBonusFor(targetPc.id);
            const save = rollPcSave(targetPc, saveAbility, saveDC - coverBonus, state);
            const effectiveTotal = save.total + coverBonus;
            const rawDamage = damageAfterSave(save.saved);
            const rageResisted = rawDamage > 0 && (state.raging?.includes(targetPc.id) ?? false) && isPhysicalDamage(spellDamage.damage_type);
            const finalDamage = rageResisted ? Math.floor(rawDamage / 2) : rawDamage;
            collector.add({ type: 'save', target: targetPc.name, ability: saveAbility, dc: saveDC, ...save, modifier: save.modifier + coverBonus, total: effectiveTotal });
            collector.add({
                type: 'damage', attacker: caster.name, target: targetPc.name, spell: spell.name,
                amount: finalDamage, formula: scaledDamageDice,
                hp: Math.max(0, getEffectiveHp(targetPc) - finalDamage), hp_max: targetPc.hp_max ?? 0,
            });
            const coverNote = coverBonus > 0 ? ' (+2 cover)' : '';
            collector.text(`${targetPc.name} ${save.saved ? 'SAVES' : 'FAILS'} (rolled ${effectiveTotal}${coverNote}) — takes ${finalDamage} damage${rageResisted ? ' (halved by Rage)' : ''}.`);
            if (finalDamage > 0) {
                damagePC(targetPc, finalDamage, false, state, deps, collector);
                if (isAlive(targetPc)) await checkConcentration(targetPc, finalDamage, state, deps, collector);
            }
        };

        if (gridAoePlan) {
            if (gridAoePlan.enemiesInAoe.length === 0 && gridAoePlan.pcsInAoe.length === 0) {
                collector.text(`No creatures are caught inside the ${gridAoePlan.sizeFt} ft ${gridAoePlan.shape}!`);
                return true;
            }
            for (const enemy of gridAoePlan.enemiesInAoe) applyToEnemy(enemy);
            for (const pc of gridAoePlan.pcsInAoe) await applyToPc(pc);
            return true;
        }

        if (targetEnemy) {
            applyToEnemy(targetEnemy);
            return true;
        }
        if (targetChar) {
            await applyToPc(targetChar);
            return true;
        }

        // No specific target → area effect: every living enemy
        for (const enemy of enemiesStanding(state)) applyToEnemy(enemy);
        return true;
    }

    // Fallback: damage spell with neither attack roll nor save
    const dmgRoll = roll(scaledDamageDice);
    collector.text(`${caster.name} casts ${spell.name} for ${dmgRoll.total} ${spellDamage.damage_type} damage. ${spell.desc}`);
    return true;
}
