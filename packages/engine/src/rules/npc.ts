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
import type { Enemy, GameState, InventoryItem, NpcDisposition, NpcItem, NpcState } from '../types';
import { addGroundItem, sceneKey } from './scene';

export const NPC_DISPOSITIONS: readonly NpcDisposition[] = [
    'hostile',
    'unfriendly',
    'neutral',
    'friendly',
    'allied',
] as const;

/** Maximum number of concrete attitude reasons stored per NPC. */
export const MAX_ATTITUDE_NOTES = 5;

/** Minimum base market value (gp) an unfriendly merchant will consider buying. */
export const UNFRIENDLY_MIN_BUY_VALUE_GP = 10;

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

/** Resolve an NPC's effective disposition (defaults to 'neutral', synced with legacy `hostile` flag). */
export function getNpcDisposition(npcState: Pick<NpcState, 'disposition' | 'hostile'>): NpcDisposition {
    if (npcState.disposition === 'hostile' || npcState.hostile) return 'hostile';
    return npcState.disposition ?? 'neutral';
}

/** Update an NPC's disposition while keeping the `hostile` boolean flag strictly in sync. */
export function setNpcDispositionState(npcState: NpcState, disposition: NpcDisposition): void {
    npcState.disposition = disposition;
    if (disposition === 'hostile') npcState.hostile = true;
    else delete npcState.hostile;
}

/** Append a concrete attitude reason to an NPC's social memory (deduplicated, capped at MAX_ATTITUDE_NOTES). */
export function addNpcAttitudeNote(npcState: NpcState, reason: string): boolean {
    const clean = reason.trim();
    if (!clean) return false;
    const lower = clean.toLowerCase();
    const notes = (npcState.attitudeNotes ?? []).filter(n => n.toLowerCase() !== lower);
    notes.push(clean);
    while (notes.length > MAX_ATTITUDE_NOTES) notes.shift();
    npcState.attitudeNotes = notes;
    return true;
}

/** Remove attitude notes matching `query` (exact/substring, case-insensitive; or 'all'/'*'). Returns removed notes. */
export function removeNpcAttitudeNote(npcState: NpcState, query: string): string[] {
    const q = query.trim().toLowerCase();
    if (!q || !npcState.attitudeNotes?.length) return [];
    if (q === 'all' || q === '*') {
        const removed = [...npcState.attitudeNotes];
        delete npcState.attitudeNotes;
        return removed;
    }
    const kept: string[] = [];
    const removed: string[] = [];
    for (const note of npcState.attitudeNotes) {
        if (note.toLowerCase().includes(q)) removed.push(note);
        else kept.push(note);
    }
    if (kept.length > 0) npcState.attitudeNotes = kept;
    else delete npcState.attitudeNotes;
    return removed;
}

/** Effective buy price in gp after applying merchant disposition modifiers (~10% friendly discount, ~20% allied, +25% unfriendly). */
export function npcBuyPriceInGp(basePrice: number, disposition: NpcDisposition): number {
    switch (disposition) {
        case 'allied': return Math.max(1, Math.round(basePrice * 0.8));
        case 'friendly': return Math.max(1, Math.round(basePrice * 0.9));
        case 'unfriendly': return Math.max(1, Math.round(basePrice * 1.25));
        default: return Math.max(1, Math.round(basePrice));
    }
}

/** Effective sell payout in gp after applying merchant disposition modifiers (always below buy price for items >= 2gp). */
export function npcSellPriceInGp(slug: string, disposition: NpcDisposition): number {
    const market = itemPriceInGp(slug);
    let raw: number;
    switch (disposition) {
        case 'allied': raw = Math.floor(market * 0.7); break;
        case 'friendly': raw = Math.floor(market * 0.6); break;
        case 'unfriendly': raw = Math.floor(market * 0.4); break;
        default: raw = Math.floor(market * 0.5); break;
    }
    const buyPrice = npcBuyPriceInGp(market, disposition);
    const capped = market >= 2 ? Math.min(raw, Math.max(1, buyPrice - 1)) : raw;
    return Math.max(1, capped);
}

