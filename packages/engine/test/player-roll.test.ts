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

it.each([0.7, 0.999999])('waits for separate attack and damage clicks and publishes each result (random %s)', async randomValue => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, FIGHTER);
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    state.enemies = [{ id: 'g', name: 'Goblin', hp: 50, hp_max: 50, ac: 10, attack_bonus: 2, damage: '1d4', cr: .25 }];
    const gate = pendingRoll();
    gate.random.mockReturnValue(randomValue);
    let releaseDamage!: () => void;
    const damageReady = new Promise<void>(resolve => { releaseDamage = resolve; });
    const onPlayerRoll = vi.fn(async (request: PlayerRollRequest) => {
        if (request.label.startsWith('Damage')) await damageReady;
        else await gate.onPlayerRoll(request);
    });
    const onPlayerRollResult = vi.fn();
    const collector = new CombatEventCollector();
    const attack = resolveAttack(char, 'Goblin', state, [char], { ...ctx, onPlayerRoll, onPlayerRollResult }, collector);
    expect(gate.requests[0].label).toBe('Attack Goblin');
    expect(gate.requests[0].dice).toBe('1d20 +5');
    expect(gate.random).not.toHaveBeenCalled();
    expect(state.enemies[0].hp).toBe(50);
    gate.release();
    await vi.waitFor(() => expect(onPlayerRoll).toHaveBeenCalledTimes(2));
    expect(gate.random).toHaveBeenCalledOnce();
    expect(state.enemies[0].hp).toBe(50);
    expect(onPlayerRollResult).toHaveBeenCalledExactlyOnceWith(char.id, expect.objectContaining({ type: 'attack', hit: true }));
    expect(onPlayerRoll.mock.calls[1][0]).toMatchObject({ label: 'Damage against Goblin', reason: expect.stringContaining('Roll damage.') });
    expect(onPlayerRoll.mock.calls[1][0].dice).not.toContain('d20');
    releaseDamage(); await attack;
    expect(state.enemies[0].hp).toBeLessThan(50);
    expect(onPlayerRollResult).toHaveBeenCalledTimes(2);
    expect(collector.events.find(e => e.type === 'damage')).toMatchObject({
        amount: randomValue > 0.9 ? 21 : 11,
        subRolls: [{ natural: randomValue > 0.9 ? 8 : 6, modifier: 0, total: randomValue > 0.9 ? 8 : 6, formula: '1d8' }],
    });
    // The animation receives the original die, without drawing an extra result or hiding it on a crit.
    expect(gate.random).toHaveBeenCalledTimes(2);
    db.close();
});

it('never requests or rolls damage on a miss', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, FIGHTER);
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    state.enemies = [{ id: 'g', name: 'Goblin', hp: 50, hp_max: 50, ac: 10, attack_bonus: 2, damage: '1d4', cr: .25 }];
    const gate = pendingRoll();
    gate.random.mockReturnValue(0);
    const collector = new CombatEventCollector();
    const onPlayerRollResult = vi.fn();
    const attack = resolveAttack(char, 'Goblin', state, [char], { ...ctx, onPlayerRoll: gate.onPlayerRoll, onPlayerRollResult }, collector);
    gate.release(); await attack;
    expect(gate.onPlayerRoll).toHaveBeenCalledOnce();
    expect(gate.random).toHaveBeenCalledOnce();
    expect(state.enemies[0].hp).toBe(50);
    expect(onPlayerRollResult).toHaveBeenCalledExactlyOnceWith(char.id, expect.objectContaining({ type: 'attack', hit: false }));
    expect(collector.events.some(e => e.type === 'damage')).toBe(false);
    db.close();
});

it('requests each Extra Attack separately and retargets after a kill', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, { ...FIGHTER, level: 5 });
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    state.enemies = ['Goblin', 'Orc'].map((name, i) => ({ id: String(i), name, hp: 1, hp_max: 1, ac: 10, attack_bonus: 2, damage: '1d4', cr: .25 }));
    const gate = pendingRoll();
    gate.release();
    await resolveAttack(char, 'Goblin', state, [char], { ...ctx, onPlayerRoll: gate.onPlayerRoll }, new CombatEventCollector());
    expect(gate.requests.map(r => r.label)).toEqual([
        'Attack Goblin [Attack 1/2]', 'Damage against Goblin [Attack 1/2]',
        'Attack Orc [Attack 2/2]', 'Damage against Orc [Attack 2/2]',
    ]);
    expect(gate.random).toHaveBeenCalledTimes(4);
    db.close();
});

it('canceling damage does not roll damage or change target HP', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, FIGHTER);
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    state.enemies = [{ id: 'g', name: 'Goblin', hp: 50, hp_max: 50, ac: 10, attack_bonus: 2, damage: '1d4', cr: .25 }];
    const gate = pendingRoll();
    await expect(resolveAttack(char, 'Goblin', state, [char], { ...ctx, onPlayerRoll: async request => {
        if (request.label.startsWith('Damage')) throw new Error('Canceled');
    } }, new CombatEventCollector())).rejects.toThrow('Canceled');
    expect(gate.random).toHaveBeenCalledOnce();
    expect(state.enemies[0].hp).toBe(50);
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
