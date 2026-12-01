import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    buildStateNote, CombatEventCollector, createPlayerTurn, damagePC, dropItem, giveItem,
    moveTo, spawnEnemies, startCombat, takeItem, unitAction,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
    vi.restoreAllMocks();
});

describe('party corpse loot', () => {
    it('keeps gear while unconscious, then drops every possession on death from further damage', () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const inventory = structuredClone(aria.inventory!);
        const state = db.loadGameState(campaignId);
        const collector = new CombatEventCollector();

        damagePC(aria, 12, false, state, ctx, collector);
        expect(aria.died_at).toBeNull();
        expect(db.getCharacter(aria.id)?.inventory).toEqual(inventory);
        expect(state.groundItems).toBeUndefined();
        damagePC(aria, 1, false, state, ctx, collector);
        damagePC(aria, 1, true, state, ctx, collector);

        expect(aria.died_at).not.toBeNull();
        expect(aria.inventory).toEqual({ equipped: {}, items: [], gold: 0 });
        expect(aria.ac).toBe(12); // no chain mail or shield
        expect(db.getCharacter(aria.id)).toMatchObject({ inventory: aria.inventory, ac: 12 });
        expect(db.loadGameState(campaignId).groundItems?.here).toEqual([
            { index: 'gold', name: 'Gold', type: 'gold', quantity: inventory.gold, where: 'on Aria' },
            ...inventory.items.map(item => ({ ...item, where: 'on Aria' })),
        ]);
        expect(state.dyingPCs?.[aria.id]).toBeUndefined();

        // Neither the same object nor a freshly loaded corpse can drop a second copy.
        const loot = structuredClone(state.groundItems);
        damagePC(aria, 100, true, state, ctx, collector);
        damagePC(db.getCampaignCharacters(campaignId)[0], 100, true, state, ctx, collector);
        expect(state.groundItems).toEqual(loot);
        expect(collector.events.filter(e => e.type === 'character_died')).toHaveLength(1);
    });

    it.each([false, true])('lets the speaker loot a slain party member (AI ally: %s), only at the death location', async ai => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        db.setAutoCombat(campaignId, bram.id, ai);
        db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
        await run(moveTo, ctx, { location: 'millhaven' });
        await run(moveTo, ctx, { location: 'forest_trail' });
        const message = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };

        restore = maxRolls(); // 19 damage kills the 7-HP wizard outright
        const killed = await run(unitAction, message, { character_name: 'Aria', action_type: 'attack', target: 'Bram' });
        expect(killed.result.details.events).toContainEqual(expect.objectContaining({ type: 'character_died', reason: 'massive_damage' }));
        expect(killed.text).toContain('Loot on Bram: 10gp, Quarterstaff, Dagger.');
        expect(db.getCharacter(bram.id)?.inventory).toEqual({ equipped: {}, items: [], gold: 0 });
        expect(buildStateNote(db, campaignId)).toContain('Quarterstaff (on Bram)');

        const refusedGive = await run(giveItem, message, { from_character: 'Bram', to_character: 'Aria', item: 'gold' });
        expect(refusedGive.text).toContain('Nothing transferred. Use take_item as the living character');
        const refusedDrop = await run(dropItem, message, { character_name: 'Bram', item: 'quarterstaff' });
        expect(refusedDrop.text).toContain('Nothing dropped. Use take_item as the living character');
        expect((await run(giveItem, message, { from_character: 'Aria', to_character: 'Bram', item: 'gold' })).text)
            .toContain("Bram is dead — you can't hand items to them");

        await run(moveTo, ctx, { location: 'millhaven' });
        expect(buildStateNote(db, campaignId)).not.toContain('Quarterstaff (on Bram)');
        expect((await run(takeItem, message, { character_name: 'Aria', item: 'Quarterstaff (on Bram)' })).text)
            .not.toContain('Aria takes');
        await run(moveTo, ctx, { location: 'forest_trail' });

        expect((await run(takeItem, message, { character_name: 'Aria', item: 'Quarterstaff (on Bram)' })).text)
            .toContain('Aria takes Quarterstaff.');
        expect((await run(takeItem, message, { character_name: 'Aria', item: '10gp (on Bram)' })).text)
            .toContain('Aria takes +10gp (on Bram).');
        expect((await run(takeItem, message, { character_name: 'Aria', item: 'Dagger (on Bram)' })).text)
            .toContain('Aria takes Dagger.');
        expect((await run(takeItem, message, { character_name: 'Aria', item: 'quarterstaff' })).text)
            .not.toContain('Aria takes');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(20);
        expect(db.getCharacter(aria.id)?.inventory?.items.find(i => i.index === 'quarterstaff')?.quantity).toBe(1);
        expect(db.loadGameState(campaignId).groundItems?.forest_trail).toBeUndefined();
    });

    it.each([false, true])('drops loot on a fatal rolled death save (AI ally: %s)', async ai => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 20 } });
        addCharacter(db, campaignId, WIZARD);
        db.setAutoCombat(campaignId, aria.id, ai);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        db.setHpCurrent(aria.id, 0);
        db.saveGameState(campaignId, {
            ...db.loadGameState(campaignId),
            dyingPCs: { [aria.id]: { successes: 0, failures: 1, stable: false } },
        });
        restore = minRolls(); // Aria wins initiative, then rolls a fatal natural 1.
        const { result } = await run(startCombat, ctx, { enemy_names: [] });
        expect(result.details.events).toContainEqual(expect.objectContaining({ type: 'death_save', result: 'nat_1_fail' }));
        expect(db.getCharacter(aria.id)?.died_at).not.toBeNull();
        expect(db.getCharacter(aria.id)?.inventory).toEqual({ equipped: {}, items: [], gold: 0 });
        expect(db.loadGameState(campaignId).groundItems?.here).toContainEqual(
            expect.objectContaining({ index: 'longsword', quantity: 1, where: 'on Aria' }),
        );
    });

    it('resurrection leaves dropped possessions alone, and another death drops only reacquired gear', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        const cleric = addCharacter(db, campaignId, { ...FIGHTER, name: 'Cora', class: 'cleric', level: 5 });
        db.updateCharacter(cleric.id, { spell_state: { ...cleric.spell_state!, preparedSpells: ['revivify'] } });
        damagePC(db.getCampaignCharacters(campaignId)[0], 24, false, db.loadGameState(campaignId), ctx, new CombatEventCollector());
        const bramTurn = { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) };
        await run(takeItem, bramTurn, { character_name: 'Bram', item: 'Longsword (on Aria)' });
        await run(takeItem, bramTurn, { character_name: 'Bram', item: '10gp (on Aria)' });
        const remaining = db.loadGameState(campaignId).groundItems;

        const revived = await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', detail: 'Revivify', target: 'Aria' });
        expect(revived.text).toContain('Aria returns with 1 HP');
        expect(db.getCharacter(aria.id)).toMatchObject({ died_at: null, ac: 12, inventory: { equipped: {}, items: [], gold: 0 } });
        expect(db.loadGameState(campaignId).groundItems).toEqual(remaining);

        // Living ownership checks still apply, including when someone just came back.
        expect((await run(giveItem, bramTurn, { from_character: 'Aria', to_character: 'Bram', item: 'gold' })).text)
            .toContain("Can't act for Aria");
        await run(giveItem, bramTurn, { from_character: 'Bram', to_character: 'Aria', item: 'longsword' });
        damagePC(db.getCampaignCharacters(campaignId)[0], 13, false, db.loadGameState(campaignId), ctx, new CombatEventCollector());
        const ground = db.loadGameState(campaignId).groundItems?.here;
        expect(ground?.filter(i => i.index === 'longsword')).toEqual([
            { index: 'longsword', name: 'Longsword', type: 'weapon', quantity: 1, where: 'on Aria' },
        ]);
        expect(ground?.some(i => i.type === 'gold')).toBe(false);
        expect(db.getCharacter(bram.id)?.inventory?.gold).toBe(20);
    });

    it('rolls back the death and inventory removal if saving the loot fails', () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const inventory = structuredClone(aria.inventory);
        const state = db.loadGameState(campaignId);
        vi.spyOn(db, 'saveGameState').mockImplementationOnce(() => { throw new Error('save failed'); });

        expect(() => damagePC(aria, 24, false, state, ctx, new CombatEventCollector())).toThrow('save failed');
        expect(db.getCharacter(aria.id)).toMatchObject({ died_at: null, inventory });
        expect(aria.died_at).toBeNull();
        expect(aria.inventory).toEqual(inventory);
        expect(state.groundItems).toBeUndefined();
        expect(db.loadGameState(campaignId).groundItems).toBeUndefined();
    });
});
