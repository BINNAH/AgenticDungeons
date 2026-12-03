/**
 * Merchant trading action: trade_with_npc (browse, buy, sell).
 */
import { Type } from '@sinclair/typebox';
import { getCampaignTemplate } from '../campaigns';
import {
    addNpcItem, ensureNpcState, findNpcHere, findNpcItem, formatNpcWares, itemPriceInGp, itemSellPriceInGp,
    npcsAtLocation, removeNpcItem,
} from '../rules/npc';
import { syncQuests } from '../rules/quests';
import { findCharacter } from '../util';
import { cloneInv, findInventoryItem, recalcAc, removeFromInventory } from './character';
import { checkActor, checkCanAct } from './gates';
import { defineAction, NO_CAMPAIGN, textResult } from './types';

export const tradeWithNpc = defineAction({
    name: 'trade_with_npc',
    label: 'Trade with NPC',
    description: 'Browse, buy from, or sell items to a merchant NPC at the current location. Buying charges the item\'s listed price; selling pays half its SRD market value (minimum 1gp), capped by the merchant\'s gold on hand. Not available during combat or with hostile/dead NPCs.',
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
        if (currentState.hostile) return textResult(`${npc.name} is hostile and refuses to trade.`);

        // ── Browse ──
        if (params.action === 'browse') {
            const wares = formatNpcWares(currentState);
            const lines = [`**${npc.name}** (${npc.role}) — Gold on hand: ${currentState.gold}gp`];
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

            const totalCost = stockItem.price! * qty;
            const qtyLabel = qty === 1 ? stockItem.name : `${qty}× ${stockItem.name}`;
            if (charInv.gold < totalCost) {
                return textResult(`${char.name} has ${charInv.gold}gp, but ${qtyLabel} costs ${totalCost}gp.`);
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

            const questNote = questSync.updates.length ? `\n${questSync.updates.join('\n')}` : '';
            return textResult(`${char.name} buys ${qtyLabel} from ${npc.name} for ${totalCost}gp. (${char.name}: ${charInv.gold}gp left)${questNote}`);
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

        const unitPrice = itemSellPriceInGp(charItem.index);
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

        const acNote = acChanged ? ` (${char.name}'s AC: ${acAfter})` : '';
        return textResult(`${char.name} sells ${qtyLabel} to ${npc.name} for ${totalPayout}gp (${unitPrice}gp each).${unequippedMsg}${acNote} (${char.name}: ${charInv.gold}gp, ${npc.name}: ${npcState.gold}gp left)`);
    },
});
