import { afterEach, expect, it, vi } from 'vitest';
import { CombatEventCollector, createPlayerTurn, resolveAttack, spawnEnemies, startCombat, unitAction } from '../src';
import { addCharacter, FIGHTER, minRolls, run, setup } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; });

for (const inCombat of [false, true]) {
    for (const count of [1, 2]) {
        it.each([undefined, '', ' \t '])(`rejects target %j without choosing among ${count} enemies or spending anything (combat: ${inCombat})`, async target => {
            const { db, campaignId, ctx } = setup();
            const aria = addCharacter(db, campaignId, FIGHTER);
            await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin', count }] });
            restore = minRolls();
            if (inCombat) await run(startCombat, ctx, { enemy_names: [] });
            const before = db.loadGameState(campaignId);
            const characters = db.getCampaignCharacters(campaignId);
            const message = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]), onPlayerRoll: vi.fn(), onInitiative: vi.fn() };

            const refused = await run(unitAction, message, {
                character_name: 'Aria', action_type: 'attack', target, detail: 'Longsword (coated)', spell_level: 1,
            });
            expect(refused.text).toContain('Missing target');
            expect(refused.text).toContain('Retry unit_action now with target');
            expect(refused.text).toContain('If their choice is ambiguous, ask which target and stop.');
            expect(refused.text).toContain(`Enemies still standing: ${count === 1 ? 'Goblin' : 'Goblin 1, Goblin 2'}.`);
            expect(refused.result.details.events).toBeUndefined();
            expect(message.onPlayerRoll).not.toHaveBeenCalled();
            expect(message.onInitiative).not.toHaveBeenCalled();
            expect(message.turn.actionUsed).toBe(false);
            expect(db.loadGameState(campaignId)).toEqual(before);
            expect(db.getCampaignCharacters(campaignId)).toEqual(characters);

            const chosen = count === 1 ? 'Goblin' : 'Goblin 2';
            const fixed = await run(unitAction, message, { character_name: 'Aria', action_type: 'attack', target: chosen });
            expect(fixed.result.details.events).toContainEqual(expect.objectContaining({ type: 'attack', attacker: 'Aria', target: chosen }));
            expect(message.turn.actionUsed).toBe(true);
        });
    }
}

it('rejects a blank target in the attack resolver even when called without the action wrapper', async () => {
    const { db, campaignId, ctx } = setup();
    addCharacter(db, campaignId, FIGHTER);
    await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
    const state = db.loadGameState(campaignId);
    const before = structuredClone(state);
    const party = db.getCampaignCharacters(campaignId);
    const collector = new CombatEventCollector();
    const onPlayerRoll = vi.fn();
    expect(await resolveAttack(party[0], ' \t ', state, party, { ...ctx, onPlayerRoll }, collector)).toBe(false);
    expect(collector.encode()).toContain('No attack was made and no action was spent.');
    expect(onPlayerRoll).not.toHaveBeenCalled();
    expect(state).toEqual(before);
});
