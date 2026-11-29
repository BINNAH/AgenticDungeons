/**
 * Campaign NPC state, statblocks, inventory, pricing, and death-loot rules.
 *
 * Template NPCs live in static JSON; their live per-campaign state (HP, alive/dead,
 * hostility, gold, carried items/wares) is stored lazily in `GameState.npcs`.
 */
import { randomUUID } from 'node:crypto';
import type { CampaignNpc, CampaignTemplate } from '../campaigns';
import { getCampaignTemplate } from '../campaigns';
import type { CombatEventCollector } from '../events';
import { getArmor, getMonster, getWeapon } from '../srd';
import type { Enemy, GameState, InventoryItem, NpcItem, NpcState } from '../types';
import { addGroundItem, sceneKey } from './scene';

/** Known consumable prices in gp (items not in weapons/armor SRD). */
const CONSUMABLE_PRICES_GP: Record<string, number> = {
    'potion-of-healing': 50,
    'potion-of-greater-healing': 150,
};

/** "potion-of-healing" → "Potion Of Healing" */
export function humanizeItemSlug(slug: string): string {
    return slug.split(/[-_ ]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** Classify an item slug into an inventory type and display name. */
export function classifyItem(slug: string, nameOverride?: string): { type: InventoryItem['type']; name: string } {
    const w = getWeapon(slug);
    if (w) return { type: 'weapon', name: nameOverride ?? w.name };
    const a = getArmor(slug);
    if (a) return { type: a.armor_category === 'Shield' ? 'shield' : 'armor', name: nameOverride ?? a.name };
    return { type: 'item', name: nameOverride ?? humanizeItemSlug(slug) };
}

/** Convert an SRD cost entry into whole gp (minimum 1gp). */
function costToGp(cost: { quantity: number; unit: string }): number {
    switch (cost.unit.toLowerCase()) {
        case 'pp': return Math.max(1, Math.round(cost.quantity * 10));
        case 'gp': return Math.max(1, Math.round(cost.quantity));
        case 'ep': return Math.max(1, Math.floor(cost.quantity / 2));
        case 'sp': return Math.max(1, Math.floor(cost.quantity / 10));
        case 'cp': return Math.max(1, Math.floor(cost.quantity / 100));
        default: return Math.max(1, Math.round(cost.quantity));
    }
}

/** Standard SRD market price in gp for an item slug (minimum 1gp). */
export function itemPriceInGp(slug: string): number {
    const w = getWeapon(slug);
    if (w) return costToGp(w.cost);
    const a = getArmor(slug);
    if (a) return costToGp(a.cost);
    if (slug in CONSUMABLE_PRICES_GP) return CONSUMABLE_PRICES_GP[slug];
    return 5;
}

/** Standard 5e sell value: half market price in gp (minimum 1gp). */
export function itemSellPriceInGp(slug: string): number {
    return Math.max(1, Math.floor(itemPriceInGp(slug) / 2));
}

/** Resolved combat stats for a template NPC (defaults to SRD commoner). */
export function resolveNpcCombatStats(npc: CampaignNpc): {
    hp_max: number;
    ac: number;
    attack_bonus: number;
    damage: string;
    cr: number;
    srd_index: string;
} {
    const srdIndex = npc.stats?.srd_index ?? 'commoner';
    const monster = getMonster(srdIndex) ?? getMonster('commoner');
    const primary = monster?.actions?.[0];
    return {
        hp_max: npc.stats?.hp ?? monster?.hit_points ?? 4,
        ac: npc.stats?.ac ?? monster?.armor_class ?? 10,
        attack_bonus: npc.stats?.attack_bonus ?? primary?.attack_bonus ?? 2,
        damage: npc.stats?.damage ?? primary?.damage_dice ?? '1d4',
        cr: npc.stats?.cr ?? monster?.challenge_rating ?? 0,
        srd_index: monster?.index ?? srdIndex,
    };
}

/** Build the initial live state for a template NPC before any interaction. */
export function initialNpcState(npc: CampaignNpc): NpcState {
    const stats = resolveNpcCombatStats(npc);
    const isMerchant = npc.role === 'merchant';
    const items: NpcItem[] = (npc.inventory ?? []).map(entry => {
        const { type, name } = classifyItem(entry.item, entry.name);
        const forSale = entry.for_sale ?? isMerchant;
        const price = forSale ? (entry.price ?? itemPriceInGp(entry.item)) : undefined;
        return {
            index: entry.item,
            name,
            type,
            quantity: entry.quantity ?? 1,
            ...(price != null ? { price } : {}),
        };
    });
    return {
        status: 'alive',
        hp: stats.hp_max,
        hp_max: stats.hp_max,
        gold: npc.gold ?? 0,
        items,
    };
}

/** Read an NPC's live state (falls back to initial template state without mutating `state`). */
export function getNpcState(state: GameState, npc: CampaignNpc): NpcState {
    return state.npcs?.[npc.id] ?? initialNpcState(npc);
}

/** Ensure an NPC's live state is materialized in `state.npcs` for mutation. */
export function ensureNpcState(state: GameState, npc: CampaignNpc): NpcState {
    if (!state.npcs) state.npcs = {};
    if (!state.npcs[npc.id]) state.npcs[npc.id] = initialNpcState(npc);
    return state.npcs[npc.id];
}

export interface NpcRecord {
    npc: CampaignNpc;
    state: NpcState;
}

/** All template NPCs assigned to a location, paired with their current live state. */
export function npcsAtLocation(
    state: GameState,
    template: CampaignTemplate | undefined,
    locationId: string | undefined,
): NpcRecord[] {
    if (!template || !locationId) return [];
    const location = template.locations.find(l => l.id === locationId);
    if (!location?.npcs?.length) return [];
    const results: NpcRecord[] = [];
    for (const id of location.npcs) {
        const npc = template.npcs.find(n => n.id === id);
        if (npc) results.push({ npc, state: getNpcState(state, npc) });
    }
    return results;
}

/** Fuzzy match a template NPC at the party's current location (alive or dead). */
export function findNpcHere(state: GameState, query: string): NpcRecord | undefined {
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const candidates = npcsAtLocation(state, template, state.currentLocationId);
    if (candidates.length === 0) return undefined;
    const q = query.toLowerCase().trim();
    return candidates.find(r => r.npc.id === q)
        || candidates.find(r => r.npc.name.toLowerCase() === q)
        || candidates.find(r => r.npc.name.toLowerCase().startsWith(q))
        || candidates.find(r => r.npc.name.toLowerCase().includes(q))
        || candidates.find(r => r.npc.id.includes(q));
}

/** Build a combat `Enemy` from a living campaign NPC, reusing its current HP. */
export function npcToEnemy(npc: CampaignNpc, npcState: NpcState): Enemy {
    const stats = resolveNpcCombatStats(npc);
    return {
        id: `npc-${npc.id}-${randomUUID().slice(0, 6)}`,
        name: npc.name,
        hp: npcState.hp,
        hp_max: npcState.hp_max,
        ac: stats.ac,
        attack_bonus: stats.attack_bonus,
        damage: stats.damage,
        cr: stats.cr,
        srd_index: stats.srd_index,
        npcId: npc.id,
    };
}

/** Drop a slain NPC's carried gold and items onto the ground at the current scene (once). */
export function dropNpcLoot(state: GameState, npcName: string, npcState: NpcState, collector?: CombatEventCollector): void {
    if (npcState.lootDropped) return;
    npcState.lootDropped = true;

    const key = sceneKey(state);
    const where = `on ${npcName}`;
    const dropped: string[] = [];

    if (npcState.gold > 0) {
        addGroundItem(state, key, { index: 'gold', name: 'Gold', type: 'gold', quantity: npcState.gold, where });
        dropped.push(`${npcState.gold}gp`);
        npcState.gold = 0;
    }
    for (const item of npcState.items) {
        if (item.quantity <= 0) continue;
        addGroundItem(state, key, { index: item.index, name: item.name, type: item.type, quantity: item.quantity, where });
        dropped.push(item.quantity > 1 ? `${item.quantity}× ${item.name}` : item.name);
    }
    npcState.items = [];

    if (dropped.length > 0 && collector) {
        collector.text(`Loot on ${npcName}: ${dropped.join(', ')}.`);
    }
}

/**
 * Sync an enemy that represents a campaign NPC back into `state.npcs`:
 * persists wounds, marks hostility, and on 0 HP marks them dead and drops their loot.
 */
export function syncNpcFromEnemy(state: GameState, enemy: Enemy, collector?: CombatEventCollector): void {
    if (!enemy.npcId || !state.templateId) return;
    const template = getCampaignTemplate(state.templateId);
    const npc = template?.npcs.find(n => n.id === enemy.npcId);
    if (!npc) return;

    const npcState = ensureNpcState(state, npc);
    npcState.hp = Math.max(0, enemy.hp);
    npcState.hp_max = enemy.hp_max;
    npcState.hostile = true;

    if (enemy.hp <= 0) {
        npcState.status = 'dead';
        if (state.engagedNpc?.npcId === npc.id) delete state.engagedNpc;
        dropNpcLoot(state, npc.name, npcState, collector);
    }
}

/** Find an item in an NPC's inventory by exact name/index, then partial. */
export function findNpcItem(items: NpcItem[], query: string): NpcItem | undefined {
    const q = query.toLowerCase().trim();
    return items.find(i => i.name.toLowerCase() === q || i.index.toLowerCase() === q)
        || items.find(i => i.name.toLowerCase().includes(q) || i.index.toLowerCase().includes(q));
}

/** Add an item stack to an NPC's inventory. */
export function addNpcItem(npcState: NpcState, item: NpcItem): void {
    const existing = npcState.items.find(i => i.index === item.index && i.name === item.name && i.price === item.price);
    if (existing) existing.quantity += item.quantity;
    else npcState.items.push({ ...item });
}

/** Remove `qty` of an item from an NPC's inventory. */
export function removeNpcItem(npcState: NpcState, item: NpcItem, qty: number): void {
    item.quantity -= qty;
    if (item.quantity <= 0) {
        const idx = npcState.items.indexOf(item);
        if (idx >= 0) npcState.items.splice(idx, 1);
    }
}

/** Format an NPC's items for sale as readable markdown lines. */
export function formatNpcWares(npcState: NpcState): string[] {
    return npcState.items
        .filter(i => i.price != null && i.quantity > 0)
        .map(i => `- ${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}: ${i.price}gp`);
}
