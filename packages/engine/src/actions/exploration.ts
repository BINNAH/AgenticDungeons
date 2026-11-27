/**
 * Exploration actions: move_to, talk_to_npc, end_conversation, take_item.
 *
 * All of these work on a campaign template (structured locations, NPCs, and
 * loot). The template id lives in GameState.templateId.
 */
import { Type } from '@sinclair/typebox';
import { randomUUID } from 'node:crypto';
import { getCampaignTemplate } from '../campaigns';
import { CombatEventCollector } from '../events';
import { autoStartCombat } from '../rules/combat';
import { getArmor, getMonster, getWeapon } from '../srd';
import type { CharacterInventory, Enemy, GameState, InventoryItem } from '../types';
import { findCharacter } from '../util';
import { checkActor, checkCanAct, useAction } from './gates';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult } from './types';

// ── move_to ──────────────────────────────────────────────────────────

export const moveTo = defineAction({
    name: 'move_to',
    label: 'Move Party',
    description: 'Move the party to a connected location in the campaign. Returns the location description, NPCs present, DM notes, and available exits. If the location has enemies, they are automatically spawned. Aggro encounters auto-start combat. You MUST call this to move between locations — do not narrate location changes without it. Only one successful move is allowed per turn; if you need to go further, end this turn and move again next turn.',
    parameters: Type.Object({
        location: Type.String({ description: 'Location name or ID to move to (must be connected to current location)' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId, turn } = ctx;

        // One move per player message. Bail before touching state so the DM can
        // narrate the arrival it already has and wrap the turn.
        if (turn?.moved) {
            return textResult('The party has already moved once this turn. Describe what happens at the current location and end your turn — you can continue traveling on the next prompt so the players can keep up with the scene change.');
        }

        if (!campaignId) return NO_CAMPAIGN;
        const state = db.loadGameState(campaignId);

        if (!state.templateId) {
            return textResult('No campaign template loaded. This campaign has no structured locations.');
        }
        const template = getCampaignTemplate(state.templateId);
        if (!template) return textResult(`Campaign template "${state.templateId}" not found.`);

        // Fuzzy match the target location
        const query = params.location.toLowerCase().trim();
        const target = template.locations.find(l => l.id === query)
            || template.locations.find(l => l.name.toLowerCase() === query)
            || template.locations.find(l => l.name.toLowerCase().includes(query))
            || template.locations.find(l => l.id.includes(query));

        if (!target) {
            return textResult(`Location "${params.location}" not found. Available: ${template.locations.map(l => l.name).join(', ')}`);
        }

        // Validate connection (any location is allowed for the first move)
        if (state.currentLocationId) {
            const currentLoc = template.locations.find(l => l.id === state.currentLocationId);
            if (currentLoc && !currentLoc.connections.includes(target.id)) {
                const exits = currentLoc.connections
                    .map(id => template.locations.find(l => l.id === id)?.name || id)
                    .join(', ');
                return textResult(`Can't reach ${target.name} from ${currentLoc.name}. Available exits: ${exits}`);
            }
        }

        const leavingLocation = state.currentLocationId && state.currentLocationId !== target.id;
        state.currentLocationId = target.id;
        if (!state.visitedLocations) state.visitedLocations = [];
        const firstVisit = !state.visitedLocations.includes(target.id);
        if (firstVisit) state.visitedLocations.push(target.id);

        // Moving ends any combat and any NPC conversation
        if (state.combat?.active) state.combat = null;
        if (leavingLocation && state.engagedNpc) delete state.engagedNpc;

        // Spawn the location's encounter on the first visit
        let spawnedEnemies: Enemy[] = [];
        if (firstVisit && target.encounter) {
            const entries = target.encounter.enemies;
            spawnedEnemies = entries.map((entry, i) => {
                const monster = entry.srd_index ? getMonster(entry.srd_index) : undefined;
                const primaryAction = monster?.actions?.[0];
                const count = entries.filter(e => e.name === entry.name).length;
                return {
                    id: `enemy-${randomUUID().slice(0, 8)}`,
                    name: count > 1 ? `${entry.name} ${i + 1}` : entry.name,
                    hp: monster?.hit_points ?? 7,
                    hp_max: monster?.hit_points ?? 7,
                    ac: monster?.armor_class ?? 13,
                    attack_bonus: primaryAction?.attack_bonus ?? 3,
                    damage: primaryAction?.damage_dice ?? '1d6+1',
                    cr: monster?.challenge_rating ?? 0.25,
                    srd_index: entry.srd_index ?? monster?.index,
                };
            });
            state.enemies = spawnedEnemies;
        } else if (firstVisit) {
            state.enemies = [];
        }

        const lines: string[] = [`## ${target.name}`, `*${target.type}*`, '', target.description];

        const npcs = (target.npcs ?? [])
            .map(npcId => template.npcs.find(n => n.id === npcId))
            .filter(n => n !== undefined);
        if (npcs.length > 0) {
            lines.push('', '**NPCs present:**');
            for (const npc of npcs) {
                lines.push(`- **${npc.name}** (${npc.role}): ${npc.description}`);
                if (npc.dialogue.greeting) lines.push(`  > "${npc.dialogue.greeting}"`);
            }
        }

        if (spawnedEnemies.length > 0) {
            lines.push('', '**Enemies appeared:**');
            for (const e of spawnedEnemies) lines.push(`- ${e.name}: HP ${e.hp}, AC ${e.ac}, CR ${e.cr}`);
            lines.push('', target.encounter!.description);
        }

        // Aggro encounters: offer a sneak check, or go straight to combat
        const collector = new CombatEventCollector();
        let combatStarted = false;
        if (spawnedEnemies.length > 0 && target.encounter?.aggro) {
            if (target.encounter.sneak_dc) {
                lines.push('', `**HOSTILE ENCOUNTER!** Enemies are aggressive. Stealth DC ${target.encounter.sneak_dc} to sneak past.`);
                lines.push('Ask the player: sneak or fight?');
            } else {
                lines.push('', '**HOSTILE ENCOUNTER!** Enemies attack on sight!');
                const characters = db.getCampaignCharacters(campaignId);
                if (characters.length > 0) {
                    await autoStartCombat(state, characters, campaignId, ctx, collector);
                    combatStarted = true;
                }
            }
        } else if (spawnedEnemies.length > 0) {
            lines.push('', '*Enemies are present but not yet hostile. The player can choose how to approach.*');
        }

        if (target.loot && target.loot.length > 0) {
            lines.push('', '**Loot available:**');
            for (const l of target.loot) lines.push(`- ${l.description}${l.gold ? ` (${l.gold}gp)` : ''}`);
        }

        if (target.dm_notes) lines.push('', `**DM Notes:** ${target.dm_notes}`);

        const exits = target.connections
            .map(id => template.locations.find(l => l.id === id))
            .filter(l => l !== undefined)
            .map(l => `${l.name} (${l.type})`);
        lines.push('', `**Exits:** ${exits.join(', ')}`);

        db.saveGameState(campaignId, state);
        // Only a successful move uses up the message's move; failed lookups let the DM retry.
        if (turn) turn.moved = true;
        // Walking into an ambush uses the message's action too: players choose
        // their first combat move next message, even if they won initiative.
        if (combatStarted) useAction(ctx);

        return combatStarted ? collectorResult(collector, lines.join('\n')) : textResult(lines.join('\n'));
    },
});

// ── talk_to_npc / end_conversation ───────────────────────────────────

export const talkToNpc = defineAction({
    name: 'talk_to_npc',
    label: 'Talk to NPC',
    description: 'Start a conversation with an NPC at the current location. Returns the NPC role, description, and their dialogue bank so you can roleplay the scene. Use fuzzy match on the NPC name or id.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Which party character is initiating the conversation' }),
        npc: Type.String({ description: 'NPC name or id to talk to (must be at current location)' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const locId = state.currentLocationId;
        if (!locId || !state.templateId) return textResult('No current location. Use move_to first.');

        const template = getCampaignTemplate(state.templateId);
        const location = template?.locations.find(l => l.id === locId);
        if (!template || !location) return textResult(`Current location "${locId}" not found in template.`);

        const locNpcIds = new Set(location.npcs ?? []);
        if (locNpcIds.size === 0) return textResult(`There's no one to talk to at ${location.name}.`);

        // Only NPCs actually at this location
        const q = params.npc.toLowerCase().trim();
        const candidates = template.npcs.filter(n => locNpcIds.has(n.id));
        const npc = candidates.find(n => n.id === q)
            || candidates.find(n => n.name.toLowerCase() === q)
            || candidates.find(n => n.name.toLowerCase().startsWith(q))
            || candidates.find(n => n.name.toLowerCase().includes(q))
            || candidates.find(n => n.id.includes(q));
        if (!npc) {
            return textResult(`"${params.npc}" isn't here. Present: ${candidates.map(n => `${n.name} (${n.role})`).join(', ')}`);
        }

        const char = findCharacter(db.getCampaignCharacters(campaignId), params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;

        db.saveGameState(campaignId, {
            ...state,
            engagedNpc: { npcId: npc.id, characterId: char.id, startedAt: Date.now() },
        });

        // The dialogue bank is raw roleplay material; the DM picks what fits.
        const lines: string[] = [`${char.name} approaches ${npc.name}.`, `**${npc.name}** — ${npc.role}`];
        if (npc.description) lines.push(npc.description);
        const dialogue = npc.dialogue || {};
        const keys = Object.keys(dialogue);
        if (keys.length > 0) {
            lines.push('', 'Dialogue bank (pick what fits the beat):');
            for (const key of keys) lines.push(`- *${key}*: "${dialogue[key]}"`);
        }
        lines.push('', 'Roleplay the scene. Call `end_conversation` when done, or `move_to` to walk away.');

        return textResult(lines.join('\n'), { npcId: npc.id, characterId: char.id });
    },
});

export const endConversation = defineAction({
    name: 'end_conversation',
    label: 'End Conversation',
    description: 'End the current NPC conversation. Clears the engaged NPC from game state. Call this when the scene naturally wraps or the party steps away.',
    parameters: Type.Object({}),
    async execute(ctx) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;
        const state = db.loadGameState(campaignId);
        if (!state.engagedNpc) return textResult('No active conversation.');
        const { engagedNpc: _drop, ...rest } = state;
        db.saveGameState(campaignId, rest as GameState);
        return textResult('Conversation ended.');
    },
});

// ── take_item ────────────────────────────────────────────────────────

/** "potion-of-healing" → "Potion Of Healing" */
function humanize(slug: string): string {
    return slug.split(/[-_ ]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** Classify an item slug into an inventory type. */
function classifyItem(slug: string): { type: InventoryItem['type']; name: string } {
    const w = getWeapon(slug);
    if (w) return { type: 'weapon', name: w.name };
    const a = getArmor(slug);
    if (a) return { type: a.armor_category === 'Shield' ? 'shield' : 'armor', name: a.name };
    return { type: 'item', name: humanize(slug) };
}

export const takeItem = defineAction({
    name: 'take_item',
    label: 'Take Item',
    description: 'Pick up loot from the current location into a character\'s inventory. Only items defined in the location\'s loot pile can be taken. Each loot entry can only be taken once. Use the description from the "Loot available" list shown by move_to.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character taking the item' }),
        item: Type.String({ description: 'Loot description or item slug to take (fuzzy match against the current location\'s loot list)' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const locId = state.currentLocationId;
        if (!locId || !state.templateId) return textResult('No current location. Use move_to first.');

        const location = getCampaignTemplate(state.templateId)?.locations.find(l => l.id === locId);
        if (!location) return textResult(`Current location "${locId}" not found in template.`);

        // The template is the authority on what exists; the DM can't invent items.
        const allLoot = location.loot || [];
        const takenIdx = state.takenLoot?.[locId] || [];
        const available = allLoot.map((loot, idx) => ({ loot, idx })).filter(e => !takenIdx.includes(e.idx));

        if (available.length === 0) {
            return textResult(allLoot.length === 0 ? `There's nothing to take at ${location.name}.` : 'Everything here has already been taken.');
        }

        const char = findCharacter(db.getCampaignCharacters(campaignId), params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;

        const availableList = available.map(e => `- ${e.loot.description}`).join('\n');
        const itemQuery = (params.item || '').toLowerCase().trim();
        if (!itemQuery) return textResult(`Specify what to take. Available:\n${availableList}`);

        const match = available.find(e => e.loot.description.toLowerCase() === itemQuery || e.loot.item === itemQuery)
            || available.find(e => e.loot.description.toLowerCase().includes(itemQuery) || (e.loot.item || '').toLowerCase().includes(itemQuery));
        if (!match) return textResult(`"${params.item}" isn't in the loot here. Available:\n${availableList}`);

        const inv: CharacterInventory = char.inventory
            ? { ...char.inventory, items: [...char.inventory.items], equipped: { ...char.inventory.equipped } }
            : { equipped: {}, items: [], gold: 0 };

        const changes: string[] = [];
        if (match.loot.gold && match.loot.gold > 0) {
            inv.gold += match.loot.gold;
            changes.push(`+${match.loot.gold}gp`);
        }
        if (match.loot.item) {
            const { type, name } = classifyItem(match.loot.item);
            const existing = inv.items.find(i => i.index === match.loot.item);
            if (existing) existing.quantity += 1;
            else inv.items.push({ index: match.loot.item, name, quantity: 1, type });
            changes.push(name);
        }

        db.updateCharacter(char.id, { inventory: inv });
        ctx.onCharacterUpdated?.(char.id);
        db.saveGameState(campaignId, {
            ...state,
            takenLoot: { ...(state.takenLoot || {}), [locId]: [...takenIdx, match.idx] },
        });

        const summary = changes.length > 0 ? changes.join(', ') : match.loot.description;
        const remaining = available.length - 1;
        const remainingLine = remaining > 0
            ? `\n${remaining} item${remaining === 1 ? '' : 's'} of loot remain${remaining === 1 ? 's' : ''} here.`
            : '\nNothing else to take here.';
        return textResult(`${char.name} takes ${summary} (${match.loot.description}).${remainingLine}`);
    },
});
