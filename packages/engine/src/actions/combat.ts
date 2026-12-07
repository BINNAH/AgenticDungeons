/**
 * start_combat and unit_action.
 *
 * start_combat: enter combat with enemies in the scene and roll initiative.
 * unit_action: the universal "do something" action (attack, cast, dodge, ...).
 *   Attacking an enemy outside combat starts combat automatically. In combat it
 *   validates turn order, resolves the action, then runs NPC turns.
 */
import { Type } from '@sinclair/typebox';
import { CombatEventCollector } from '../events';
import type { CampaignCharacter, Enemy, GameState } from '../types';
import {
    addTurnMovement, advancePlayerTurn, autoStartCombat, beginCombat, canUseReaction, isAlive, joinActiveCombat,
    markDisengaged, markDodging, markHelped, markReactionUsed, maybeFinishGridTurn, missingAttackTarget,
    promoteNpcToEnemy, resolveAttack, resolveCast, resolveCombatMove, runAutopilotTurns,
} from '../rules/combat';
import {
    buildLivingCombatantMap, coordEq, findGridPath, formatCoord, getCharacterWeaponRange,
    getCombatantSpeed, resolveMoveIntent, truncatePathToBudget,
} from '../rules/grid';
import { addCondition, hasCondition, isIncapacitated, removeCondition } from '../rules/effects';
import { findNpcHere } from '../rules/npc';
import { syncQuests } from '../rules/quests';
import { findSpellByName, getArmor, getMonster } from '../srd';
import { roll } from '../dice';
import { requestPlayerRoll } from '../player-roll';
import { SKILLS, skillModifier } from '../class-features';
import { abilityModifier } from '../rules/character';
import { findByName, findCharacter } from '../util';
import { executeFeatureForCharacter, matchFeatureKey } from './features';
import { checkActor, checkCanAct, readyCombatAction, useAction } from './gates';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult, type ActionContext } from './types';

