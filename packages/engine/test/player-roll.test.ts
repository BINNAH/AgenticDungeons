import { afterEach, expect, it, vi } from 'vitest';
import {
    CombatEventCollector, resolveAttack, resolveCast, rest, setRandomSource, skillCheck, stabilize,
    unitAction, useConsumable, useFeature, type PlayerRollRequest,
} from '../src';
import { addCharacter, FIGHTER, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); vi.restoreAllMocks(); });

function pendingRoll() {
    const requests: PlayerRollRequest[] = [];
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const onPlayerRoll = vi.fn(async (request: PlayerRollRequest) => { requests.push(request); await ready; });
    const random = vi.fn(() => .999999);
    restore = setRandomSource(random);
    return { requests, release, onPlayerRoll, random };
}

it('waits before drawing perception dice and still applies proficiency', async () => {
    const { db, ctx, campaignId } = setup();
    const char = addCharacter(db, campaignId, FIGHTER);
    const gate = pendingRoll();
    const check = run(skillCheck, { ...ctx, onPlayerRoll: gate.onPlayerRoll }, {
        character_name: char.name, skill: 'perception', dc: 15, reason: '  Look for tracks\n near the well.  ',
    });
    expect(gate.requests[0]).toMatchObject({ characterId: char.id, dice: '1d20 +2', check: { dc: 15, modifier: 2 }, reason: 'Look for tracks near the well.' });
    expect(gate.random).not.toHaveBeenCalled();
    gate.release();
    const result = await check;
    expect(result.text).toContain('d20: 20 +2 = **22**');
    expect(result.text).toContain('Attempt: Look for tracks near the well.');
    expect(gate.random).toHaveBeenCalledOnce();
    db.close();
});

it('rolls both rage advantage dice only after the player clicks', async () => {
    const { db, ctx, campaignId } = setup();
    const char = addCharacter(db, campaignId, { ...FIGHTER, class: 'barbarian' });
    db.saveGameState(campaignId, { combat: null, enemies: [], raging: [char.id] });
    const gate = pendingRoll();
    const check = run(skillCheck, { ...ctx, onPlayerRoll: gate.onPlayerRoll }, { character_name: char.name, skill: 'athletics', dc: 15 });
    expect(gate.requests[0].dice).toContain('advantage');
    expect(gate.random).not.toHaveBeenCalled();
    gate.release(); await check;
    expect(gate.random).toHaveBeenCalledTimes(2);
    db.close();
});

it('waits before attack and damage dice, then resolves both from the same click', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, FIGHTER);
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    state.enemies = [{ id: 'g', name: 'Goblin', hp: 50, hp_max: 50, ac: 10, attack_bonus: 2, damage: '1d4', cr: .25 }];
    const gate = pendingRoll();
    const collector = new CombatEventCollector();
    const attack = resolveAttack(char, 'Goblin', state, [char], { ...ctx, onPlayerRoll: gate.onPlayerRoll }, collector);
    expect(gate.requests[0].label).toBe('Attack Goblin');
    expect(gate.random).not.toHaveBeenCalled();
    expect(state.enemies[0].hp).toBe(50);
    gate.release(); await attack;
    expect(state.enemies[0].hp).toBeLessThan(50);
    expect(gate.onPlayerRoll).toHaveBeenCalledOnce();
    expect(collector.events.find(e => e.type === 'damage')).toMatchObject({
        amount: 21, subRolls: [{ natural: 8, modifier: 0, total: 8, formula: '1d8' }],
    });
    // The animation receives the original die, without drawing an extra result or hiding it on a crit.
    expect(gate.random).toHaveBeenCalledTimes(2);
    db.close();
});

it('requests a spell and its target save before spending a slot; canceling costs nothing', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, WIZARD); addCharacter(db, campaignId, FIGHTER);
    const [caster, target] = db.getCampaignCharacters(campaignId);
    const gate = pendingRoll();
    const onPlayerRoll = vi.fn(async (request: PlayerRollRequest) => {
        expect(gate.random).not.toHaveBeenCalled();
        expect(db.getSpellState(caster.id)?.slots[1].used).toBe(0);
        if (request.characterId === target.id) throw new Error('Canceled');
    });
    await expect(resolveCast(caster, 'burning hands', target.name, db.loadGameState(campaignId), [caster, target],
        { ...ctx, onPlayerRoll }, new CombatEventCollector())).rejects.toThrow('Canceled');
    expect(onPlayerRoll.mock.calls.map(([r]) => r.characterId)).toEqual([caster.id, target.id]);
    expect(db.getSpellState(caster.id)?.slots[1].used).toBe(0);
    expect(db.getCharacter(target.id)?.hp_current).toBe(target.hp_current);
    db.close();
});

