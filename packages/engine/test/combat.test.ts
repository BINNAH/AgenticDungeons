import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    COMBAT_EVENTS_MARKER, CombatEventCollector, createPlayerTurn, damagePC, healPC, resolveCast,
    spawnEnemies, startCombat, unitAction, useConsumable, type CombatEvent, type NpcBrain,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
    vi.restoreAllMocks();
});

const types = (events: CombatEvent[] | undefined) => (events ?? []).map(e => e.type);

describe('unit_action', () => {
    it('refuses when there is no campaign', async () => {
        const { db } = setup();
        const { text } = await run(unitAction, { db, campaignId: null }, { character_name: 'Aria', action_type: 'dodge' });
        expect(text).toMatch(/No active campaign/);
    });

    it('auto-starts combat when attacking a scene enemy, and a crit kills a goblin', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = maxRolls();
        const { text, result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });

        // Initiative ties at 22 (d20 20 + 2 each); ties go to PCs, so Aria acts first.
        expect(text.startsWith(COMBAT_EVENTS_MARKER)).toBe(true);
        expect(types(result.details.events)).toEqual(expect.arrayContaining(['combat_start', 'initiative', 'attack', 'damage', 'combat_end']));

        const attack = result.details.events!.find(e => e.type === 'attack');
        expect(attack).toMatchObject({ attacker: 'Aria', target: 'Goblin', crit: true, hit: true });
        const damage = result.details.events!.find(e => e.type === 'damage');
        expect(damage).toMatchObject({ amount: 19, killed: true }); // 1d8 max ×2 + STR 3
        expect(result.details.events!.find(e => e.type === 'combat_end')).toMatchObject({ reason: 'victory', xp_total: 50 });

        const after = db.loadGameState(campaignId);
        expect(after.combat?.active).toBe(false);
        // The slain goblin is gone from the scene, so it can't be fought again at full HP.
        expect(after.enemies).toEqual([]);
        const again = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(again.text).not.toMatch(/COMBAT BEGINS/);
    });

    it('lets the player re-decide when an enemy wins initiative, then allows one action next message', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = minRolls(); // everything rolls 1: Aria 1 vs goblin 1+2 = 3

        // Message 1: "I attack the goblin" → combat starts, goblin acts first
        const message1 = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        const first = await run(unitAction, message1, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(first.text).toMatch(/It's Aria's turn — ask their player/);
        const goblinAttack = first.result.details.events!.find(e => e.type === 'attack');
        expect(goblinAttack).toMatchObject({ attacker: 'Goblin', target: 'Aria', hit: false, fumble: true });

        // The DM retries the declared attack in the same message
        const blocked = await run(unitAction, message1, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(blocked.text).toMatch(/action for this message is already used/);

        // Message 2: the player chooses
        const message2 = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        const allowed = await run(unitAction, message2, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        const events = allowed.result.details.events!;
        expect(events.filter(e => e.type === 'attack').map(e => (e as { attacker: string }).attacker)).toEqual(['Aria', 'Goblin']);
        expect(events.at(-2)).toMatchObject({ type: 'turn_prompt', name: 'Aria', characterType: 'pc' });

        // It's Aria's turn again, but message 2's action is spent: no chaining rounds
        const chained = await run(unitAction, message2, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(chained.text).toMatch(/already used/);
    });

    it('refuses to act for a character the speaker does not control', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        const turn = createPlayerTurn('Bram', [bram.id]);
        const { text } = await run(unitAction, { ...ctx, turn }, { character_name: 'Aria', action_type: 'dodge' });
        expect(text).toMatch(/Can't act for Aria: this message is from Bram/);
    });

    it('matches control by character id, not by similar names', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, name: 'Bram' });
        const abram = addCharacter(db, campaignId, { ...WIZARD, name: 'Abram' });
        const turn = createPlayerTurn('Abram', [abram.id]);
        const { text } = await run(unitAction, { ...ctx, turn }, { character_name: 'Bram', action_type: 'dodge' });
        expect(text).toMatch(/Can't act for Bram/);
    });

    it('enforces turn order in combat', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin', count: 2 }] });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: [] });
        // Aria (1+2=3) ties both goblins at 3 and goes first; Bram (1+0) is last.
        const { text } = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'dodge' });
        expect(text).toMatch(/It's not Bram's turn — it's Aria's/);
    });

    it('applies turn order to potions too', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, {
            ...WIZARD,
            stats: { ...WIZARD.stats!, dex: 10 },
            inventory: { equipped: {}, items: [{ index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' }], gold: 0 },
        });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: [] });

        const { text } = await run(useConsumable, { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) }, { character_name: 'Bram', item: 'potion' });
        expect(text).toMatch(/It's not Bram's turn — it's Aria's/);
        expect(db.getCharacter(bram.id)?.inventory?.items).toHaveLength(1); // not consumed
    });
});

