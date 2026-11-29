/**
 * Exploration actions: move_to, talk_to_npc, end_conversation, take_item.
 *
 * These work on a campaign template (structured locations, NPCs, and loot);
 * the template id lives in GameState.templateId. take_item also picks up
 * items dropped at the scene, with or without a template.
 */
import { Type } from '@sinclair/typebox';
import { randomUUID } from 'node:crypto';
import { getCampaignTemplate } from '../campaigns';
import { CombatEventCollector } from '../events';
import { autoStartCombat } from '../rules/combat';
import { classifyItem, formatNpcWares, npcsAtLocation, syncNpcFromEnemy } from '../rules/npc';
import { formatGroundItem, formatNotes, lootAt, notesAt, removeGroundItem, sceneKey } from '../rules/scene';
import { getMonster } from '../srd';
import type { CharacterInventory, Enemy, GameState, GroundItem, InventoryItem } from '../types';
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

        const prevLocationId = state.currentLocationId;
        const leavingLocation = !!prevLocationId && prevLocationId !== target.id;
        // Save any surviving enemies left behind at the previous location so they
        // stay put instead of following the party into already-visited rooms.
        if (leavingLocation && prevLocationId) {
            const activeList = state.combat?.active ? state.combat.enemies : state.enemies;
            for (const e of activeList) syncNpcFromEnemy(state, e);
            const remaining = activeList.filter(e => e.hp > 0);
            const byLoc = { ...(state.enemiesByLocation ?? {}) };
            if (remaining.length > 0) byLoc[prevLocationId] = remaining.map(e => ({ ...e }));
            else delete byLoc[prevLocationId];
            state.enemiesByLocation = byLoc;
        }

        state.currentLocationId = target.id;
        if (!state.visitedLocations) state.visitedLocations = [];
        const firstVisit = !state.visitedLocations.includes(target.id);
        if (firstVisit) state.visitedLocations.push(target.id);

        // Moving ends any combat and any NPC conversation
        if (state.combat?.active) state.combat = null;
        if (leavingLocation && state.engagedNpc) delete state.engagedNpc;

        // Spawn the location's encounter on the first visit, or restore enemies still waiting here
        let spawnedEnemies: Enemy[] = [];
        let returningEnemies: Enemy[] = [];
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
        } else if (leavingLocation) {
            returningEnemies = (state.enemiesByLocation?.[target.id] ?? []).filter(e => e.hp > 0).map(e => ({ ...e }));
            if (state.enemiesByLocation && target.id in state.enemiesByLocation) {
                const byLoc = { ...state.enemiesByLocation };
                delete byLoc[target.id];
                state.enemiesByLocation = byLoc;
            }
            state.enemies = returningEnemies;
        }

        const lines: string[] = [`## ${target.name}`, `*${target.type}*`, '', target.description];

        const npcRecords = npcsAtLocation(state, template, target.id);
        const livingNpcs = npcRecords.filter(r => r.state.status === 'alive');
        const deadNpcs = npcRecords.filter(r => r.state.status === 'dead');
        if (livingNpcs.length > 0) {
            lines.push('', '**NPCs present:**');
            for (const { npc, state: npcState } of livingNpcs) {
                const tags: string[] = [npc.role];
                if (npcState.hostile) tags.push('HOSTILE');
                if (npcState.hp < npcState.hp_max) tags.push(`HP ${npcState.hp}/${npcState.hp_max}`);
                lines.push(`- **${npc.name}** (${tags.join(', ')}): ${npc.description}`);
                if (!npcState.hostile && npc.dialogue.greeting) lines.push(`  > "${npc.dialogue.greeting}"`);
            }
        }
        if (deadNpcs.length > 0) {
            lines.push('', '**Fallen here:**');
            for (const { npc } of deadNpcs) lines.push(`- ${npc.name} (dead)`);
        }

        if (spawnedEnemies.length > 0) {
            lines.push('', '**Enemies appeared:**');
            for (const e of spawnedEnemies) lines.push(`- ${e.name}: HP ${e.hp}, AC ${e.ac}, CR ${e.cr}`);
            lines.push('', target.encounter!.description);
        } else if (returningEnemies.length > 0) {
            lines.push('', '**Enemies still here:**');
            for (const e of returningEnemies) lines.push(`- ${e.name}: HP ${e.hp}/${e.hp_max}, AC ${e.ac}, CR ${e.cr}`);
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

        const loot = lootAt(state, target);
        if (loot.placed.length + loot.ground.length > 0) {
            lines.push('', '**Loot available:**');
            for (const { loot: l } of loot.placed) lines.push(`- ${l.description}${l.gold ? ` (${l.gold}gp)` : ''}`);
            for (const g of loot.ground) lines.push(`- ${formatGroundItem(g)}`);
        }
        const notes = notesAt(state, target.id).here;
        if (notes.length) lines.push('', `**Notes here:** ${formatNotes(notes)}`);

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

        const candidates = npcsAtLocation(state, template, locId);
        if (candidates.length === 0) return textResult(`There's no one to talk to at ${location.name}.`);

        // Only NPCs actually at this location
        const q = params.npc.toLowerCase().trim();
        const match = candidates.find(r => r.npc.id === q)
            || candidates.find(r => r.npc.name.toLowerCase() === q)
            || candidates.find(r => r.npc.name.toLowerCase().startsWith(q))
            || candidates.find(r => r.npc.name.toLowerCase().includes(q))
            || candidates.find(r => r.npc.id.includes(q));
        if (!match) {
            const living = candidates.filter(r => r.state.status === 'alive');
            if (living.length === 0) return textResult(`"${params.npc}" isn't here. No living NPCs remain at ${location.name}.`);
            return textResult(`"${params.npc}" isn't here. Present: ${living.map(r => `${r.npc.name} (${r.npc.role})`).join(', ')}`);
        }

        const { npc, state: npcState } = match;
        if (npcState.status === 'dead') {
            return textResult(`${npc.name} is dead.`);
        }
        if (state.combat?.active && state.combat.enemies.some(e => e.npcId === npc.id && e.hp > 0)) {
            return textResult(`${npc.name} is fighting you right now — resolve combat or flee.`);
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
        const lines: string[] = [`${char.name} approaches ${npc.name}.`, `**${npc.name}** — ${npc.role}${npcState.hostile ? ' [HOSTILE]' : ''}`];
        if (npc.description) lines.push(npc.description);
        if (npcState.hostile) {
            lines.push('*Hostile toward the party — won\'t trade or give favors easily unless calmed.*');
        }
        if (npcState.gold > 0) lines.push(`Gold on hand: ${npcState.gold}gp.`);
        const wares = formatNpcWares(npcState);
        if (wares.length > 0) {
            lines.push('', 'Wares for sale (`trade_with_npc` to buy/sell):', ...wares);
        }
        const dialogue = npc.dialogue || {};
        const keys = Object.keys(dialogue);
        if (keys.length > 0) {
            lines.push('', 'Dialogue bank (pick what fits the beat):');
            for (const key of keys) lines.push(`- *${key}*: "${dialogue[key]}"`);
        }
        lines.push('', `Roleplay the scene (format spoken lines on their own line as \`**${npc.name}:** "..."\`). Call \`end_conversation\` when done, or \`move_to\` to walk away.`);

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

export const takeItem = defineAction({
    name: 'take_item',
    label: 'Take Item',
    description: 'Pick up loot at the current location into a character\'s inventory: the location\'s own loot (each entry once) or anything dropped or left here. Only items in the "Loot here" list can be taken; use its wording.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character taking the item' }),
        item: Type.String({ description: 'Loot description or item name to take (fuzzy match against the loot here)' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const location = state.templateId
            ? getCampaignTemplate(state.templateId)?.locations.find(l => l.id === state.currentLocationId)
            : undefined;
        const key = sceneKey(state);

        // The template and the ground are the authority on what exists; the DM can't invent items.
        const { placed, ground } = lootAt(state, location, key);
        const available = placed.length + ground.length;
        if (available === 0) {
            const hadLoot = (location?.loot?.length ?? 0) > 0;
            return textResult(hadLoot ? 'Everything here has already been taken.' : `There's nothing to take ${location ? `at ${location.name}` : 'here'}.`);
        }

        const char = findCharacter(db.getCampaignCharacters(campaignId), params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;

        const availableList = [
            ...placed.map(e => `- ${e.loot.description}`),
            ...ground.map(g => `- ${formatGroundItem(g)}`),
        ].join('\n');
        const q = (params.item || '').toLowerCase().trim();
        if (!q) return textResult(`Specify what to take. Available:\n${availableList}`);

        // Exact matches first (either kind), then partial ones.
        const groundName = (g: GroundItem) => g.name.toLowerCase();
        const groundText = (g: GroundItem) => formatGroundItem(g).toLowerCase();
        const isGoldQuery = q === 'gold' || q === 'gp' || q === 'coins' || /^\d+\s*gp$/.test(q);
        const exactPlaced = placed.find(e => e.loot.description.toLowerCase() === q || e.loot.item === q);
        const exactGround = ground.find(g => groundName(g) === q || g.index === q || groundText(g) === q || (g.type === 'gold' && isGoldQuery));
        const partialPlaced = placed.find(e => e.loot.description.toLowerCase().includes(q) || (e.loot.item || '').toLowerCase().includes(q));
        const partialGround = ground.find(g => groundName(g).includes(q) || q.includes(groundName(g)) || groundText(g).includes(q));
        const pickedPlaced = exactPlaced ?? (exactGround ? undefined : partialPlaced);
        const pickedGround = pickedPlaced ? undefined : (exactGround ?? partialGround);
        if (!pickedPlaced && !pickedGround) return textResult(`"${params.item}" isn't in the loot here. Available:\n${availableList}`);

        const inv: CharacterInventory = char.inventory
            ? { ...char.inventory, items: char.inventory.items.map(i => ({ ...i })), equipped: { ...char.inventory.equipped } }
            : { equipped: {}, items: [], gold: 0 };
        const addItem = (index: string, name: string, type: InventoryItem['type'], quantity: number) => {
            const existing = inv.items.find(i => i.index === index);
            if (existing) existing.quantity += quantity;
            else inv.items.push({ index, name, quantity, type });
        };

        let taken: string;
        if (pickedPlaced) {
            const { loot, idx } = pickedPlaced;
            const changes: string[] = [];
            if (loot.gold && loot.gold > 0) {
                inv.gold += loot.gold;
                changes.push(`+${loot.gold}gp`);
            }
            if (loot.item) {
                const { type, name } = classifyItem(loot.item);
                addItem(loot.item, name, type, 1);
                changes.push(name);
            }
            const locId = location!.id;
            state.takenLoot = { ...(state.takenLoot || {}), [locId]: [...(state.takenLoot?.[locId] ?? []), idx] };
            taken = `${changes.length > 0 ? changes.join(', ') : loot.description} (${loot.description})`;
        } else {
            const g = pickedGround!;
            if (g.type === 'gold') {
                inv.gold += g.quantity;
                removeGroundItem(state, key, g);
                taken = `+${g.quantity}gp${g.where ? ` (${g.where})` : ''}`;
            } else {
                addItem(g.index, g.name, g.type, g.quantity);
                removeGroundItem(state, key, g);
                taken = g.quantity > 1 ? `${g.quantity}× ${g.name}` : g.name;
            }
        }

        db.updateCharacter(char.id, { inventory: inv });
        ctx.onCharacterUpdated?.(char.id);
        db.saveGameState(campaignId, state);

        const remaining = available - 1;
        const remainingLine = remaining > 0
            ? `\n${remaining} item${remaining === 1 ? '' : 's'} of loot remain${remaining === 1 ? 's' : ''} here.`
            : '\nNothing else to take here.';
        return textResult(`${char.name} takes ${taken}.${remainingLine}`);
    },
});
