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
import type {
    Ability, CampaignCharacter, CharacterInventory, CharacterStats, CombatState, CombatantEntry, Enemy, GameState, DyingState,
} from '../types';
import { roll, randomFloat, type RollResult } from '../dice';
import { requestPlayerRoll, type PlayerRollHost } from '../player-roll';
import { CombatEventCollector, type CombatEvent, type InitiativeEntry, type InitiativeRequest, type SubRoll } from '../events';
import {
    findSpellByName, getMonster, getProficiencyBonus, getSpell, getSpellcastingAbility, getWeapon, getWeaponAbility,
    type SrdMonsterAction,
} from '../srd';
import { allyCombatSpeechAllowed, effectiveAllyChattiness, type NpcBrain, type NpcDecision } from '../npc/brain';
import {
    isProficientInSave, rageDamageBonus, sneakAttackDice,
} from '../class-features';
import { abilityModifier, calculateHpMax, getMod, xpForNextLevel } from './character';
import { ensureNpcState, findNpcHere, npcToEnemy, syncNpcFromEnemy } from './npc';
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
    return allRolls.length > 1 ? allRolls : undefined;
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

// ── Saving Throws ────────────────────────────────────────────────────

/** Roll a saving throw for a PC, adding proficiency and advantage (Rage STR / Danger Sense DEX). */
export function rollPcSave(
    char: CampaignCharacter, ability: Ability, dc: number, state?: GameState,
): { roll: number; modifier: number; total: number; saved: boolean; rolls?: number[]; rollMode?: RollMode } {
    const abilityMod = getMod(char.stats, ability);
    const profBonus = isProficientInSave(char.class, ability) ? getProficiencyBonus(char.level || 1) : 0;
    const modifier = abilityMod + profBonus;
    const rageAdv = ability === 'str' && (state?.raging?.includes(char.id) ?? false);
    const dangerSenseAdv = ability === 'dex' && (char.class ?? '').toLowerCase() === 'barbarian' && (char.level || 1) >= 2;
    const r = rollD20(rageAdv || dangerSenseAdv ? 'advantage' : 'normal');
    const total = r.natural + modifier;
    return { roll: r.natural, modifier, total, saved: total >= dc, ...rolledFaces(r) };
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
    const nextState = { ...state, dyingPCs: { ...state.dyingPCs } };
    clearDying(nextState, char.id);
    clearRage(nextState, char.id);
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
    const ac = char.stats ? deriveAc(char.stats, inventory, char.class) : 10;
    deps.db.transaction(() => {
        deps.db.markCharacterDead(char.id);
        deps.db.updateCharacter(char.id, { inventory, ac });
        if (deps.campaignId) deps.db.saveGameState(deps.campaignId, nextState);
    });
    state.groundItems = nextState.groundItems;
    state.dyingPCs = nextState.dyingPCs;
    if (nextState.raging) state.raging = nextState.raging;
    else delete state.raging;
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
 * - HP drops to 0: enters dying state.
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

// ── Attacks ──────────────────────────────────────────────────────────

/** Attack details from the equipped weapon (SRD lookup), or an unarmed strike. */
export function getAttackDetails(char: CampaignCharacter): {
    damageDice: string;
    ability: 'str' | 'dex';
    attackBonus: number;
    weaponName: string;
    ranged: boolean;
} {
    const weaponIndex = char.inventory?.equipped?.weapon;
    const prof = getProficiencyBonus(char.level || 1);

    if (weaponIndex) {
        const weapon = getWeapon(weaponIndex);
        if (weapon) {
            const ability = getWeaponAbility(weapon, char.stats);
            return {
                damageDice: weapon.damage.damage_dice,
                ability,
                attackBonus: getMod(char.stats, ability) + prof,
                weaponName: weapon.name,
                ranged: weapon.weapon_range === 'Ranged',
            };
        }
    }

    return { damageDice: '1', ability: 'str', attackBonus: getMod(char.stats, 'str') + prof, weaponName: 'Unarmed Strike', ranged: false };
}

/** A basic NPC weapon attack (also the fallback when the brain has no decision). */
function resolveNpcAttack(
    enemy: Enemy, target: CampaignCharacter, action: SrdMonsterAction | undefined,
    state: GameState, deps: CombatDeps, collector: CombatEventCollector,
): void {
    const atkBonus = action?.attack_bonus ?? enemy.attack_bonus;
    const damageDice = action?.damage_dice ?? enemy.damage;
    const withAction = action?.name ? ` with ${action.name}` : '';
    const targetAC = target.ac ?? 10;

    const atkRoll = rollD20(consumeAttackMode(state.combat, enemy.id, target.id));
    const atkTotal = atkRoll.natural + atkBonus;
    const isCrit = atkRoll.natural === 20;
    const isFumble = atkRoll.natural === 1;
    const hit = isCrit || (!isFumble && atkTotal >= targetAC);

    collector.add({
        type: 'attack', attacker: enemy.name, target: target.name,
        ranged: /^Ranged Weapon Attack/i.test(action?.desc ?? ''),
        roll: atkRoll.natural, modifier: atkBonus, total: atkTotal,
        ...rolledFaces(atkRoll),
        ac: targetAC, hit, fumble: isFumble, crit: isCrit,
    });

    if (!hit) {
        collector.add({ type: 'miss', attacker: enemy.name, target: target.name });
        collector.text(`${enemy.name} attacks ${target.name}${withAction}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atkBonus}) vs AC ${targetAC}. MISS.`);
        return;
    }

    const dmgRoll = roll(damageDice);
    const rawDamage = Math.max(1, isCrit ? critDamage(dmgRoll) : dmgRoll.total);
    const rageResisted = (state.raging?.includes(target.id) ?? false) && isPhysicalDamage(action?.damage_type);
    const damage = rageResisted ? Math.floor(rawDamage / 2) : rawDamage;
    const consequences = new CombatEventCollector();
    const result = damage > 0
        ? damagePC(target, damage, isCrit, state, deps, consequences)
        : { hp: getEffectiveHp(target), died: false };

    const resistNote = rageResisted ? ` (halved from ${rawDamage} by Rage)` : '';
    collector.add({
        type: 'damage', attacker: enemy.name, target: target.name,
        amount: damage, formula: damageDice, hp: result.hp, hp_max: target.hp_max ?? 0, killed: result.died,
        subRolls: buildSubRolls(dmgRoll),
    });
    collector.text(`${enemy.name} attacks ${target.name}${withAction}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atkBonus}) vs AC ${targetAC}. ${isCrit ? 'CRITICAL HIT' : 'HIT'} for ${damage} damage${resistNote}. ${target.name} HP: ${result.hp}/${target.hp_max ?? 0}.`);
    collector.append(consequences);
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

function clearTurnFlags(combat: CombatState, combatantId: string): void {
    if (combat.dodging?.length) combat.dodging = combat.dodging.filter(id => id !== combatantId);
    if (combat.reckless?.length) combat.reckless = combat.reckless.filter(id => id !== combatantId);
    if (combat.actionSurged?.length) combat.actionSurged = combat.actionSurged.filter(id => id !== combatantId);
    combat.bonusActionUsed = false;
    combat.sneakAttackUsed = false;
}

/** Compute advantage/disadvantage for an attack and consume any one-shot Help bonus. */
function consumeAttackMode(
    combat: CombatState | null,
    attackerId: string,
    targetId: string,
    opts?: { recklessAttacker?: boolean },
): RollMode {
    if (!combat?.active) return 'normal';
    const helped = combat.helped?.includes(attackerId) ?? false;
    const recklessSelf = !!opts?.recklessAttacker && (combat.reckless?.includes(attackerId) ?? false);
    const recklessTarget = combat.reckless?.includes(targetId) ?? false;
    const hasAdv = helped || recklessSelf || recklessTarget;
    const hasDis = combat.dodging?.includes(targetId) ?? false;
    if (helped && combat.helped) combat.helped = combat.helped.filter(id => id !== attackerId);
    if (hasAdv && hasDis) return 'normal'; // 5e: advantage and disadvantage cancel out
    if (hasAdv) return 'advantage';
    if (hasDis) return 'disadvantage';
    return 'normal';
}

/** A critical hit doubles the damage dice, not the flat bonus. */
function critDamage(dmg: RollResult): number {
    return dmg.total * 2 - dmg.modifier;
}

/** Run one enemy turn: ask the brain, fall back to a weapon attack. */
async function resolveNpcTurn(
    enemy: Enemy, characters: CampaignCharacter[], state: GameState, deps: CombatDeps, collector: CombatEventCollector,
): Promise<void> {
    const livingPCs = characters.filter(isAlive);
    if (livingPCs.length === 0) {
        collector.text(`${enemy.name} has no targets.`);
        return;
    }

    const combat = state.combat!;
    const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;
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
        let target = pickNpcTarget(livingPCs);
        if (decision?.target) {
            const q = decision.target.toLowerCase();
            const found = livingPCs.find(c => c.name.toLowerCase().includes(q));
            if (found) target = found;
        }

        let chosenAction: SrdMonsterAction | undefined;
        const hasCustomAttack = !!enemy.npcId && !!monster?.actions?.[0]
            && (enemy.attack_bonus !== monster.actions[0].attack_bonus || enemy.damage !== monster.actions[0].damage_dice);
        if (!hasCustomAttack) {
            if (decision?.actionName && monster) {
                const wanted = decision.actionName.toLowerCase();
                chosenAction = monster.actions.find(a => a.name.toLowerCase() === wanted);
            }
            if (!chosenAction && monster?.actions?.length) chosenAction = monster.actions[0];
        }

        resolveNpcAttack(enemy, target, chosenAction, state, deps, collector);
    } else if (decision.action === 'dodge') {
        markDodging(state, enemy.id);
        collector.text(`${enemy.name} takes the Dodge action. Attacks against ${enemy.name} have disadvantage until next turn.`);
    } else if (decision.action === 'disengage') {
        collector.text(`${enemy.name} disengages and retreats.`);
    } else if (decision.action === 'dash') {
        collector.text(`${enemy.name} dashes.`);
    } else if (decision.action === 'skip') {
        collector.text(`${enemy.name} does nothing.`);
    }
}

/** Run one AI-controlled ally turn: ask the brain, fall back to a weapon attack. */
async function resolveAllyTurn(
    char: CampaignCharacter, state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
): Promise<void> {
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
            return;
        }
        fellThroughFromCast = true;
    }
    if (decision?.action === 'dodge') {
        emitSpeech(decision.speech ?? fallbackSpeech("I'm taking the Dodge action!"), decision.tone);
        markDodging(state, char.id);
        collector.text(`${char.name} takes the Dodge action. Attacks against ${char.name} have disadvantage until next turn.`);
        return;
    }
    if (decision?.action === 'disengage') {
        emitSpeech(decision.speech ?? fallbackSpeech("I'm disengaging and falling back!"), decision.tone);
        collector.text(`${char.name} disengages and retreats.`);
        return;
    }
    if (decision?.action === 'skip') {
        emitSpeech(decision.speech, decision.tone);
        collector.text(`${char.name} holds their action.`);
        return;
    }

    // Attack (default / fallback)
    let target = pickAllyTarget(livingEnemies);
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
    const meleeStr = isMeleeStrAttack(char, atk.ability);
    const atkRoll = rollD20(consumeAttackMode(state.combat, char.id, target.id, { recklessAttacker: meleeStr }));
    const atkTotal = atkRoll.natural + atk.attackBonus;
    const isCrit = atkRoll.natural === 20;
    const isMiss = atkRoll.natural === 1;
    const hit = isCrit || (!isMiss && atkTotal >= target.ac);

    collector.add({
        type: 'attack', attacker: char.name, target: target.name,
        ranged: atk.ranged,
        roll: atkRoll.natural, modifier: atk.attackBonus, total: atkTotal,
        ...rolledFaces(atkRoll),
        ac: target.ac, hit, fumble: isMiss, crit: isCrit,
    });

    if (!hit) {
        collector.add({ type: 'miss', attacker: char.name, target: target.name });
        collector.text(`${char.name} attacks ${target.name} with ${atk.weaponName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atk.attackBonus}) vs AC ${target.ac}. MISS.`);
        return;
    }

    const abilityMod = getMod(char.stats, atk.ability);
    const dmgRoll = roll(atk.damageDice);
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

    let damage = (isCrit ? dmgRoll.total * 2 : dmgRoll.total) + abilityMod + rageBonus + sneakDmg;
    damage = Math.max(1, damage);

    target.hp = Math.max(0, target.hp - damage);

    const extras: string[] = [];
    if (rageBonus > 0) extras.push(`+${rageBonus} Rage`);
    if (sneakDmg > 0) extras.push(`+${sneakDmg} Sneak Attack (${sneakDiceStr})`);
    const extraNote = extras.length ? ` (${extras.join(', ')})` : '';

    collector.add({
        type: 'damage', attacker: char.name, target: target.name,
        amount: damage, formula: sneakDiceStr ? `${atk.damageDice}+${sneakDiceStr}` : atk.damageDice,
        hp: target.hp, hp_max: target.hp_max, killed: target.hp <= 0,
        subRolls: subRolls.length > 1 ? subRolls : undefined,
    });
    collector.text(`${char.name} attacks ${target.name} with ${atk.weaponName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atk.attackBonus}) vs AC ${target.ac}. HIT for ${damage} damage${extraNote}. ${target.name} HP: ${target.hp}/${target.hp_max}.${target.hp <= 0 ? ` ${target.name} is slain!` : ''}`);
    syncNpcFromEnemy(state, target, collector);
}