export const startCombat = defineAction({
    name: 'start_combat',
    label: 'Start Combat',
    description: 'Begin combat with enemies or NPCs currently in the scene. Rolls initiative for all participants and enters combat mode. For a player-declared attack or hostile spell, prefer unit_action directly: it starts combat and resolves the declared action if that character goes first. If combat is already active, naming living NPCs or unengaged enemies at this location pulls them into the fight.',
    parameters: Type.Object({
        enemy_names: Type.Array(Type.String(), { description: 'Names of enemies or NPCs at the current location to fight' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) {
            // Pull newly-hostile scene NPCs or unengaged scene enemies into an ongoing fight.
            const collector = new CombatEventCollector();
            const joined: string[] = [];
            const deadNpcs: string[] = [];
            for (const name of params.enemy_names) {
                const existing = findByName(state.combat.enemies.filter(e => e.hp > 0), name);
                if (existing) continue;
                const sceneEnemy = findByName(state.enemies.filter(e => e.hp > 0), name);
                if (sceneEnemy) {
                    joinActiveCombat(state, sceneEnemy, collector);
                    joined.push(sceneEnemy.name);
                    continue;
                }
                const promoted = promoteNpcToEnemy(state, name, collector);
                if (promoted.deadMessage) deadNpcs.push(promoted.deadMessage);
                else if (promoted.enemy) joined.push(promoted.enemy.name);
            }
            if (joined.length > 0) {
                db.saveGameState(campaignId, state);
                return collectorResult(collector);
            }
            if (deadNpcs.length > 0) return textResult(deadNpcs.join(' '));
            return textResult('Combat is already active!');
        }

        // Pick the requested enemies or living scene NPCs
        const combatEnemies: Enemy[] = [];
        const seenIds = new Set<string>();
        const notFound: string[] = [];
        const deadNpcs: string[] = [];
        for (const name of params.enemy_names) {
            const enemy = findByName(state.enemies, name);
            if (enemy) {
                if (!seenIds.has(enemy.id)) {
                    combatEnemies.push(enemy);
                    seenIds.add(enemy.id);
                }
                continue;
            }
            const promoted = promoteNpcToEnemy(state, name);
            if (promoted.deadMessage) {
                deadNpcs.push(promoted.deadMessage);
            } else if (promoted.enemy) {
                if (!seenIds.has(promoted.enemy.id)) {
                    combatEnemies.push(promoted.enemy);
                    seenIds.add(promoted.enemy.id);
                }
            } else {
                notFound.push(name.toLowerCase());
            }
        }

        if (combatEnemies.length === 0 && deadNpcs.length > 0) {
            return textResult(deadNpcs.join(' '));
        }
        if (combatEnemies.length === 0 && state.enemies.length > 0) {
            // No names matched: fight everything in the scene
            combatEnemies.push(...state.enemies);
        } else if (combatEnemies.length === 0) {
            return textResult(`No enemies in the scene. Spawn or load an encounter first, or name an NPC present here.${notFound.length ? ` Not found: ${notFound.join(', ')}` : ''}`);
        }

        const characters = db.getCampaignCharacters(campaignId);
        if (characters.length === 0) return textResult('No characters in the party!');

        const collector = new CombatEventCollector();
        await beginCombat(state, characters, combatEnemies, ctx, collector);
        const combat = state.combat!;
        const first = combat.initiative[0];
        // Preserve the declared action only while its player's opening turn is
        // still waiting. If anyone acted first, let the player choose again.
        // Never replenish an allowance already spent earlier in this message.
        const canContinue = combat.active && combat.round === 1 && combat.currentTurn === 0
            && first?.type === 'pc'
            && (!ctx.turn || (!ctx.turn.actionUsed && ctx.turn.characterIds.includes(first.id)));
        if (!canContinue) useAction(ctx);

        if (combat.active) {
            const current = combat.initiative[combat.currentTurn];
            collector.add({ type: 'turn_prompt', name: current.name, characterType: current.type });
            collector.text(canContinue
                ? `${current.name} won initiative. If their player already declared an action in this message, resolve it now with the appropriate action tool; do not ask them to repeat it. Otherwise ask ${current.name}'s player what they do.`
                : `${current.name}'s turn. What do you do?`);
        }

        const questSync = syncQuests(db, campaignId, state);
        for (const line of questSync.updates) collector.text(line);
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});

export const unitAction = defineAction({
    name: 'unit_action',
    label: 'Unit Action',
    description: 'A character takes an action: attack, cast a spell, dodge, disengage, dash, help, hide, or stand_up. An attack REQUIRES target: the exact name chosen by the player (e.g. "Goblin 1"). Attacks use the equipped weapon; omit detail and spell_level. For cast, detail is the spell name and spell_level is only for upcasting. Bonus-action spells (e.g. Healing Word, Misty Step, Shield of Faith, Spiritual Weapon) and reaction spells (Shield, Counterspell) do not spend the main Action or end the turn. A declared attack or hostile spell against an enemy or NPC outside combat starts combat automatically: call this directly without start_combat first. It rolls initiative and resolves the declared action if that character goes first; otherwise it asks for a fresh decision.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character performing the action' }),
        action_type: Type.String({ description: 'Action type: "attack", "cast", "dodge", "disengage", "dash", "help", "hide", "stand_up"' }),
        target: Type.Optional(Type.String({ description: 'REQUIRED for attack: exact enemy, NPC, or character name from the game state, matching the player\'s intent. Also supply for targeted spells. Omit only for non-targeted actions.' })),
        detail: Type.Optional(Type.String({ description: 'For cast: spell name. Omit for attack; the engine uses the equipped weapon.' })),
        spell_level: Type.Optional(Type.Integer({ minimum: 1, maximum: 9, description: 'For cast only: optional spell slot level when upcasting. Omit for attacks and cantrips.' })),
    }, {
        // Keep a root object schema for hosts, but require a nonblank target for attacks.
        if: Type.Object({ action_type: Type.String({ pattern: '^[Aa][Tt][Tt][Aa][Cc][Kk]$' }) }),
        then: Type.Object({ target: Type.String({ minLength: 1, pattern: '\\S' }) }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);

        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        // A canceled death-save prompt leaves initiative here. Let that player
        // resume rolling even though unconscious characters cannot take actions.
        if (state.combat?.active && state.combat.initiative[state.combat.currentTurn]?.id === char.id
            && char.died_at == null && (char.hp_current ?? char.hp_max ?? 1) <= 0) {
            const collector = new CombatEventCollector();
            await runAutopilotTurns(state, characters, ctx, collector);
            const questSync = syncQuests(db, campaignId, state);
            for (const line of questSync.updates) collector.text(line);
            db.saveGameState(campaignId, state);
            return collectorResult(collector);
        }
        const cannot = checkCanAct(char);
        if (cannot) return cannot;
        if (isIncapacitated(state, char.id)) {
            return textResult(`${char.name} is incapacitated and cannot take actions or reactions.`);
        }

        const actionType = params.action_type.toLowerCase().replace(/\s+/g, '_');

        // Validate before combat startup/catch-up: a blank name must never pick the first enemy.
        if (actionType === 'attack' && !params.target?.trim()) {
            return textResult(missingAttackTarget(char.name, state));
        }

        // If the model passes a class feature name (e.g. "rage", "second_wind", "turn_undead") to unit_action,
        // route it through use_feature so bonus-action / resource rules apply cleanly.
        if (matchFeatureKey(actionType) || actionType === 'cunning_action' || (actionType === 'feature' && params.detail)) {
            const featName = actionType === 'feature' ? (params.detail ?? '') : actionType;
            return executeFeatureForCharacter(ctx, char, characters, featName, params.target ?? params.detail);
        }

        // Rogue L2+ "hide" in combat uses Cunning Action (bonus action) when bonus action is free.
        if (actionType === 'hide' && (char.class ?? '').toLowerCase() === 'rogue' && (char.level || 1) >= 2
            && state.combat?.active && !state.combat.bonusActionUsed) {
            return executeFeatureForCharacter(ctx, char, characters, 'cunning_hide', params.target);
        }

        const collector = new CombatEventCollector();

        const castSpell = actionType === 'cast' && params.detail ? findSpellByName(params.detail) : undefined;
        const isReactionSpell = actionType === 'cast' && !!castSpell && castSpell.casting_time.toLowerCase().startsWith('1 reaction');
        const isBonusSpell = actionType === 'cast' && !!castSpell && castSpell.casting_time.toLowerCase().startsWith('1 bonus action');

        // Attacking or casting an offensive spell at a scene enemy/NPC outside combat starts combat
        const isHostileCast = actionType === 'cast' && !!castSpell
            && (!!castSpell.damage || (!!castSpell.dc && castSpell.index !== 'sanctuary'))
            && castSpell.index !== 'spirit-guardians';
        const isHostileAction = actionType === 'attack' || isHostileCast;
        let startsCombat = false;
        let openerTargetId: string | undefined;
        if (!state.combat?.active && isHostileAction && params.target) {
            const existingEnemy = findByName(state.enemies, params.target);
            if (existingEnemy) {
                startsCombat = true;
                openerTargetId = existingEnemy.id;
            } else {
                const npcMatch = findNpcHere(state, params.target);
                if (npcMatch) {
                    if (npcMatch.state.status === 'dead') {
                        return textResult(`${npcMatch.npc.name} is already dead.`);
                    }
                    const promoted = promoteNpcToEnemy(state, params.target);
                    startsCombat = true;
                    openerTargetId = promoted.enemy?.id;
                }
            }
        }

        if (startsCombat) {
            const openerMelee = actionType === 'attack' && !getCharacterWeaponRange(char).isRanged;
            const opener = openerTargetId ? { attackerId: char.id, targetId: openerTargetId, melee: openerMelee } : undefined;
            await autoStartCombat(state, characters, campaignId, ctx, collector, opener);

            // The declared action happens only if this character won initiative.
            // If anyone went first, the player re-decides after seeing what happened.
            // AI allies already resolved their initiative-0 turn inside autoStartCombat.
            const combat = state.combat!;
            if (!char.auto_combat && combat.initiative[0]?.id === char.id) {
                const outcome = await resolveUnitAction(ctx, char, params, state, characters, true, collector, { isBonusSpell, isReactionSpell });
                if (outcome === 'advanced') useAction(ctx);
            } else {
                useAction(ctx);
                if (combat.active) {
                    const current = combat.initiative[combat.currentTurn];
                    collector.text(`It's ${current.name}'s turn — ask their player what they do.`);
                }
            }
            const questSync = syncQuests(db, campaignId, state);
            for (const line of questSync.updates) collector.text(line);
            db.saveGameState(campaignId, state);
            return collectorResult(collector);
        }

        const inCombat = state.combat?.active ?? false;
        const isFreeAction = actionType === 'stand_up' || actionType === 'stand';
        if (inCombat) {
            if (isReactionSpell) {
                // Reactions work on ANY turn in combat, once per round until the character's next turn.
                if (!canUseReaction(state, char.id)) {
                    return textResult(`${char.name} has already used their reaction this round.`);
                }
            } else {
                const refused = await readyCombatAction(ctx, state, characters, char, collector);
                if (refused) return refused;
                if (isBonusSpell && state.combat!.bonusActionUsed) {
                    return collectorResult(collector, `${char.name} already used their bonus action this turn.`);
                }
                if (!isBonusSpell && !isFreeAction && state.combat!.grid && state.combat!.actionUsed) {
                    const left = state.combat!.movementRemaining ?? 0;
                    const hint = left >= 5 ? ` ${char.name} still has ${left} ft of movement left (use combat_move or call end_turn).` : ' Call end_turn to finish their turn.';
                    return collectorResult(collector, `${char.name} has already used their Action this turn.${hint}`);
                }
            }
        }

        // A refused action (wrong target, no slot, unknown action_type) spends nothing: same turn, action still available.
        const outcome = await resolveUnitAction(ctx, char, params, state, characters, inCombat, collector, { isBonusSpell, isReactionSpell });
        if (outcome === 'advanced' && inCombat) useAction(ctx);
        const questSync = syncQuests(db, campaignId, state);
        for (const line of questSync.updates) collector.text(line);
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});

/** Resolve the action, then advance the turn if in combat. Returns `'none'` if nothing happened, `'free'`/`'surged'` if the turn stays open, or `'advanced'`. */
async function resolveUnitAction(
    ctx: ActionContext,
    char: CampaignCharacter,
    params: { action_type: string; target?: string; detail?: string; spell_level?: number },
    state: GameState,
    characters: CampaignCharacter[],
    inCombat: boolean,
    collector: CombatEventCollector,
    spellTiming: { isBonusSpell: boolean; isReactionSpell: boolean } = { isBonusSpell: false, isReactionSpell: false },
): Promise<'none' | 'surged' | 'free' | 'advanced'> {
    const actionType = params.action_type.toLowerCase().replace(/\s+/g, '_');

    let acted = true;
    let endsTurn = true;
    switch (actionType) {
        case 'attack':
            acted = await resolveAttack(char, params.target, state, characters, ctx, collector);
            break;
        case 'cast':
            if (!params.detail) {
                collector.text(`${char.name} tries to cast... what spell? Specify spell name in detail.`);
                acted = false;
                break;
            }
            acted = await resolveCast(char, params.detail, params.target, state, characters, ctx, collector, { slotLevel: params.spell_level });
            if (acted && inCombat && state.combat?.active) {
                if (spellTiming.isBonusSpell) {
                    state.combat.bonusActionUsed = true;
                    endsTurn = false;
                    collector.text(`Bonus action used — ${char.name} still has their Action this turn.`);
                } else if (spellTiming.isReactionSpell) {
                    markReactionUsed(state, char.id);
                    endsTurn = false;
                }
            }
            break;
        case 'dodge':
            markDodging(state, char.id);
            collector.text(`${char.name} takes the Dodge action. Attacks against ${char.name} have disadvantage until next turn.`);
            break;
        case 'disengage':
            markDisengaged(state, char.id);
            collector.text(`${char.name} disengages. ${char.name} can move without provoking opportunity attacks this turn.`);
            break;
        case 'dash': {
            const added = inCombat && state.combat?.grid ? addTurnMovement(state, characters, char.id) : 0;
            const total = state.combat?.movementRemaining;
            const extraNote = added > 0 ? ` (+${added} ft, now ${total} ft remaining)` : '';
            collector.text(`${char.name} dashes. Movement speed doubled this turn${extraNote}.`);
            break;
        }
        case 'help': {
            const ally = params.target ? findCharacter(characters, params.target) : characters.find(c => c.id !== char.id && c.died_at == null && (c.hp_current ?? c.hp_max ?? 1) > 0);
            if (ally && ally.id !== char.id) markHelped(state, ally.id);
            collector.text(`${char.name} takes the Help action, giving ${ally?.name || params.target || 'an ally'} advantage on their next ability check or attack.`);
            break;
        }
        case 'stand_up':
        case 'stand': {
            if (!hasCondition(state, char.id, 'prone')) {
                collector.text(`${char.name} isn't prone. Nothing happened; ${char.name} can still act.`);
                acted = false;
                break;
            }
            if (inCombat && state.combat?.grid) {
                const speed = getCombatantSpeed(char.id, characters, state.combat, state);
                const cost = Math.floor(speed / 2 / 5) * 5;
                const rem = state.combat.movementRemaining ?? 0;
                if (rem < cost) {
                    collector.text(`${char.name} needs ${cost} ft of movement to stand up from prone (only ${rem} ft remaining). Nothing happened.`);
                    acted = false;
                    break;
                }
                state.combat.movementRemaining = rem - cost;
                removeCondition(state, char.id, 'prone');
                collector.text(`${char.name} stands up from prone (uses ${cost} ft movement, ${state.combat.movementRemaining} ft left).`);
                const res = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: false });
                return res === 'open' ? 'free' : res;
            }
            removeCondition(state, char.id, 'prone');
            collector.text(`${char.name} stands up from prone (uses half movement). ${char.name} still has their Action this turn.`);
            endsTurn = false;
            break;
        }
        case 'hide': {
            const stealthDef = SKILLS.find(s => s.key === 'stealth')!;
            const mod = char.stats ? skillModifier(char.class, char.level || 1, char.stats, stealthDef).total : 0;
            const armorIdx = char.inventory?.equipped?.armor;
            const armorDis = !!(armorIdx && getArmor(armorIdx)?.stealth_disadvantage);
            const enemies = (state.combat?.active ? state.combat.enemies : state.enemies).filter(e => e.hp > 0);
            const dc = enemies.reduce((max, e) => {
                const m = e.srd_index ? getMonster(e.srd_index) : undefined;
                const pp = 10 + (m ? abilityModifier(m.wis) : 0);
                return Math.max(max, pp);
            }, 10);
            await requestPlayerRoll(ctx, char, 'Stealth check to Hide', `${armorDis ? '2d20 (disadvantage)' : '1d20'} ${mod >= 0 ? `+${mod}` : mod}`, { dc, modifier: mod });
            const r = armorDis ? roll('2d20kl1') : roll('1d20');
            const total = r.total + mod;
            if (total >= dc) {
                addCondition(state, char.id, { condition: 'hidden' });
                collector.text(`${char.name} hides (Stealth ${total} vs Passive Perception ${dc}) — now **hidden** (advantage on next attack)!`);
            } else {
                collector.text(`${char.name} tries to hide (Stealth ${total} vs Passive Perception ${dc}) — spotted!`);
            }
            break;
        }
        default:
            collector.text(`Unknown action_type "${params.action_type}". Valid actions: attack, cast, dodge, disengage, dash, help, hide, stand_up (or use use_feature for class features). Nothing happened; ${char.name} can still act.`);
            acted = false;
            break;
    }

    if (!acted) return 'none';
    if (!endsTurn) return 'free';
    if (inCombat && state.combat?.active) {
        const res = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: true });
        return res === 'open' ? 'free' : res;
    }
    return 'advanced';
}