it.each(['short rest', 'potion', 'second wind', 'medicine'] as const)('lets the player roll %s before healing or using resources', async kind => {
    const { db, ctx, campaignId } = setup();
    const char = addCharacter(db, campaignId, FIGHTER);
    const ally = addCharacter(db, campaignId, { ...WIZARD, name: 'Bram' });
    db.updateCharacter(char.id, { hp_current: 1, inventory: { equipped: {}, gold: 0, items: [{ index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' }] } });
    db.updateCharacter(ally.id, { hp_current: 0 });
    db.saveGameState(campaignId, { combat: null, enemies: [], dyingPCs: { [ally.id]: { successes: 0, failures: 0, stable: false } } });
    const gate = pendingRoll();
    const context = { ...ctx, onPlayerRoll: gate.onPlayerRoll };
    const action = kind === 'short rest' ? run(rest, context, { rest_type: 'short', character_name: char.name })
        : kind === 'potion' ? run(useConsumable, context, { character_name: char.name, item: 'Potion of Healing' })
            : kind === 'second wind' ? run(useFeature, context, { character_name: char.name, feature: 'second_wind' })
                : run(stabilize, context, { healer: char.name, target: ally.name });
    expect(gate.requests[0]?.characterId).toBe(char.id);
    if (kind === 'medicine') expect(gate.requests[0].check).toEqual({ dc: 10, modifier: 0 });
    else expect(gate.requests[0].check).toBeUndefined();
    expect(gate.random).not.toHaveBeenCalled();
    expect(db.getCharacter(char.id)?.hp_current).toBe(1);
    gate.release(); await action;
    expect(gate.random).toHaveBeenCalled();
    if (kind === 'medicine') expect(db.loadGameState(campaignId).dyingPCs?.[ally.id].stable).toBe(true);
    else expect(db.getCharacter(char.id)!.hp_current).toBeGreaterThan(1);
    db.close();
});

it('resumes a canceled death save without replaying the preceding attack', async () => {
    const { db, ctx, campaignId } = setup();
    const aria = addCharacter(db, campaignId, FIGHTER);
    const bram = addCharacter(db, campaignId, WIZARD);
    db.updateCharacter(bram.id, { hp_current: 0 });
    const enemy = { id: 'g', name: 'Goblin', hp: 100, hp_max: 100, ac: 10, attack_bonus: 0, damage: '1d4', cr: .25 };
    db.saveGameState(campaignId, { enemies: [enemy], dyingPCs: { [bram.id]: { successes: 0, failures: 0, stable: false } }, combat: {
        active: true, round: 1, currentTurn: 0, enemies: [enemy], log: [], initiative: [
            { id: aria.id, name: aria.name, type: 'pc', initiative: 20 },
            { id: bram.id, name: bram.name, type: 'pc', initiative: 10 },
            { id: 'g', name: 'Goblin', type: 'npc', initiative: 1 },
        ],
    } });
    const gate = pendingRoll();
    const onPlayerRoll = vi.fn(async (request: PlayerRollRequest) => { if (request.characterId === bram.id) throw new Error('Canceled'); });
    await expect(run(unitAction, { ...ctx, onPlayerRoll }, { character_name: aria.name, action_type: 'attack', target: 'Goblin' })).rejects.toThrow('Death save canceled');
    const saved = db.loadGameState(campaignId);
    expect(saved.combat?.currentTurn).toBe(1);
    expect(saved.combat!.enemies[0].hp).toBeLessThan(100);
    const draws = gate.random.mock.calls.length;
    const resumed = run(unitAction, { ...ctx, onPlayerRoll: gate.onPlayerRoll }, { character_name: bram.name, action_type: 'death_save' });
    expect(gate.requests[0]).toMatchObject({ characterId: bram.id, label: 'Death saving throw' });
    expect(gate.random).toHaveBeenCalledTimes(draws);
    gate.release(); await resumed;
    expect(gate.random).toHaveBeenCalledTimes(draws + 1);
    expect(db.getCharacter(bram.id)?.hp_current).toBe(1);
    expect(db.loadGameState(campaignId).combat!.enemies[0].hp).toBe(saved.combat!.enemies[0].hp);
    db.close();
});