// ── Turn flow ────────────────────────────────────────────────────────

/** Standard 5e CR → XP table for custom enemies without an SRD entry. */
const CR_TO_XP: Record<number, number> = {
    0: 10, 0.125: 25, 0.25: 50, 0.5: 100,
    1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800,
    6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900,
};

function enemyXp(e: Enemy): number {
    const monster = e.srd_index ? getMonster(e.srd_index) : undefined;
    if (monster?.xp != null) return monster.xp;
    return CR_TO_XP[e.cr] ?? Math.floor(e.cr * 200);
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
function finishCombat(state: GameState): void {
    const combat = state.combat!;
    for (const enemy of combat.enemies) syncNpcFromEnemy(state, enemy);
    combat.active = false;
    delete state.raging;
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

/** Run NPC/ally/dying/autopilot turns until it's an active PC's turn or combat ends. */
async function runNpcTurns(state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector): Promise<void> {
    const combat = state.combat!;
    debug(`[npc] runNpcTurns round=${combat.round} turn=${combat.currentTurn}`);
    const autopilot = autopilotIds(combat, characters, deps.playerAway);

    while (true) {
        const current = combat.initiative[combat.currentTurn];
        if (!current) break;
        // Start of this combatant's turn: previous-round Dodge expires.
        clearTurnFlags(combat, current.id);

        // Dying/dead PCs are auto-resolved, not prompted. Only stop for an ACTIVE PC whose player is here.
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
            finishCombat(state);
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
        // Enemies have no DEX in scene data; attack_bonus/2 is the existing proxy.
        ...enemies.map(e => ({ id: e.id, name: e.name, characterType: 'npc' as const, modifier: Math.floor(e.attack_bonus / 2) })),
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
 * events, and run automatic turns up to the first PC who can act. Mutates `state`.
 * Returns false if there's nothing to fight.
 */
export async function beginCombat(
    state: GameState, characters: CampaignCharacter[], enemies: Enemy[],
    deps: CombatDeps, collector: CombatEventCollector,
): Promise<void> {
    const combatEnemies = enemies.map(e => ({ ...e }));
    initPartyHp(characters, deps);

    const partyStatus: CombatEvent = {
        type: 'party_status',
        members: characters.map(c => ({ name: c.name, hp: getEffectiveHp(c), hp_max: getEffectiveHpMax(c), ac: c.ac ?? 10 })),
    };
    const enemyStatus: CombatEvent = {
        type: 'enemy_status',
        enemies: combatEnemies.map(e => ({ name: e.name, hp: e.hp, hp_max: e.hp_max, ac: e.ac })),
    };
    const { order, entries } = await rollInitiative(characters, combatEnemies, deps, [{ type: 'combat_start', round: 1 }, partyStatus, enemyStatus]);
    state.combat = { active: true, round: 1, initiative: order, currentTurn: 0, enemies: combatEnemies, log: [] };

    collector.add({ type: 'combat_start', round: 1 });
    collector.text('COMBAT BEGINS! Round 1.');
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
): Promise<void> {
    await beginCombat(state, characters, state.enemies, deps, collector);
    deps.db.saveGameState(campaignId, state);
}

/**
 * Shared turn advancement for any player action that consumes a combat turn
 * (unit_action, use_consumable, stabilize, Action-cost class features).
 * If the actor has Action Surge queued, consumes it and keeps their turn
 * (returning `'surged'` so the caller leaves the message's action unlocked).
 * Otherwise advances initiative, checks for combat end, runs NPC turns up to
 * the next PC, and prompts them.
 */
export async function advancePlayerTurn(
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
): Promise<'advanced' | 'surged'> {
    const combat = state.combat;
    if (!combat?.active) return 'advanced';

    if (checkCombatEnd(combat, characters, deps, collector)) {
        finishCombat(state);
        return 'advanced';
    }

    const current = combat.initiative[combat.currentTurn];
    if (current && combat.actionSurged?.includes(current.id)) {
        combat.actionSurged = combat.actionSurged.filter(id => id !== current.id);
        collector.add({ type: 'turn_prompt', name: current.name, characterType: current.type });
        collector.text(`Action Surge: ${current.name} gets another Action this turn!`);
        return 'surged';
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
    const dexProxy = Math.floor(added.attack_bonus / 2);
    const total = initRoll.total + dexProxy;
    const entry: CombatantEntry = { id: added.id, name: added.name, type: 'npc', initiative: total };

    // Insert in descending initiative order (ties go PCs > allies > enemies).
    let insertAt = combat.initiative.findIndex(e => e.initiative < total);
    if (insertAt === -1) insertAt = combat.initiative.length;
    combat.initiative.splice(insertAt, 0, entry);
    if (insertAt <= combat.currentTurn) combat.currentTurn++;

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

    const npcState = ensureNpcState(state, npc);
    npcState.hostile = true;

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

/**
 * Resolve a weapon attack by a party member. Returns false when nothing happened
 * (no target, or no one by that name), so the caller doesn't spend the turn.
 */
export async function resolveAttack(
    attacker: CampaignCharacter, targetName: string | undefined,
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
): Promise<boolean> {
    if (!targetName) {
        collector.text(`${attacker.name} attacks... nothing? Specify a target.`);
        return false;
    }

    let targetEnemy = findEnemyTarget(state, targetName);
    let targetChar: CampaignCharacter | null = null;
    let targetAC: number;
    if (!targetEnemy) {
        const promoted = promoteNpcToEnemy(state, targetName, collector);
        if (promoted.deadMessage) {
            collector.text(`${promoted.deadMessage} Nothing happened; ${attacker.name} can still act.`);
            return false;
        }
        if (promoted.enemy) targetEnemy = promoted.enemy;
    }
    if (targetEnemy) {
        targetAC = targetEnemy.ac;
    } else {
        targetChar = findCharacter(characters, targetName);
        if (!targetChar) {
            collector.text(noSuchTarget(attacker.name, targetName, state));
            return false;
        }
        targetAC = targetChar.ac ?? 10;
    }

    const atk = getAttackDetails(attacker);
    await requestPlayerRoll(deps, attacker, `Attack ${targetEnemy?.name ?? targetChar?.name ?? targetName}`, `d20 attack + ${atk.damageDice} damage on a hit`);
    const meleeStr = isMeleeStrAttack(attacker, atk.ability);
    const targetId = targetEnemy?.id ?? targetChar?.id ?? '';
    const atkRoll = rollD20(consumeAttackMode(state.combat, attacker.id, targetId, { recklessAttacker: meleeStr }));
    const atkTotal = atkRoll.natural + atk.attackBonus;
    const isCrit = atkRoll.natural === 20;
    const isMiss = atkRoll.natural === 1;
    const hit = isCrit || (!isMiss && atkTotal >= targetAC);
    const targetDisplayName = targetEnemy?.name || targetChar?.name || targetName;

    collector.add({
        type: 'attack', attacker: attacker.name, target: targetDisplayName,
        ranged: atk.ranged,
        roll: atkRoll.natural, modifier: atk.attackBonus, total: atkTotal,
        ...rolledFaces(atkRoll),
        ac: targetAC, hit, crit: isCrit, fumble: isMiss,
    });

    const rolledLine = `${attacker.name} attacks ${targetDisplayName} with ${atk.weaponName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${atk.attackBonus}) vs AC ${targetAC}.`;
    if (!hit) {
        collector.add({ type: 'miss', attacker: attacker.name, target: targetDisplayName });
        collector.text(`${rolledLine} MISS.`);
        return true;
    }

    const abilityMod = getMod(attacker.stats, atk.ability);
    const dmgRoll = roll(atk.damageDice);
    const rageBonus = meleeStr && (state.raging?.includes(attacker.id) ?? false) ? rageDamageBonus(attacker.level || 1) : 0;
    let sneakDmg = 0;
    let sneakDiceStr = '';
    const subRolls = [...(buildSubRolls(dmgRoll) ?? [])];
    if (
        (attacker.class ?? '').toLowerCase() === 'rogue'
        && isSneakAttackWeapon(attacker)
        && !(state.combat?.sneakAttackUsed)
        && (atkRoll.mode === 'advantage' || (atkRoll.mode !== 'disadvantage' && hasConsciousAlly(characters, attacker.id)))
    ) {
        sneakDiceStr = `${sneakAttackDice(attacker.level || 1)}d6`;
        const saRoll = roll(sneakDiceStr);
        sneakDmg = isCrit ? saRoll.total * 2 : saRoll.total;
        if (state.combat?.active) state.combat.sneakAttackUsed = true;
        const saSubs = buildSubRolls(saRoll);
        if (saSubs) subRolls.push(...saSubs);
    }

    const rawDamage = Math.max(1, (isCrit ? dmgRoll.total * 2 : dmgRoll.total) + abilityMod + rageBonus + sneakDmg);
    const formulaParts = [`${atk.damageDice}+${abilityMod}`];
    if (rageBonus > 0) formulaParts.push(`+${rageBonus} Rage`);
    if (sneakDmg > 0) formulaParts.push(`+${sneakDmg} Sneak Attack (${sneakDiceStr})`);
    const formulaText = formulaParts.join(' ');
    const eventFormula = sneakDiceStr ? `${atk.damageDice}+${sneakDiceStr}` : atk.damageDice;

    if (targetEnemy) {
        targetEnemy.hp = Math.max(0, targetEnemy.hp - rawDamage);
        collector.add({
            type: 'damage', attacker: attacker.name, target: targetDisplayName,
            amount: rawDamage, formula: eventFormula, hp: targetEnemy.hp, hp_max: targetEnemy.hp_max,
            killed: targetEnemy.hp <= 0, subRolls: subRolls.length > 1 ? subRolls : undefined,
        });
        collector.text(`${rolledLine} HIT for ${rawDamage} damage (${formulaText}). ${targetDisplayName} HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetDisplayName} is slain!` : ''}`);
        syncNpcFromEnemy(state, targetEnemy, collector);
    } else if (targetChar) {
        const rageResisted = state.raging?.includes(targetChar.id) ?? false;
        const damage = rageResisted ? Math.floor(rawDamage / 2) : rawDamage;
        const consequences = new CombatEventCollector();
        const result = damage > 0
            ? damagePC(targetChar, damage, isCrit, state, deps, consequences)
            : { hp: getEffectiveHp(targetChar), died: false };
        const resistNote = rageResisted ? ` (halved from ${rawDamage} by Rage)` : '';
        collector.add({
            type: 'damage', attacker: attacker.name, target: targetDisplayName,
            amount: damage, formula: eventFormula, hp: result.hp, hp_max: targetChar.hp_max ?? 0, killed: result.died,
            subRolls: subRolls.length > 1 ? subRolls : undefined,
        });
        collector.text(`${rolledLine} HIT for ${damage} damage (${formulaText})${resistNote}. ${targetDisplayName} HP: ${result.hp}/${targetChar.hp_max ?? 0}.`);
        collector.append(consequences);
    }
    return true;
}

/**
 * Resolve a spell: healing, utility, auto-hit, attack-roll, and saving-throw spells.
 * The target is checked before a slot is spent. Returns false when nothing happened
 * (no slot, no such target, nothing to hit), so the caller doesn't spend the turn.
 */
export async function resolveCast(
    caster: CampaignCharacter, spellName: string, targetName: string | undefined,
    state: GameState, characters: CampaignCharacter[], deps: CombatDeps, collector: CombatEventCollector,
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

    // Find the target first, so a wrong name or an empty room costs nothing.
    let healTarget: CampaignCharacter | null = null;
    let healNpc: ReturnType<typeof findNpcHere> = undefined;
    let targetEnemy: Enemy | null = null;
    let targetNpcToPromote: string | null = null;
    let targetChar: CampaignCharacter | null = null;
    if (spell.healing) {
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
    } else if (spell.damage) {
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
    }

    // Verify the caster knows/has prepared the spell before spending a slot.
    const spellState = db.getSpellState(caster.id) ?? caster.spell_state;
    if (!spellState) {
        collector.text(`${caster.name} cannot cast spells. Nothing happened; ${caster.name} can still act.`);
        return false;
    }
    if (spell.level === 0) {
        if (!spellState.cantrips.includes(spell.index)) {
            const known = spellState.cantrips.map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
            collector.text(`${caster.name} doesn't know the cantrip ${spell.name}. Cantrips: ${known}. Nothing happened; ${caster.name} can still act.`);
            return false;
        }
    } else {
        const available = new Set([...spellState.preparedSpells, ...spellState.knownSpells]);
        if (!available.has(spell.index)) {
            const known = [...available].map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
            collector.text(`${caster.name} doesn't know or have ${spell.name} prepared. Known spells: ${known}. Nothing happened; ${caster.name} can still act.`);
            return false;
        }
        if (!Object.entries(spellState.slots).some(([level, slot]) => Number(level) >= spell.level && slot.used < slot.max)) {
            collector.text(`${caster.name} tries to cast ${spell.name} but has no level ${spell.level} spell slots remaining! Nothing happened; ${caster.name} can still act.`);
            return false;
        }
    }

    // Ask before spending slots or changing HP. An action's damage dice roll with its attack.
    const dice = spell.damage ? `${spell.attack_type ? 'd20 attack + ' : ''}${spell.damage.dart_count ? `${spell.damage.dart_count} × ` : ''}${spell.damage.damage_dice} damage`
        : spell.healing && spell.healing.set_hp == null && spell.healing.healing_dice !== '0' ? `${spell.healing.healing_dice} healing` : null;
    if (dice) await requestPlayerRoll(deps, caster, spell.name, dice);
    if (spell.damage && spell.dc && targetChar) {
        await requestPlayerRoll(deps, targetChar, `${spell.dc.type.toUpperCase()} saving throw against ${spell.name}`, 'd20 saving throw');
    }

    if (spell.level > 0) {
        const spentLevel = db.useSpellSlotAtLeast(caster.id, spell.level);
        if (spentLevel == null) {
            collector.text(`${caster.name} tries to cast ${spell.name} but has no level ${spell.level} spell slots remaining! Nothing happened; ${caster.name} can still act.`);
            return false;
        }
        const upcast = spentLevel > spell.level ? ` (upcasting ${spell.name})` : '';
        collector.text(`${caster.name} expends a level ${spentLevel} spell slot${upcast}.`);
        onCharacterUpdated?.(caster.id);
    }

    // Promote a targeted scene NPC now that the spell is definitely going off.
    if (targetNpcToPromote) {
        targetEnemy = promoteNpcToEnemy(state, targetNpcToPromote, collector).enemy ?? null;
    }

    // ── Healing ──
    if (healTarget && spell.healing) {
        if (spell.healing.set_hp != null) {
            // Revivify-style: clear death, set HP to a fixed value
            const healed = spell.healing.set_hp;
            if (healTarget.died_at != null) {
                db.reviveCharacter(healTarget.id);
                healTarget.died_at = null;
            }
            if (state.dyingPCs?.[healTarget.id]) delete state.dyingPCs[healTarget.id];
            const hpResult = db.modifyHp(healTarget.id, healed - (healTarget.hp_current ?? 0));
            if (hpResult) healTarget.hp_current = hpResult.hp;
            collector.text(`${caster.name} casts ${spell.name} on ${healTarget.name}! ${healTarget.name} returns with ${healed} HP.`);
        } else {
            const healRoll = spell.healing.healing_dice !== '0' ? roll(spell.healing.healing_dice) : { total: 0 };
            let bonus = 0;
            if (spell.healing.add_modifier) {
                const ability = getSpellcastingAbility(caster.class || '');
                if (ability && caster.stats) bonus = getMod(caster.stats, ability);
            }
            const healed = Math.max(1, healRoll.total + bonus);
            const hpResult = healPC(healTarget, healed, state, deps, collector);
            const hp = hpResult?.hp ?? 0;
            const hp_max = hpResult?.hp_max ?? 0;
            const formula = spell.healing.healing_dice + (bonus > 0 ? `+${bonus}` : '');
            collector.add({ type: 'heal', caster: caster.name, target: healTarget.name, amount: healed, formula, hp, hp_max });
            collector.text(`${caster.name} casts ${spell.name} on ${healTarget.name}, restoring ${healed} HP (${formula} = ${healed}). ${healTarget.name} HP: ${hp}/${hp_max}.`);
        }
        onCharacterUpdated?.(healTarget.id);
        return true;
    }

    if (healNpc && spell.healing) {
        const npcState = ensureNpcState(state, healNpc.npc);
        if (spell.healing.set_hp != null) {
            const hp = Math.min(npcState.hp_max, spell.healing.set_hp);
            npcState.status = 'alive';
            npcState.hp = hp;
            collector.text(`${caster.name} casts ${spell.name} on ${healNpc.npc.name}! ${healNpc.npc.name} returns with ${hp} HP.`);
        } else {
            const healRoll = spell.healing.healing_dice !== '0' ? roll(spell.healing.healing_dice) : { total: 0 };
            let bonus = 0;
            if (spell.healing.add_modifier) {
                const ability = getSpellcastingAbility(caster.class || '');
                if (ability && caster.stats) bonus = getMod(caster.stats, ability);
            }
            const healed = Math.max(1, healRoll.total + bonus);
            npcState.hp = Math.min(npcState.hp_max, npcState.hp + healed);
            for (const e of [...state.enemies, ...(state.combat?.enemies ?? [])]) {
                if (e.npcId === healNpc.npc.id) e.hp = npcState.hp;
            }
            const formula = spell.healing.healing_dice + (bonus > 0 ? `+${bonus}` : '');
            collector.add({ type: 'heal', caster: caster.name, target: healNpc.npc.name, amount: healed, formula, hp: npcState.hp, hp_max: npcState.hp_max });
            collector.text(`${caster.name} casts ${spell.name} on ${healNpc.npc.name}, restoring ${healed} HP (${formula} = ${healed}). ${healNpc.npc.name} HP: ${npcState.hp}/${npcState.hp_max}.`);
        }
        return true;
    }

    // ── Utility / buff ──
    if (!spell.damage) {
        collector.text(`${caster.name} casts ${spell.name}. ${spell.desc}`);
        return true;
    }
    const spellDamage = spell.damage;

    // ── Auto-hit (Magic Missile) ──
    if (spell.auto_hit && spellDamage.dart_count) {
        // The checks above guarantee a target here.
        const dartCount = spellDamage.dart_count;
        let totalDamage = 0;
        const subRolls: SubRoll[] = [];
        for (let i = 0; i < dartCount; i++) {
            const dmg = roll(spellDamage.damage_dice);
            totalDamage += dmg.total;
            subRolls.push({ natural: dmg.groups[0]?.rolls[0] ?? dmg.total, modifier: dmg.modifier, total: dmg.total, formula: spellDamage.damage_dice });
        }

        if (targetEnemy) {
            targetEnemy.hp = Math.max(0, targetEnemy.hp - totalDamage);
            collector.add({
                type: 'damage', attacker: caster.name, target: targetEnemy.name, spell: spell.name,
                amount: totalDamage, formula: `${dartCount}x(${spellDamage.damage_dice})`,
                hp: targetEnemy.hp, hp_max: targetEnemy.hp_max, killed: targetEnemy.hp <= 0, subRolls,
            });
            collector.text(`${caster.name} casts ${spell.name}! ${dartCount} darts strike ${targetEnemy.name} for ${totalDamage} ${spellDamage.damage_type} damage. ${targetEnemy.name} HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetEnemy.name} is slain!` : ''}`);
            syncNpcFromEnemy(state, targetEnemy, collector);
        } else if (targetChar) {
            collector.text(`${caster.name} casts ${spell.name}! ${dartCount} darts strike ${targetChar.name} for ${totalDamage} ${spellDamage.damage_type} damage.`);
            damagePC(targetChar, totalDamage, false, state, deps, collector);
        }
        return true;
    }

    const castAbility = getSpellcastingAbility(caster.class || '') || 'int';
    const spellMod = getMod(caster.stats, castAbility);
    const prof = getProficiencyBonus(caster.level || 1);

    // ── Attack roll (Fire Bolt, Ray of Frost) ──
    if (spell.attack_type) {
        // The checks above guarantee a target here.
        const spellAttackBonus = spellMod + prof;
        const targetAC = targetEnemy?.ac ?? targetChar?.ac ?? 10;
        const targetDisplayName = targetEnemy?.name || targetChar?.name || targetName || 'the target';
        const targetId = targetEnemy?.id ?? targetChar?.id ?? '';

        const atkRoll = rollD20(consumeAttackMode(state.combat, caster.id, targetId));
        const atkTotal = atkRoll.natural + spellAttackBonus;
        const isCrit = atkRoll.natural === 20;
        const isMiss = atkRoll.natural === 1;
        const hit = isCrit || (!isMiss && atkTotal >= targetAC);

        collector.add({
            type: 'attack', attacker: caster.name, target: targetDisplayName,
            roll: atkRoll.natural, modifier: spellAttackBonus, total: atkTotal,
            ...rolledFaces(atkRoll),
            ac: targetAC, hit, crit: isCrit, fumble: isMiss, spell: spell.name,
        });

        if (!hit) {
            collector.add({ type: 'miss', attacker: caster.name, target: targetDisplayName });
            collector.text(`${caster.name} casts ${spell.name} at ${targetDisplayName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${spellAttackBonus}) vs AC ${targetAC}. MISS.`);
            return true;
        }

        const dmgRoll = roll(spellDamage.damage_dice);
        const damage = isCrit ? critDamage(dmgRoll) : dmgRoll.total;

        if (targetEnemy) {
            targetEnemy.hp = Math.max(0, targetEnemy.hp - damage);
            collector.add({
                type: 'damage', attacker: caster.name, target: targetDisplayName, spell: spell.name,
                amount: damage, formula: spellDamage.damage_dice,
                hp: targetEnemy.hp, hp_max: targetEnemy.hp_max, killed: targetEnemy.hp <= 0,
                subRolls: buildSubRolls(dmgRoll),
            });
            collector.text(`${caster.name} casts ${spell.name} at ${targetDisplayName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${spellAttackBonus}) vs AC ${targetAC}. HIT for ${damage} ${spellDamage.damage_type} damage. ${targetDisplayName} HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetDisplayName} is slain!` : ''}`);
            syncNpcFromEnemy(state, targetEnemy, collector);
        } else if (targetChar) {
            collector.text(`${caster.name} casts ${spell.name} at ${targetDisplayName}: rolled ${atkTotal} (${formatD20(atkRoll)} +${spellAttackBonus}) vs AC ${targetAC}. HIT for ${damage} ${spellDamage.damage_type} damage.`);
            damagePC(targetChar, damage, isCrit, state, deps, collector);
        }
        return true;
    }

    // ── Saving throw (Burning Hands) — roll damage once, resolve saves per target ──
    if (spell.dc) {
        const saveDC = 8 + spellMod + prof;
        const saveAbility = spell.dc.type.toLowerCase() as keyof CharacterStats;
        const halfOnSave = (spell.dc.on_success || '').toLowerCase().includes('half');
        const dmgRoll = roll(spellDamage.damage_dice);
        collector.text(`${caster.name} casts ${spell.name}! DC ${saveDC} ${spell.dc.type.toUpperCase()} save. Damage: ${dmgRoll.total} ${spellDamage.damage_type} (${halfOnSave ? 'half' : 'no damage'} on save). ${spell.desc}`);

        const damageAfterSave = (saved: boolean) => saved ? (halfOnSave ? Math.floor(dmgRoll.total / 2) : 0) : dmgRoll.total;

        const applyToEnemy = (targetEnemy: Enemy) => {
            // Enemies use their SRD ability score for the save; unknown monsters save at +0.
            const monster = targetEnemy.srd_index ? getMonster(targetEnemy.srd_index) : undefined;
            const saveMod = monster ? abilityModifier(monster[saveAbility]) : 0;
            const saveRoll = roll('1d20');
            const saveTotal = saveRoll.total + saveMod;
            const saved = saveTotal >= saveDC;
            const finalDamage = damageAfterSave(saved);
            targetEnemy.hp = Math.max(0, targetEnemy.hp - finalDamage);
            collector.add({ type: 'save', target: targetEnemy.name, ability: saveAbility, dc: saveDC, roll: saveRoll.total, modifier: saveMod, total: saveTotal, saved });
            collector.add({
                type: 'damage', attacker: caster.name, target: targetEnemy.name, spell: spell.name,
                amount: finalDamage, formula: spellDamage.damage_dice,
                hp: targetEnemy.hp, hp_max: targetEnemy.hp_max, killed: targetEnemy.hp <= 0,
                subRolls: buildSubRolls(dmgRoll),
            });
            collector.text(`${targetEnemy.name} ${saved ? 'SAVES' : 'FAILS'} (rolled ${saveTotal}) — takes ${finalDamage} damage. HP: ${targetEnemy.hp}/${targetEnemy.hp_max}.${targetEnemy.hp <= 0 ? ` ${targetEnemy.name} is slain!` : ''}`);
            syncNpcFromEnemy(state, targetEnemy, collector);
        };

        const applyToPc = (targetPc: CampaignCharacter) => {
            const save = rollPcSave(targetPc, saveAbility, saveDC, state);
            const rawDamage = damageAfterSave(save.saved);
            const rageResisted = rawDamage > 0 && (state.raging?.includes(targetPc.id) ?? false) && isPhysicalDamage(spellDamage.damage_type);
            const finalDamage = rageResisted ? Math.floor(rawDamage / 2) : rawDamage;
            collector.add({ type: 'save', target: targetPc.name, ability: saveAbility, dc: saveDC, ...save });
            collector.add({
                type: 'damage', attacker: caster.name, target: targetPc.name, spell: spell.name,
                amount: finalDamage, formula: spellDamage.damage_dice,
                hp: Math.max(0, getEffectiveHp(targetPc) - finalDamage), hp_max: targetPc.hp_max ?? 0,
            });
            collector.text(`${targetPc.name} ${save.saved ? 'SAVES' : 'FAILS'} (rolled ${save.total}) — takes ${finalDamage} damage${rageResisted ? ' (halved by Rage)' : ''}.`);
            if (finalDamage > 0) damagePC(targetPc, finalDamage, false, state, deps, collector);
        };

        if (targetEnemy) {
            applyToEnemy(targetEnemy);
            return true;
        }
        if (targetChar) {
            applyToPc(targetChar);
            return true;
        }

        // No specific target → area effect: every living enemy (the checks above ensure there's one)
        for (const enemy of enemiesStanding(state)) applyToEnemy(enemy);
        return true;
    }

    // Fallback: damage spell with neither attack roll nor save
    const dmgRoll = roll(spellDamage.damage_dice);
    collector.text(`${caster.name} casts ${spell.name} for ${dmgRoll.total} ${spellDamage.damage_type} damage. ${spell.desc}`);
    return true;
}