describe('NPC brain', () => {
    async function goblinGoesFirst(brain: NpcBrain) {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls();
        return run(startCombat, { ...ctx, npcBrain: brain }, { enemy_names: ['goblin'] });
    }

    it('uses the brain decision for enemy turns', async () => {
        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => ({ action: 'dodge' as const })),
            decideAllyAction: vi.fn(async () => null),
        };
        const { result } = await goblinGoesFirst(brain);
        expect(brain.decideEnemyAction).toHaveBeenCalledOnce();
        expect(vi.mocked(brain.decideEnemyAction).mock.calls[0][0]).toMatchObject({ enemy: { name: 'Goblin' }, round: 1 });
        expect(result.content[0].text).toMatch(/Goblin takes the Dodge action/);
    });

    it('falls back to a weapon attack when the brain throws', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const brain: NpcBrain = {
            decideEnemyAction: async () => { throw new Error('model offline'); },
            decideAllyAction: async () => null,
        };
        const { result } = await goblinGoesFirst(brain);
        expect(result.details.events!.find(e => e.type === 'attack')).toMatchObject({ attacker: 'Goblin' });
    });
});

describe('damage, dying, and death', () => {
    it('drops to 0, fails death saves while dying, then dies', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        const c = new CombatEventCollector();

        expect(damagePC(aria, 12, false, state, { db }, c)).toEqual({ hp: 0, died: false });
        expect(state.dyingPCs?.[aria.id]).toEqual({ successes: 0, failures: 0, stable: false });

        damagePC(aria, 3, false, state, { db }, c);
        expect(state.dyingPCs?.[aria.id].failures).toBe(1);

        const final = damagePC(aria, 3, true, state, { db }, c); // crit = 2 failures
        expect(final.died).toBe(true);
        expect(db.getCharacter(aria.id)?.died_at).not.toBeNull();
        expect(types(c.events)).toEqual(expect.arrayContaining(['dying_start', 'death_save', 'character_died']));
    });

    it('kills instantly on massive damage', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const result = damagePC(aria, 24, false, db.loadGameState(campaignId), { db }, new CombatEventCollector());
        expect(result.died).toBe(true);
    });

    it('healing a dying character brings them back', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        const c = new CombatEventCollector();
        damagePC(aria, 12, false, state, { db }, c);
        expect(healPC(aria, 5, state, { db }, c)).toEqual({ hp: 5, hp_max: 12 });
        expect(state.dyingPCs?.[aria.id]).toBeUndefined();
        expect(c.events.at(-2)).toMatchObject({ type: 'dying_end', reason: 'healed' });
    });
});

describe('spells', () => {
    it('enemy saving throws use the SRD monster ability score', () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, WIZARD);
        const [bram] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        state.enemies = [{ id: 'g1', name: 'Goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25, srd_index: 'goblin' }];

        restore = maxRolls();
        const c = new CombatEventCollector();
        resolveCast(bram, 'burning hands', 'goblin', state, [bram], ctx, c);

        // DC 8 + INT 3 + prof 2 = 13; goblin DEX 14 → +2; d20 20 + 2 = 22 saves for half of 18
        expect(c.events.find(e => e.type === 'save')).toMatchObject({ dc: 13, modifier: 2, total: 22, saved: true });
        expect(state.enemies[0].hp).toBe(0);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(1);
    });

    it('refuses leveled spells with no slots left', () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, WIZARD);
        const [bram] = db.getCampaignCharacters(campaignId);
        db.useSpellSlot(bram.id, 1);
        db.useSpellSlot(bram.id, 1);
        const c = new CombatEventCollector();
        resolveCast(bram, 'magic missile', 'goblin', db.loadGameState(campaignId), [bram], ctx, c);
        expect(c.textLines[0]).toMatch(/no level 1 spell slots remaining/);
    });
});