/** True when an item is low-value junk that an unfriendly merchant refuses to buy. */
export function isUnfriendlyJunk(item: Pick<InventoryItem, 'index' | 'type'>): boolean {
    return itemPriceInGp(item.index) < UNFRIENDLY_MIN_BUY_VALUE_GP;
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
        disposition: 'neutral',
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

/** Fuzzy match a template NPC anywhere in the campaign (prefers the current location). */
export function findTemplateNpc(state: GameState, query: string): NpcRecord | undefined {
    const here = findNpcHere(state, query);
    if (here) return here;
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    if (!template?.npcs.length) return undefined;
    const q = query.toLowerCase().trim();
    const npc = template.npcs.find(n => n.id === q)
        || template.npcs.find(n => n.name.toLowerCase() === q)
        || template.npcs.find(n => n.name.toLowerCase().startsWith(q))
        || template.npcs.find(n => n.name.toLowerCase().includes(q))
        || template.npcs.find(n => n.id.includes(q));
    return npc ? { npc, state: getNpcState(state, npc) } : undefined;
}

/**
 * Record witness reactions on other living, non-hostile NPCs at the current
 * location when the party attacks or kills an NPC in front of them.
 */
export function recordWitnessesOfViolence(state: GameState, victim: CampaignNpc, kind: 'attack' | 'kill'): string[] {
    if (!state.templateId || !state.currentLocationId) return [];
    const template = getCampaignTemplate(state.templateId);
    if (!template) return [];

    const fightingNpcIds = new Set(
        state.combat?.active
            ? state.combat.enemies.filter(e => e.hp > 0 && e.npcId).map(e => e.npcId!)
            : [],
    );
    const witnessedBy: string[] = [];
    for (const { npc: bystander } of npcsAtLocation(state, template, state.currentLocationId)) {
        if (bystander.id === victim.id) continue;
        if (fightingNpcIds.has(bystander.id)) continue;
        const bystanderState = getNpcState(state, bystander);
        if (bystanderState.status !== 'alive') continue;
        const disp = getNpcDisposition(bystanderState);
        if (disp === 'hostile') continue;

        const mutable = ensureNpcState(state, bystander);
        if (kind === 'kill') {
            removeNpcAttitudeNote(mutable, `Witnessed the party attack ${victim.name}`);
            addNpcAttitudeNote(mutable, `Witnessed the party kill ${victim.name}`);
        } else {
            addNpcAttitudeNote(mutable, `Witnessed the party attack ${victim.name}`);
        }
        if (disp === 'neutral' || disp === 'friendly' || disp === 'allied') {
            setNpcDispositionState(mutable, 'unfriendly');
        }
        witnessedBy.push(bystander.name);
    }
    return witnessedBy;
}

/**
 * Mark an NPC hostile due to an attack, recording the reason and notifying any
 * non-hostile bystanders present at the current location.
 */
export function markNpcAttacked(state: GameState, npc: CampaignNpc): NpcState {
    const npcState = ensureNpcState(state, npc);
    const wasHostile = getNpcDisposition(npcState) === 'hostile';
    setNpcDispositionState(npcState, 'hostile');
    addNpcAttitudeNote(npcState, 'Attacked by the party');
    if (!wasHostile) {
        recordWitnessesOfViolence(state, npc, 'attack');
    }
    return npcState;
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
    const wasDead = npcState.status === 'dead';
    npcState.hp = Math.max(0, enemy.hp);
    npcState.hp_max = enemy.hp_max;
    setNpcDispositionState(npcState, 'hostile');
    if (!npcState.attitudeNotes?.length) {
        addNpcAttitudeNote(npcState, 'Attacked by the party');
    }

    if (enemy.hp <= 0) {
        npcState.status = 'dead';
        dropNpcLoot(state, npc.name, npcState, collector);
        if (!wasDead) {
            recordWitnessesOfViolence(state, npc, 'kill');
        }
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

/** Format an NPC's items for sale as readable markdown lines (applying disposition pricing). */
export function formatNpcWares(npcState: NpcState): string[] {
    const disposition = getNpcDisposition(npcState);
    return npcState.items
        .filter(i => i.price != null && i.quantity > 0)
        .map(i => {
            const effective = npcBuyPriceInGp(i.price!, disposition);
            const priceNote = effective !== i.price ? `${effective}gp (base ${i.price}gp)` : `${effective}gp`;
            return `- ${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}: ${priceNote}`;
        });
}
