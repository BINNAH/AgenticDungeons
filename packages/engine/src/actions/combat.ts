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
    advancePlayerTurn, autoStartCombat, beginCombat, resolveAttack, resolveCast,
} from '../rules/combat';
import { findByName, findCharacter } from '../util';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult, type ActionContext } from './types';

export const startCombat = defineAction({
    name: 'start_combat',
    label: 'Start Combat',
    description: 'Begin combat with enemies currently in the scene. Rolls initiative for all participants and enters combat mode. Use when a hostile encounter begins.',
    parameters: Type.Object({
        enemy_names: Type.Array(Type.String(), { description: 'Names of enemies to fight (must match enemies in the current scene from game state)' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) return textResult('Combat is already active!');

        // Pick the requested enemies out of the scene
        const combatEnemies: Enemy[] = [];
        const notFound: string[] = [];
        for (const name of params.enemy_names) {
            const enemy = findByName(state.enemies, name);
            if (enemy) combatEnemies.push(enemy);
            else notFound.push(name.toLowerCase());
        }

        if (combatEnemies.length === 0 && state.enemies.length > 0) {
            // No names matched: fight everything in the scene
            combatEnemies.push(...state.enemies);
        } else if (combatEnemies.length === 0) {
            return textResult(`No enemies in the scene. Spawn or load an encounter first.${notFound.length ? ` Not found: ${notFound.join(', ')}` : ''}`);
        }

        const characters = db.getCampaignCharacters(campaignId);
        if (characters.length === 0) return textResult('No characters in the party!');

        const collector = new CombatEventCollector();
        await beginCombat(state, characters, combatEnemies, ctx, collector);

        const combat = state.combat!;
        if (combat.active) {
            const current = combat.initiative[combat.currentTurn];
            collector.add({ type: 'turn_prompt', name: current.name, characterType: current.type });
            collector.text(`${current.name}'s turn. What do you do?`);
            // Block the DM from immediately acting for this player
            if (current.type === 'pc') combat.awaitingPlayerInput = true;
        }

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

        let state = db.loadGameState(campaignId);
        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);

        // Player-input gate: only act for the character whose player just spoke,
        // so the DM can't play for other people.
        if (ctx.actingCharacter) {
            const acting = ctx.actingCharacter.toLowerCase();
            const charLower = char.name.toLowerCase();
            if (acting !== charLower && !charLower.includes(acting) && !acting.includes(charLower)) {
                return textResult(`Cannot act for ${char.name} — the last message was from ${ctx.actingCharacter}. Wait for ${char.name}'s player to send a message before taking their action.`);
            }
        }

        const actionType = params.action_type.toLowerCase().replace(/\s+/g, '_');
        let inCombat = state.combat?.active ?? false;
        const collector = new CombatEventCollector();

        // Attacking a scene enemy outside combat starts combat
        if (!inCombat && (actionType === 'attack' || actionType === 'cast') && params.target && state.enemies.length > 0) {
            if (findByName(state.enemies, params.target)) {
                await autoStartCombat(state, characters, campaignId, ctx, collector);
                state = db.loadGameState(campaignId);
                inCombat = true;

                // Only resolve the action if this character won initiative. If anyone
                // went first, let the player re-decide after seeing what happened.
                const charInitIndex = state.combat!.initiative.findIndex(e => e.id === char.id);
                if (charInitIndex === 0) {
                    await resolveUnitAction(ctx, char, params, state, characters, inCombat, collector);
                } else {
                    const current = state.combat!.initiative[state.combat!.currentTurn];
                    collector.text(`It's ${current.name}'s turn.`);
                }
                db.saveGameState(campaignId, state);
                return collectorResult(collector);
            }
        }

        // In combat, validate it's this character's turn
        if (inCombat) {
            if (state.combat!.awaitingPlayerInput) {
                return textResult(`Wait for ${char.name}'s player to choose their action. Do NOT call unit_action until the player sends a message.`);
            }
            const current = state.combat!.initiative[state.combat!.currentTurn];
            if (current.type === 'ally') {
                return textResult(`${current.name} is an NPC ally — their turn resolves automatically.`);
            }
            if (current.id !== char.id) {
                return textResult(`It's not ${char.name}'s turn! Current turn: ${current.name}.`);
            }
        }

        await resolveUnitAction(ctx, char, params, state, characters, inCombat, collector);
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});

/** Resolve the action, then advance the turn if in combat. */
async function resolveUnitAction(
    ctx: ActionContext,
    char: CampaignCharacter,
    params: { action_type: string; target?: string; detail?: string },
    state: GameState,
    characters: CampaignCharacter[],
    inCombat: boolean,
    collector: CombatEventCollector,
): Promise<void> {
    const actionType = params.action_type.toLowerCase().replace(/\s+/g, '_');

    switch (actionType) {
        case 'attack':
            resolveAttack(char, params.target, state, characters, ctx, collector);
            break;
        case 'cast':
            if (!params.detail) {
                collector.text(`${char.name} tries to cast... what spell? Specify spell name in detail.`);
                break;
            }
            resolveCast(char, params.detail, params.target, state, characters, ctx, collector);
            break;
        case 'dodge':
            collector.text(`${char.name} takes the Dodge action. Attacks against ${char.name} have disadvantage until next turn.`);
            break;
        case 'disengage':
            collector.text(`${char.name} disengages. ${char.name} can move without provoking opportunity attacks.`);
            break;
        case 'dash':
            collector.text(`${char.name} dashes. Movement speed doubled this turn.`);
            break;
        case 'help':
            collector.text(`${char.name} takes the Help action, giving ${params.target || 'an ally'} advantage on their next ability check or attack.`);
            break;
        default:
            collector.text(`${char.name} attempts: ${params.action_type}${params.detail ? ` (${params.detail})` : ''}.`);
            break;
    }

    if (inCombat && state.combat?.active) {
        await advancePlayerTurn(state, characters, ctx, collector);
    }
}
