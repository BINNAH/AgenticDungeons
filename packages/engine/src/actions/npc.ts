/**
 * NPC actions: trade_with_npc (browse, buy, sell) and set_npc_disposition.
 */
import { Type } from '@sinclair/typebox';
import { getCampaignTemplate } from '../campaigns';
import {
    addNpcAttitudeNote, addNpcItem, ensureNpcState, findNpcHere, findNpcItem, findTemplateNpc, formatNpcWares,
    getNpcDisposition, isUnfriendlyJunk, itemPriceInGp, MAX_ATTITUDE_NOTES, npcBuyPriceInGp, npcSellPriceInGp,
    npcsAtLocation, removeNpcAttitudeNote, removeNpcItem, setNpcDispositionState, UNFRIENDLY_MIN_BUY_VALUE_GP,
} from '../rules/npc';
import { syncQuests } from '../rules/quests';
import type { NpcDisposition } from '../types';
import { findCharacter } from '../util';
import { cloneInv, findInventoryItem, recalcAc, removeFromInventory } from './character';
import { checkActor, checkCanAct } from './gates';
import { defineAction, NO_CAMPAIGN, textResult } from './types';

function describePricing(disposition: NpcDisposition): string | null {
    switch (disposition) {
        case 'allied': return 'allied (~20% discount, best sell rates)';
        case 'friendly': return 'friendly (~10% discount, better sell rates)';
        case 'unfriendly': return `unfriendly (+25% markup, lower sell rates, refuses low-value junk under ${UNFRIENDLY_MIN_BUY_VALUE_GP}gp)`;
        default: return null;
    }
}

