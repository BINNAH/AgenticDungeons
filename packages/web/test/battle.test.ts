import { describe, expect, it } from 'vitest';
import type { CombatEvent } from '../src/lib/types';
import type { Item } from '../src/play/transcript';
import { applyBattleEvents, battleBeats, emptyBattle, eventText, prepareBattle, selectBattle, settleBattle } from '../src/components/combat/battle';

const side = (name: string) => name.startsWith('Goblin') ? 'npc' as const : 'pc' as const;
const opening: CombatEvent[] = [
    { type: 'combat_start', round: 1 },
    { type: 'initiative', entries: [
        { name: 'Goblin 1', characterType: 'npc', roll: 18, modifier: 2, total: 20 },
        { name: 'Aria', characterType: 'pc', roll: 12, modifier: 3, total: 15 },
        { name: 'Bram', characterType: 'ally', roll: 8, modifier: 1, total: 9 },
        { name: 'Goblin 2', characterType: 'npc', roll: 5, modifier: 2, total: 7 },
    ] },
    { type: 'party_status', members: [{ name: 'Aria', hp: 12, hp_max: 12, ac: 14 }, { name: 'Bram', hp: 10, hp_max: 10, ac: 12 }] },
    { type: 'enemy_status', enemies: [{ name: 'Goblin 1', hp: 7, hp_max: 7, ac: 15 }, { name: 'Goblin 2', hp: 7, hp_max: 7, ac: 15 }] },
];
const hit: CombatEvent = { type: 'attack', attacker: 'Goblin 1', target: 'Aria', roll: 16, modifier: 4, total: 20, ac: 14, hit: true };
const damage: CombatEvent = { type: 'damage', attacker: 'Goblin 1', target: 'Aria', amount: 4, formula: '1d6+2', hp: 8, hp_max: 12 };
const heal: CombatEvent = { type: 'heal', caster: 'Bram', target: 'Aria', amount: 3, formula: '1d8+2', hp: 11, hp_max: 12 };
const tool = (key: string, events: CombatEvent[]): Item => ({ kind: 'tool', key, name: 'unit_action', args: {}, result: 'resolved', isError: false, live: true, timestamp: 0, events });

describe('battle presentation', () => {
    it('places everyone before initiative and reveals all rolls in a single beat', () => {
        const prepared = prepareBattle(emptyBattle(), [...opening, hit, damage], side);
        expect(prepared.fighters.map(f => f.name)).toEqual(['Aria', 'Bram', 'Goblin 1', 'Goblin 2']);
        expect(prepared.fighters.every(f => f.initiative === undefined)).toBe(true);
        expect(prepared.fighters.find(f => f.name === 'Aria')?.hp).toBe(12);
        expect(prepared.fighters.find(f => f.name === 'Bram')?.side).toBe('ally');
        const beats = battleBeats(opening).filter(b => b.event.type === 'initiative');
        expect(beats).toHaveLength(1);
        const rolled = applyBattleEvents(prepared, [beats[0].event]);
        expect(rolled.fighters.map(f => f.initiative)).toEqual([15, 9, 20, 7]);
        expect(rolled.fighters.map(f => f.name)).toEqual(prepared.fighters.map(f => f.name));
    });

    it('changes HP only at the damage/heal event and never mutates its replay baseline', () => {
        const initial = applyBattleEvents(prepareBattle(emptyBattle(), opening, side), opening);
        expect(applyBattleEvents(initial, [hit]).fighters[0].hp).toBe(12);
        expect(applyBattleEvents(initial, [hit, damage]).fighters[0].hp).toBe(8);
        expect(applyBattleEvents(initial, [hit, damage, heal]).fighters[0].hp).toBe(11);
        expect(initial.fighters[0].hp).toBe(12);
        expect(applyBattleEvents(initial, [hit, damage]).fighters[0].hp).toBe(8);
    });

    it('keeps slain foes in place, appends reinforcements, and preserves formation after authoritative updates', () => {
        const initial = applyBattleEvents(prepareBattle(emptyBattle(), opening, side), opening);
        const killed = applyBattleEvents(initial, [{ type: 'damage', attacker: 'Aria', target: 'Goblin 1', amount: 9, formula: '1d10', hp: 0, hp_max: 7, killed: true }]);
        expect(killed.fighters[2]).toMatchObject({ name: 'Goblin 1', hp: 0, condition: 'dead' });
        const joined = applyBattleEvents(killed, [{ type: 'enemy_status', enemies: [{ name: 'Goblin 3', hp: 7, hp_max: 7, ac: 15 }] }]);
        expect(joined.fighters.map(f => f.name)).toEqual(['Aria', 'Bram', 'Goblin 1', 'Goblin 2', 'Goblin 3']);
        const settled = settleBattle(joined, { ...joined, fighters: [...joined.fighters].reverse(), turn: 'Bram' });
        expect(settled.fighters.map(f => f.name)).toEqual(joined.fighters.map(f => f.name));
        expect(settled.turn).toBe('Bram');
    });

    it('handles down, stable, death, revival and victory without removing combatants', () => {
        const initial = prepareBattle(emptyBattle(), opening, side);
        const down = applyBattleEvents(initial, [{ type: 'dying_start', characterId: 'a', name: 'Aria' }]);
        expect(down.fighters[0].condition).toBe('down');
        const stable = applyBattleEvents(down, [{ type: 'dying_stable', characterId: 'a', name: 'Aria' }]);
        expect(stable.fighters[0].condition).toBe('stable');
        const revived = applyBattleEvents(down, [{ type: 'death_save', characterId: 'a', name: 'Aria', roll: 20, result: 'nat_20_revive' }]);
        expect(revived.fighters[0]).toMatchObject({ hp: 1, condition: undefined });
        const dead = applyBattleEvents(down, [{ type: 'character_died', characterId: 'a', name: 'Aria' }, { type: 'combat_end', reason: 'tpk' }]);
        expect(dead.fighters[0].condition).toBe('dead');
        expect(dead.outcome).toBe('tpk');
        expect(dead.turn).toBeUndefined();
        expect(dead.fighters).toHaveLength(4);
        const ally = applyBattleEvents(initial, [{ type: 'dying_start', characterId: 'b', name: 'Bram' }]);
        expect(ally.fighters[1]).toMatchObject({ side: 'ally', condition: 'down' });
    });

    it('does not leak later queued events and starts a new encounter with a clean roster', () => {
        const items = [tool('opening', opening), tool('action', [hit, damage]), tool('victory', [{ type: 'combat_end', reason: 'victory' }]), tool('next', opening)];
        const selected = selectBattle(items, 'action')!;
        expect(selected.before).toEqual(opening);
        expect(selected.item.events).toEqual([hit, damage]);
        expect(selected.hasOpening).toBe(true);
        expect(selectBattle(items, 'next')?.before).toEqual([]);
        expect(selectBattle(items, 'missing')).toBeNull();
    });

    it('retains full dice arithmetic, saves, and engine narration in the expandable log', () => {
        expect(eventText(hit)).toContain('16+4 = 20 vs AC 14');
        expect(eventText(damage)).toContain('8/12 HP');
        expect(eventText({ type: 'save', target: 'Aria', ability: 'dex', roll: 8, modifier: -1, total: 7, dc: 12, saved: false })).toContain('8-1 = 7 vs DC 12 · Failed');
        expect(eventText({ type: 'text', content: 'Aria takes the Dodge action.' })).toBe('Aria takes the Dodge action.');
    });
});
