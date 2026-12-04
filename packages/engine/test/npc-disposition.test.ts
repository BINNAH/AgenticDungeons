/**
 * Tests for structured NPC disposition, social memory (attitudeNotes),
 * merchant pricing modifiers, hostile de-escalation guards, violence witnesses,
 * <game-state> / move_to surfacing, and SQLite persistence.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    buildStateNote, DM_SYSTEM_PROMPT, GameDB, getNpcDisposition, MAX_ATTITUDE_NOTES,
    moveTo, npcBuyPriceInGp, npcSellPriceInGp, setNpcDisposition, tradeWithNpc, unitAction,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, run, setup } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
});

function inMillhaven() {
    const s = setup();
    const aria = addCharacter(s.db, s.campaignId, {
        ...FIGHTER,
        inventory: {
            equipped: { weapon: 'longsword', armor: 'chain-mail', shield: true },
            items: [
                { index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' },
                { index: 'chain-mail', name: 'Chain Mail', quantity: 1, type: 'armor' },
                { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
                { index: 'dagger', name: 'Dagger', quantity: 2, type: 'weapon' },
                { index: 'rusted-spoon', name: 'Rusted Spoon', quantity: 1, type: 'item' },
            ],
            gold: 100,
        },
    });
    s.db.saveGameState(s.campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
    return { ...s, aria };
}

describe('set_npc_disposition & social memory', () => {
    it('shifts disposition, caps attitudeNotes at MAX_ATTITUDE_NOTES, deduplicates, and supports clear_reason', async () => {
        const { db, campaignId, ctx } = inMillhaven();
        await run(moveTo, ctx, { location: 'millhaven' });

        const first = await run(setNpcDisposition, ctx, {
            npc: 'Elder Maren',
            disposition: 'friendly',
            reason: 'Returned her stolen supplies',
        });
        expect(first.text).toContain('neutral → friendly');
        expect(first.text).toContain('Returned her stolen supplies');

        // Add more notes beyond MAX_ATTITUDE_NOTES (5) — oldest drops off
        for (let i = 1; i <= MAX_ATTITUDE_NOTES; i++) {
            await run(setNpcDisposition, ctx, {
                npc: 'Elder Maren',
                disposition: 'friendly',
                reason: `Deed ${i}`,
            });
        }
        const maren = db.loadGameState(campaignId).npcs?.elder_maren;
        expect(maren?.disposition).toBe('friendly');
        expect(maren?.hostile).toBeUndefined();
        expect(maren?.attitudeNotes).toEqual(['Deed 1', 'Deed 2', 'Deed 3', 'Deed 4', 'Deed 5']);

        // Deduplicates case-insensitively without growing past cap
        await run(setNpcDisposition, ctx, {
            npc: 'Elder Maren',
            disposition: 'allied',
            reason: 'deed 1',
        });
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.attitudeNotes).toEqual([
            'Deed 2', 'Deed 3', 'Deed 4', 'Deed 5', 'deed 1',
        ]);

        // clear_reason removes matching note while recording new reason
        const cleared = await run(setNpcDisposition, ctx, {
            npc: 'Elder Maren',
            disposition: 'neutral',
            reason: 'Demanded extra coin',
            clear_reason: 'deed 2',
        });
        expect(cleared.text).toContain('Cleared note: "Deed 2"');
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.attitudeNotes).not.toContain('Deed 2');
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.attitudeNotes).toContain('Demanded extra coin');
    });

    it('guards against hostile NPCs silently reverting unless clear_reason is provided and keeps hostile flag synced', async () => {
        const { db, campaignId, ctx } = inMillhaven();
        await run(moveTo, ctx, { location: 'millhaven' });

        await run(setNpcDisposition, ctx, {
            npc: 'Brin',
            disposition: 'hostile',
            reason: 'Tried to rob his forge',
        });
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith).toMatchObject({
            disposition: 'hostile',
            hostile: true,
            attitudeNotes: ['Tried to rob his forge'],
        });

        // Attempting to revert without clear_reason is refused
        const blocked = await run(setNpcDisposition, ctx, {
            npc: 'Brin',
            disposition: 'unfriendly',
            reason: 'Party walked away',
        });
        expect(blocked.text).toMatch(/will not silently revert|clear_reason/i);
        expect(getNpcDisposition(db.loadGameState(campaignId).npcs!.brin_the_smith!)).toBe('hostile');

        // Providing clear_reason explicitly clears hostility and removes the matching grudge note
        const eased = await run(setNpcDisposition, ctx, {
            npc: 'Brin',
            disposition: 'unfriendly',
            reason: 'Paid 20gp restitution and returned his tools',
            clear_reason: 'rob his forge',
        });
        expect(eased.text).toContain('hostile → unfriendly');
        expect(eased.text).toContain('Cleared note: "Tried to rob his forge"');
        const brin = db.loadGameState(campaignId).npcs!.brin_the_smith!;
        expect(brin.disposition).toBe('unfriendly');
        expect(brin.hostile).toBeUndefined();
        expect(brin.attitudeNotes).toEqual(['Paid 20gp restitution and returned his tools']);
    });

    it('refuses changing disposition on dead NPCs or with empty reason', async () => {
        const { db, campaignId, ctx } = inMillhaven();
        await run(moveTo, ctx, { location: 'millhaven' });

        const empty = await run(setNpcDisposition, ctx, {
            npc: 'Elder Maren',
            disposition: 'friendly',
            reason: '   ',
        });
        expect(empty.text).toMatch(/concrete reason/i);

        restore = maxRolls();
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Elder Maren' });
        const dead = await run(setNpcDisposition, ctx, {
            npc: 'Elder Maren',
            disposition: 'friendly',
            reason: 'Apologized to her corpse',
            clear_reason: 'Attacked',
        });
        expect(dead.text).toContain('Elder Maren is dead');
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.status).toBe('dead');
    });

    it('documents set_npc_disposition in DM_SYSTEM_PROMPT', () => {
        expect(DM_SYSTEM_PROMPT).toContain('set_npc_disposition');
        expect(DM_SYSTEM_PROMPT).toContain('clear_reason');
    });
});

describe('merchant pricing modifiers', () => {
    it('computes discount, markup, and sell rates without buy/sell arbitrage', () => {
        expect(npcBuyPriceInGp(50, 'neutral')).toBe(50);
        expect(npcBuyPriceInGp(50, 'friendly')).toBe(45);
        expect(npcBuyPriceInGp(50, 'allied')).toBe(40);
        expect(npcBuyPriceInGp(50, 'unfriendly')).toBe(63);

        expect(npcSellPriceInGp('chain-shirt', 'neutral')).toBe(25);
        expect(npcSellPriceInGp('chain-shirt', 'friendly')).toBe(30);
        expect(npcSellPriceInGp('chain-shirt', 'allied')).toBe(35);
        expect(npcSellPriceInGp('chain-shirt', 'unfriendly')).toBe(20);

        for (const disp of ['unfriendly', 'neutral', 'friendly', 'allied'] as const) {
            expect(npcSellPriceInGp('dagger', disp)).toBeLessThan(npcBuyPriceInGp(2, disp));
            expect(npcSellPriceInGp('shield', disp)).toBeLessThan(npcBuyPriceInGp(10, disp));
            expect(npcSellPriceInGp('longsword', disp)).toBeLessThan(npcBuyPriceInGp(15, disp));
        }
    });

    it('applies friendly (~10%), allied (~20%), unfriendly (+25% & no junk), and hostile refusal in trade_with_npc', async () => {
        const { db, campaignId, ctx, aria } = inMillhaven();
        await run(moveTo, ctx, { location: 'millhaven' });

        // Friendly: 50gp healing potion drops to 45gp; shield (10gp) sells for 6gp instead of 5gp
        await run(setNpcDisposition, ctx, { npc: 'Brin', disposition: 'friendly', reason: 'Cleared the goblin scouts' });
        const browseFriendly = await run(tradeWithNpc, ctx, { action: 'browse', character_name: 'Aria', npc: 'Brin' });
        expect(browseFriendly.text).toContain('merchant, friendly');
        expect(browseFriendly.text).toContain('Potion Of Healing ×2: 45gp (base 50gp)');

        const buyFriendly = await run(tradeWithNpc, ctx, { action: 'buy', character_name: 'Aria', npc: 'Brin', item: 'potion-of-healing' });
        expect(buyFriendly.text).toContain('for 45gp (friendly price, base 50gp)');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(55);

        const sellFriendly = await run(tradeWithNpc, ctx, { action: 'sell', character_name: 'Aria', npc: 'Brin', item: 'shield' });
        expect(sellFriendly.text).toContain('for 6gp (6gp each, friendly rate)');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(61);

        // Allied: 50gp potion drops to 40gp; longsword (15gp) sells for 10gp (70% floor)
        await run(setNpcDisposition, ctx, { npc: 'Brin', disposition: 'allied', reason: 'Saved Millhaven' });
        const buyAllied = await run(tradeWithNpc, ctx, { action: 'buy', character_name: 'Aria', npc: 'Brin', item: 'potion-of-healing' });
        expect(buyAllied.text).toContain('for 40gp (allied price, base 50gp)');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(21);

        const sellAllied = await run(tradeWithNpc, ctx, { action: 'sell', character_name: 'Aria', npc: 'Brin', item: 'longsword' });
        expect(sellAllied.text).toContain('for 10gp (10gp each, allied rate)');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(31);

        // Unfriendly: +25% markup (15gp warhammer → 19gp), refuses low-value junk (< 10gp)
        await run(setNpcDisposition, ctx, { npc: 'Brin', disposition: 'unfriendly', reason: 'Insulted his smithing' });
        const browseUnfriendly = await run(tradeWithNpc, ctx, { action: 'browse', character_name: 'Aria', npc: 'Brin' });
        expect(browseUnfriendly.text).toContain('merchant, unfriendly');
        expect(browseUnfriendly.text).toContain('Warhammer: 19gp (base 15gp)');

        const buyUnfriendly = await run(tradeWithNpc, ctx, { action: 'buy', character_name: 'Aria', npc: 'Brin', item: 'warhammer' });
        expect(buyUnfriendly.text).toContain('for 19gp (unfriendly price, base 15gp)');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(12);

        const junkDagger = await run(tradeWithNpc, ctx, { action: 'sell', character_name: 'Aria', npc: 'Brin', item: 'dagger' });
        expect(junkDagger.text).toMatch(/unfriendly.*refuses to buy low-value junk/i);
        const junkSpoon = await run(tradeWithNpc, ctx, { action: 'sell', character_name: 'Aria', npc: 'Brin', item: 'rusted-spoon' });
        expect(junkSpoon.text).toMatch(/unfriendly.*refuses to buy low-value junk/i);

        // Hostile: refuses trade completely
        await run(setNpcDisposition, ctx, { npc: 'Brin', disposition: 'hostile', reason: 'Pulled a knife on him' });
        const hostileTrade = await run(tradeWithNpc, ctx, { action: 'browse', character_name: 'Aria', npc: 'Brin' });
        expect(hostileTrade.text).toContain('hostile and refuses to trade');
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith?.hostile).toBe(true);
    });
});

describe('combat violence, witnesses, <game-state>, move_to, and persistence', () => {
    it('sets attacked/killed NPCs hostile and records witness notes on other town NPCs present', async () => {
        const { db, campaignId, ctx } = inMillhaven();
        await run(moveTo, ctx, { location: 'millhaven' });

        // Attack and kill Elder Maren while Brin the Smith is in Millhaven
        restore = maxRolls();
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Elder Maren' });

        const state = db.loadGameState(campaignId);
        expect(state.npcs?.elder_maren).toMatchObject({
            status: 'dead',
            disposition: 'hostile',
            hostile: true,
        });
        expect(state.npcs?.elder_maren?.attitudeNotes).toContain('Attacked by the party');

        // Brin witnessed the murder: drops to unfriendly with a witness note
        expect(state.npcs?.brin_the_smith?.disposition).toBe('unfriendly');
        expect(state.npcs?.brin_the_smith?.attitudeNotes).toEqual(['Witnessed the party kill Elder Maren']);

        // <game-state> surfaces Brin's disposition and witness note while keeping NPCs here clean
        const note = buildStateNote(db, campaignId);
        expect(note).toContain('NPCs here: Brin the Smith (merchant, unfriendly, 40gp).');
        expect(note).toContain('NPC attitudes: Brin the Smith [unfriendly: Witnessed the party kill Elder Maren]');
        expect(note).not.toMatch(/^NPCs here:.*Elder Maren/m);

        // Leaving and returning via move_to surfaces disposition, witness note, and social DC hint
        await run(moveTo, ctx, { location: 'forest_trail' });
        const back = await run(moveTo, ctx, { location: 'millhaven' });
        expect(back.text).toContain('**Brin the Smith** (merchant, unfriendly)');
        expect(back.text).toContain('Witnessed the party kill Elder Maren');
        expect(back.text).toContain('higher Persuasion/Deception DCs');
    });

    it('persists disposition and attitudeNotes across SQLite reloads', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-disp-'));
        const dbPath = join(dir, 'game.db');
        try {
            const db1 = new GameDB(dbPath);
            const camp = db1.createCampaign({ name: 'Persistence Test' });
            addCharacter(db1, camp.id, FIGHTER);
            db1.saveGameState(camp.id, { combat: null, enemies: [], templateId: 'goblin_cave', currentLocationId: 'millhaven', visitedLocations: ['millhaven'] });

            await run(setNpcDisposition, { db: db1, campaignId: camp.id }, {
                npc: 'Elder Maren',
                disposition: 'unfriendly',
                reason: 'Threatened her in the square',
            });
            db1.close();

            const db2 = new GameDB(dbPath);
            const loaded = db2.loadGameState(camp.id);
            expect(loaded.npcs?.elder_maren).toMatchObject({
                disposition: 'unfriendly',
                attitudeNotes: ['Threatened her in the square'],
            });
            expect(buildStateNote(db2, camp.id)).toContain('Elder Maren [unfriendly: Threatened her in the square]');
            db2.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