// ── combat_move ──────────────────────────────────────────────────────

export const combatMove = defineAction({
    name: 'combat_move',
    label: 'Combat Move',
    description: 'Move a character on the 2D tactical combat grid during their turn. Accepts natural intent: a grid coordinate ("F5"), a landmark ("behind the well", "by Brin\'s forge", "creek bridge"), relative to a creature ("next to Brin", "away from Elder Maren"), or a compass direction with optional distance ("east 15ft", "north"). Pathfinds around walls/obstacles, handles difficult terrain (10 ft/sq), triggers Opportunity Attacks if leaving melee reach without Disengage, and deducts from movementRemaining. Moving does NOT consume the character\'s Action; the turn auto-ends only once both Action and Movement are expended.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character moving on the grid' }),
        destination: Type.String({ description: 'Where to move: a coordinate ("F5"), landmark ("behind the well", "creek bridge"), creature ("next to Brin", "away from Brin"), or direction ("east 15ft")' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (!state.combat?.active) {
            return textResult('combat_move only works during active combat. Use move_to to travel between locations.');
        }
        const combat = state.combat;
        if (!combat.grid) {
            return textResult('This fight does not use a 2D tactical grid — describe movement narratively and use unit_action.');
        }

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);

        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;
        if (isIncapacitated(state, char.id)) {
            return textResult(`${char.name} is incapacitated and cannot move.`);
        }

        const collector = new CombatEventCollector();
        const refused = await readyCombatAction(ctx, state, characters, char, collector);
        if (refused) return refused;

        const budget = combat.movementRemaining ?? 0;
        if (budget < 5) {
            const hint = combat.actionUsed ? ' Call end_turn to finish their turn.' : ' They can still Dash (unit_action dash) or take another Action.';
            return collectorResult(collector, `${char.name} has 0 ft of movement left this turn.${hint}`);
        }

        if (hasCondition(state, char.id, 'prone')) {
            return collectorResult(collector, `${char.name} is prone! Stand up first (unit_action stand_up, costs half movement) before moving normally.`);
        }

        const grid = combat.grid;
        const start = grid.tokens[char.id];
        if (!start) return collectorResult(collector, `${char.name} is not placed on the tactical grid.`);

        const { livingIds, sides, names } = buildLivingCombatantMap(combat, characters);
        const intent = resolveMoveIntent(grid, char.id, 'pc', params.destination, budget, livingIds, sides, names);
        if (intent.error || !intent.goal) {
            return collectorResult(collector, intent.error ?? `Could not find a valid square for "${params.destination}".`);
        }
        if (coordEq(start, intent.goal)) {
            return collectorResult(collector, `${char.name} is already at ${formatCoord(start)} (${intent.label}). ${budget} ft movement left.`);
        }

        const fullPath = findGridPath(grid, start, intent.goal, char.id, 'pc', livingIds, sides);
        if (!fullPath || fullPath.path.length <= 1) {
            return collectorResult(collector, `No unobstructed path from ${formatCoord(start)} to ${intent.label ?? formatCoord(intent.goal)}.`);
        }

        const clipped = truncatePathToBudget(grid, fullPath.path, char.id, 'pc', budget, livingIds, sides);
        if (clipped.path.length <= 1) {
            return collectorResult(collector, `${char.name} doesn't have enough movement left (${budget} ft) to enter the next square (difficult terrain costs 10 ft).`);
        }

        const partialNote = fullPath.costFt > budget
            ? ` (destination ${formatCoord(intent.goal)} needs ${fullPath.costFt} ft; ${char.name} advances as far as ${budget} ft allows)`
            : '';

        const moveRes = await resolveCombatMove(char.id, char.name, 'pc', clipped.path, state, characters, ctx, collector);
        if (partialNote && !moveRes.stoppedByOA) {
            collector.text(`Note:${partialNote}.`);
        }

        if (moveRes.stoppedByOA && !isAlive(char)) {
            const outcome = await advancePlayerTurn(state, characters, ctx, collector, { forceEnd: true });
            if (outcome === 'advanced') useAction(ctx);
        } else {
            const outcome = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: false });
            if (outcome === 'advanced') useAction(ctx);
        }

        const questSync = syncQuests(db, campaignId, state);
        for (const line of questSync.updates) collector.text(line);
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});

// ── end_turn ─────────────────────────────────────────────────────────

export const endTurn = defineAction({
    name: 'end_turn',
    label: 'End Turn',
    description: 'Explicitly end the current character\'s combat turn early (e.g. after attacking when the player does not want to spend their remaining movement, or when holding position). Advances initiative and runs enemy/ally turns up to the next player.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character ending their turn' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (!state.combat?.active) return textResult('Not currently in combat.');

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);

        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;

        const collector = new CombatEventCollector();
        const refused = await readyCombatAction(ctx, state, characters, char, collector);
        if (refused) return refused;

        collector.text(`${char.name} ends their turn.`);
        const outcome = await advancePlayerTurn(state, characters, ctx, collector, { forceEnd: true });
        if (outcome === 'advanced') useAction(ctx);

        const questSync = syncQuests(db, campaignId, state);
        for (const line of questSync.updates) collector.text(line);
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});
