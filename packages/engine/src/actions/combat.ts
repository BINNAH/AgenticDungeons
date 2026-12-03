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
    advancePlayerTurn, autoStartCombat, beginCombat, joinActiveCombat, markDodging, markHelped,
    promoteNpcToEnemy, resolveAttack, resolveCast, runAutopilotTurns,
} from '../rules/combat';
import { findNpcHere } from '../rules/npc';
import { syncQuests } from '../rules/quests';
import { findSpellByName } from '../srd';
import { findByName, findCharacter } from '../util';
import { executeFeatureForCharacter, matchFeatureKey } from './features';
import { checkActor, checkCanAct, readyCombatAction, useAction } from './gates';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult, type ActionContext } from './types';

export const startCombat = defineAction({
    name: 'start_combat',
    label: 'Start Combat',
    description: 'Begin combat with enemies or NPCs currently in the scene. Rolls initiative for all participants and enters combat mode. If combat is already active, naming living NPCs or unengaged enemies at this location pulls them into the fight.',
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
        // Starting combat uses up this message's action: players choose their
        // first combat action in their next message.
        useAction(ctx);

        const combat = state.combat!;
        if (combat.active) {
            const current = combat.initiative[combat.currentTurn];
            collector.add({ type: 'turn_prompt', name: current.name, characterType: current.type });
            collector.text(`${current.name}'s turn. What do you do?`);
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
    description: 'A character takes an action: attack, cast a spell, dodge, disengage, dash, help, or use an item. Works in and out of combat. If attacking an enemy outside combat, combat starts automatically. In combat, it advances the turn and auto-resolves NPC turns. The target parameter is optional (e.g. for self-buffs or non-targeted actions).',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character performing the action' }),
        action_type: Type.String({ description: 'Action type: "attack", "cast", "dodge", "disengage", "dash", "help"' }),
        target: Type.Optional(Type.String({ description: 'Target name (enemy or character). Optional for non-targeted actions.' })),
        detail: Type.Optional(Type.String({ description: 'Extra detail: spell name, item name, etc.' })),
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

        const actionType = params.action_type.toLowerCase().replace(/\s+/g, '_');

        // If the model passes a class feature name (e.g. "rage", "second_wind") to unit_action,
        // route it through use_feature so bonus-action / resource rules apply cleanly.
        if (matchFeatureKey(actionType) || actionType === 'cunning_action' || (actionType === 'feature' && params.detail)) {
            const featName = actionType === 'feature' ? (params.detail ?? '') : actionType;
            return executeFeatureForCharacter(ctx, char, characters, featName, params.target ?? params.detail);
        }

        const collector = new CombatEventCollector();

        // Attacking a scene enemy or NPC outside combat starts combat
        const isHostileCast = actionType === 'cast' && (!params.detail || !!findSpellByName(params.detail)?.damage);
        const isHostileAction = actionType === 'attack' || isHostileCast;
        let startsCombat = false;
        if (!state.combat?.active && isHostileAction && params.target) {
            if (findByName(state.enemies, params.target)) {
                startsCombat = true;
            } else {
                const npcMatch = findNpcHere(state, params.target);
                if (npcMatch) {
                    if (npcMatch.state.status === 'dead') {
                        return textResult(`${npcMatch.npc.name} is already dead.`);
                    }
                    promoteNpcToEnemy(state, params.target);
                    startsCombat = true;
                }
            }
        }

        if (startsCombat) {
            await autoStartCombat(state, characters, campaignId, ctx, collector);
            useAction(ctx);

            // The declared action happens only if this character won initiative.
            // If anyone went first, the player re-decides after seeing what happened.
            // AI allies already resolved their initiative-0 turn inside autoStartCombat.
            const combat = state.combat!;
            if (!char.auto_combat && combat.initiative[0]?.id === char.id) {
                await resolveUnitAction(ctx, char, params, state, characters, true, collector);
            } else if (combat.active) {
                const current = combat.initiative[combat.currentTurn];
                collector.text(`It's ${current.name}'s turn — ask their player what they do.`);
            }
            const questSync = syncQuests(db, campaignId, state);
            for (const line of questSync.updates) collector.text(line);
            db.saveGameState(campaignId, state);
            return collectorResult(collector);
        }

        const inCombat = state.combat?.active ?? false;
        if (inCombat) {
            const refused = await readyCombatAction(ctx, state, characters, char, collector);
            if (refused) return refused;
        }

        // A refused action (wrong target, no slot) spends nothing: same turn, action still available.
        const outcome = await resolveUnitAction(ctx, char, params, state, characters, inCombat, collector);
        if (outcome === 'advanced' && inCombat) useAction(ctx);
        const questSync = syncQuests(db, campaignId, state);
        for (const line of questSync.updates) collector.text(line);
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});

/** Resolve the action, then advance the turn if in combat. Returns `'none'` if nothing happened, `'surged'` if Action Surge kept the turn, or `'advanced'`. */
async function resolveUnitAction(
    ctx: ActionContext,
    char: CampaignCharacter,
    params: { action_type: string; target?: string; detail?: string },
    state: GameState,
    characters: CampaignCharacter[],
    inCombat: boolean,
    collector: CombatEventCollector,
): Promise<'none' | 'surged' | 'advanced'> {
    const actionType = params.action_type.toLowerCase().replace(/\s+/g, '_');

    let acted = true;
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
            acted = await resolveCast(char, params.detail, params.target, state, characters, ctx, collector);
            break;
        case 'dodge':
            markDodging(state, char.id);
            collector.text(`${char.name} takes the Dodge action. Attacks against ${char.name} have disadvantage until next turn.`);
            break;
        case 'disengage':
            collector.text(`${char.name} disengages. ${char.name} can move without provoking opportunity attacks.`);
            break;
        case 'dash':
            collector.text(`${char.name} dashes. Movement speed doubled this turn.`);
            break;
        case 'help': {
            const ally = params.target ? findCharacter(characters, params.target) : characters.find(c => c.id !== char.id && c.died_at == null && (c.hp_current ?? c.hp_max ?? 1) > 0);
            if (ally && ally.id !== char.id) markHelped(state, ally.id);
            collector.text(`${char.name} takes the Help action, giving ${ally?.name || params.target || 'an ally'} advantage on their next ability check or attack.`);
            break;
        }
        default:
            collector.text(`${char.name} attempts: ${params.action_type}${params.detail ? ` (${params.detail})` : ''}.`);
            break;
    }

    if (!acted) return 'none';
    if (inCombat && state.combat?.active) {
        return advancePlayerTurn(state, characters, ctx, collector);
    }
    return 'advanced';
}