export const tradeWithNpc = defineAction({
    name: 'trade_with_npc',
    label: 'Trade with NPC',
    description: 'Browse, buy from, or sell items to a merchant NPC at the current location. Prices adjust with NPC disposition (friendly ~10% discount & better sell rate, allied ~20%, unfriendly +25% markup & refuses low-value junk, hostile refuses trade). Selling is capped by the merchant\'s gold on hand. Not available during combat or with hostile/dead NPCs.',
    parameters: Type.Object({
        action: Type.Union([Type.Literal('browse'), Type.Literal('buy'), Type.Literal('sell')], {
            description: '"browse" lists stock and prices; "buy" purchases from the NPC; "sell" sells from the character\'s inventory to a merchant',
        }),
        character_name: Type.String({ description: 'Party member browsing, buying, or selling' }),
        npc: Type.String({ description: 'NPC name or id at the current location' }),
        item: Type.Optional(Type.String({ description: 'Item name or slug (required for buy and sell)' })),
        quantity: Type.Optional(Type.Integer({ description: 'How many to buy or sell (default 1)' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId, onCharacterUpdated } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) return textResult("Can't trade during combat.");

        const char = findCharacter(db.getCampaignCharacters(campaignId), params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);

        if (params.action !== 'browse') {
            const notTheirs = checkActor(ctx, char);
            if (notTheirs) return notTheirs;
            const cannot = checkCanAct(char);
            if (cannot) return cannot;
        }

        const match = findNpcHere(state, params.npc);
        if (!match) {
            const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
            const living = npcsAtLocation(state, template, state.currentLocationId).filter(r => r.state.status === 'alive');
            if (living.length === 0) return textResult(`"${params.npc}" isn't here. There are no living NPCs at this location.`);
            return textResult(`"${params.npc}" isn't here. Present: ${living.map(r => `${r.npc.name} (${r.npc.role})`).join(', ')}`);
        }

        const { npc, state: currentState } = match;
        if (currentState.status === 'dead') return textResult(`${npc.name} is dead.`);
        const disposition = getNpcDisposition(currentState);
        if (disposition === 'hostile') return textResult(`${npc.name} is hostile and refuses to trade.`);

        // ── Browse ──
        if (params.action === 'browse') {
            const wares = formatNpcWares(currentState);
            const roleTag = disposition !== 'neutral' ? `${npc.role}, ${disposition}` : npc.role;
            const lines = [`**${npc.name}** (${roleTag}) — Gold on hand: ${currentState.gold}gp`];
            const pricingNote = describePricing(disposition);
            if (pricingNote) lines.push(`Pricing: ${pricingNote}.`);
            if (currentState.attitudeNotes?.length) {
                lines.push(`Attitude memory: ${currentState.attitudeNotes.join('; ')}.`);
            }
            if (wares.length > 0) lines.push('', 'For sale:', ...wares);
            else lines.push('', `${npc.name} has nothing for sale.`);
            return textResult(lines.join('\n'));
        }

        const itemQ = (params.item || '').trim();
        if (!itemQ) return textResult(`Specify an item to ${params.action}.`);
        const qty = params.quantity ?? 1;
        if (qty <= 0) return textResult('Quantity must be positive.');

        const charInv = cloneInv(char.inventory);
        const npcState = ensureNpcState(state, npc);

        // ── Buy ──
        if (params.action === 'buy') {
            const forSale = npcState.items.filter(i => i.price != null && i.quantity > 0);
            if (forSale.length === 0) return textResult(`${npc.name} has nothing for sale.`);

            const stockItem = findNpcItem(forSale, itemQ);
            if (!stockItem) {
                return textResult(`${npc.name} doesn't sell "${params.item}". For sale:\n${formatNpcWares(npcState).join('\n')}`);
            }
            if (qty > stockItem.quantity) {
                return textResult(`${npc.name} only has ${stockItem.quantity} ${stockItem.name} in stock.`);
            }

            const baseUnitPrice = stockItem.price!;
            const unitPrice = npcBuyPriceInGp(baseUnitPrice, disposition);
            const totalCost = unitPrice * qty;
            const qtyLabel = qty === 1 ? stockItem.name : `${qty}× ${stockItem.name}`;
            if (charInv.gold < totalCost) {
                const modNote = unitPrice !== baseUnitPrice ? ` (${disposition} pricing)` : '';
                return textResult(`${char.name} has ${charInv.gold}gp, but ${qtyLabel} costs ${totalCost}gp${modNote}.`);
            }

            charInv.gold -= totalCost;
            npcState.gold += totalCost;
            removeNpcItem(npcState, stockItem, qty);

            const existing = charInv.items.find(i => i.index === stockItem.index);
            if (existing) existing.quantity += qty;
            else charInv.items.push({ index: stockItem.index, name: stockItem.name, type: stockItem.type, quantity: qty });

            db.updateCharacter(char.id, { inventory: charInv });
            const questSync = syncQuests(db, campaignId, state);
            db.saveGameState(campaignId, state);
            onCharacterUpdated?.(char.id);

            const modNote = unitPrice !== baseUnitPrice ? ` (${disposition} price, base ${baseUnitPrice * qty}gp)` : '';
            const questNote = questSync.updates.length ? `\n${questSync.updates.join('\n')}` : '';
            return textResult(`${char.name} buys ${qtyLabel} from ${npc.name} for ${totalCost}gp${modNote}. (${char.name}: ${charInv.gold}gp left)${questNote}`);
        }

        // ── Sell ──
        if (npc.role !== 'merchant') {
            return textResult(`${npc.name} isn't a merchant and doesn't buy gear. Use give_item to hand them something.`);
        }
        const lowerQ = itemQ.toLowerCase();
        if (lowerQ === 'gold' || lowerQ === 'gp' || lowerQ === 'coins') {
            return textResult("You can't sell gold. Use give_item to hand coins to an NPC.");
        }

        const charItem = findInventoryItem(charInv.items, itemQ);
        if (!charItem) {
            const list = charInv.items.map(i => `${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ') || 'none';
            return textResult(`${char.name} doesn't have "${params.item}". Inventory: ${list}`);
        }
        if (qty > charItem.quantity) {
            return textResult(`${char.name} only has ${charItem.quantity} ${charItem.name}, can't sell ${qty}.`);
        }

        if (disposition === 'unfriendly' && isUnfriendlyJunk(charItem)) {
            return textResult(`${npc.name} is unfriendly and refuses to buy low-value junk like ${charItem.name} (only considers goods worth at least ${UNFRIENDLY_MIN_BUY_VALUE_GP}gp).`);
        }

        const unitPrice = npcSellPriceInGp(charItem.index, disposition);
        const totalPayout = unitPrice * qty;
        const qtyLabel = qty === 1 ? charItem.name : `${qty}× ${charItem.name}`;
        if (npcState.gold < totalPayout) {
            return textResult(`${npc.name} only has ${npcState.gold}gp on hand and can't pay ${totalPayout}gp for ${qtyLabel}.`);
        }

        const unequippedMsg = removeFromInventory(charInv, charItem, qty);
        charInv.gold += totalPayout;
        npcState.gold -= totalPayout;
        addNpcItem(npcState, {
            index: charItem.index,
            name: charItem.name,
            type: charItem.type,
            quantity: qty,
            price: itemPriceInGp(charItem.index),
        });

        const acAfter = recalcAc(char, charInv);
        const acChanged = acAfter !== char.ac;
        db.updateCharacter(char.id, acChanged ? { inventory: charInv, ac: acAfter } : { inventory: charInv });
        db.saveGameState(campaignId, state);
        onCharacterUpdated?.(char.id);

        const rateNote = disposition !== 'neutral' ? `, ${disposition} rate` : '';
        const acNote = acChanged ? ` (${char.name}'s AC: ${acAfter})` : '';
        return textResult(`${char.name} sells ${qtyLabel} to ${npc.name} for ${totalPayout}gp (${unitPrice}gp each${rateNote}).${unequippedMsg}${acNote} (${char.name}: ${charInv.gold}gp, ${npc.name}: ${npcState.gold}gp left)`);
    },
});

export const setNpcDisposition = defineAction({
    name: 'set_npc_disposition',
    label: 'Set NPC Disposition',
    description: `Record a lasting shift in how a living campaign NPC feels toward the party, with a concrete reason (capped at ${MAX_ATTITUDE_NOTES} recent notes). Disposition affects merchant prices, favors, and social check DCs. Hostile NPCs will not revert to a non-hostile disposition unless clear_reason is explicitly provided explaining what ended hostilities (or matching a grudge note to clear).`,
    parameters: Type.Object({
        npc: Type.String({ description: 'Campaign NPC name or id (prefers NPCs at the current location)' }),
        disposition: Type.Union([
            Type.Literal('hostile'),
            Type.Literal('unfriendly'),
            Type.Literal('neutral'),
            Type.Literal('friendly'),
            Type.Literal('allied'),
        ], { description: 'New disposition: "hostile", "unfriendly", "neutral", "friendly", or "allied"' }),
        reason: Type.String({ description: 'Concrete reason for how they feel (e.g. "Threatened her in the square", "Returned her stolen supplies")' }),
        clear_reason: Type.Optional(Type.String({
            description: 'Optional existing attitude note (or substring, or "all") to remove; required when de-escalating a hostile NPC to explain what ended hostilities',
        })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (!state.templateId) {
            return textResult('No campaign template loaded — use scene_note to record attitudes for improvised NPCs.');
        }

        const reason = (params.reason || '').trim();
        if (!reason) {
            return textResult('Provide a concrete reason for the disposition change.');
        }

        const match = findTemplateNpc(state, params.npc);
        if (!match) {
            const template = getCampaignTemplate(state.templateId);
            const here = npcsAtLocation(state, template, state.currentLocationId)
                .filter(r => r.state.status === 'alive')
                .map(r => r.npc.name);
            const fallback = here.length > 0 ? ` Living NPCs here: ${here.join(', ')}.` : '';
            return textResult(`NPC "${params.npc}" not found in this campaign.${fallback} Use scene_note for improvised NPCs.`);
        }

        const { npc, state: current } = match;
        if (current.status === 'dead') {
            return textResult(`${npc.name} is dead; their disposition can no longer change.`);
        }

        const prev = getNpcDisposition(current);
        const clearQuery = (params.clear_reason || '').trim();

        // Guard against hostile NPCs silently reverting unless explicitly cleared.
        if (prev === 'hostile' && params.disposition !== 'hostile') {
            if (state.combat?.active && state.combat.enemies.some(e => e.npcId === npc.id && e.hp > 0)) {
                return textResult(`${npc.name} is actively fighting in combat — resolve or end combat before changing their hostile disposition.`);
            }
            if (!clearQuery) {
                return textResult(`${npc.name} is hostile and will not silently revert to ${params.disposition}. Pass clear_reason explaining what concrete amends, surrender, or magic ended hostilities (or matching the grudge to clear).`);
            }
        }

        const npcState = ensureNpcState(state, npc);
        const removed = clearQuery ? removeNpcAttitudeNote(npcState, clearQuery) : [];
        setNpcDispositionState(npcState, params.disposition);
        addNpcAttitudeNote(npcState, reason);

        db.saveGameState(campaignId, state);

        const shift = prev === params.disposition
            ? `${npc.name} remains **${params.disposition}**`
            : `${npc.name}'s disposition shifts: **${prev} → ${params.disposition}**`;
        const lines = [`${shift}. Reason: "${reason}".`];
        if (removed.length > 0) {
            lines.push(`Cleared note${removed.length === 1 ? '' : 's'}: ${removed.map(n => `"${n}"`).join(', ')}.`);
        } else if (prev === 'hostile' && params.disposition !== 'hostile' && clearQuery) {
            lines.push(`Hostility cleared (${clearQuery}).`);
        }
        if (npcState.attitudeNotes && npcState.attitudeNotes.length > 1) {
            lines.push(`Social memory (${npcState.attitudeNotes.length}/${MAX_ATTITUDE_NOTES}): ${npcState.attitudeNotes.join('; ')}.`);
        }
        return textResult(lines.join('\n'));
    },
});
