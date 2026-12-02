import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CombatEvent, InitiativePrompt } from '../src/lib/types';
import type { Item } from '../src/play/transcript';
import { afterInitiative, applyBattleEvents, battleBeats, battleTiming, emptyBattle, eventText, initiativeBattle, prepareBattle, revealedBattleEvents, selectBattle, settleBattle } from '../src/components/combat/battle';
import { CombatEvents } from '../src/components/combat/CombatEvents';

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
    it('shows only clicked initiative results and hands off without replaying the ready-up roll', () => {
        const prompt: InitiativePrompt = { id: 'ready', toolCallId: 'start', opening: opening.filter(e => e.type !== 'initiative'), entries: [
            { characterId: 'a', name: 'Aria', characterType: 'pc', playerId: 'alice' },
            { characterId: 'b', name: 'Bram', characterType: 'ally', playerId: null, result: { name: 'Bram', characterType: 'ally', roll: 8, modifier: 1, total: 9 } },
        ] };
        const state = initiativeBattle(prompt);
        expect(state.fighters.find(f => f.name === 'Aria')?.initiative).toBeUndefined();
        expect(state.fighters.find(f => f.name === 'Bram')).toMatchObject({ side: 'ally', initiative: 9 });
        expect(state.turn).toBeUndefined();
        const events = [...opening, hit, damage];
        const beats = battleBeats(events);
        const cursor = afterInitiative(beats);
        expect(beats[cursor].event.type).toBe('party_status');
        expect(revealedBattleEvents(events, beats[cursor], 'windup', true)).toEqual(opening.slice(0, 2));
        expect(afterInitiative(battleBeats([hit, damage]))).toBe(0);
    });
    it('lands a melee roll, damage, and unconsciousness together, without revealing later actions', () => {
        const events: CombatEvent[] = [hit, damage, { type: 'dying_start', characterId: 'a', name: 'Aria' }, heal];
        const [beat, next] = battleBeats(events);
        expect(beat.motion).toEqual({ source: 'Goblin 1', target: 'Aria', kind: 'melee', hit: true });
        expect(beat.events).toEqual(events.slice(0, 3));
        expect(next.events).toEqual([heal]);
        expect(revealedBattleEvents(events, beat, 'windup', true)).toEqual([]);
        expect(revealedBattleEvents(events, beat, 'travel', true)).toEqual([]);
        expect(revealedBattleEvents(events, beat, 'impact', true)).toEqual(events.slice(0, 3));
        expect(revealedBattleEvents(events, beat, 'travel', false)).toEqual(events);
        expect(battleTiming(beat, false)).toEqual({ windup: 1200, travel: 800, recovery: 2400 });
        expect(battleTiming(beat, true)).toEqual({ windup: 360, travel: 400, recovery: 1200 });
    });

    it('distinguishes spells, ranged weapons, healing, and misses using structured results', () => {
        expect(battleBeats([{ ...hit, ranged: true }, damage])[0].motion?.kind).toBe('projectile');
        expect(battleBeats([{ ...damage, spell: 'Magic Missile' }])[0].motion?.kind).toBe('spell');
        expect(battleBeats([heal])[0].motion).toMatchObject({ source: 'Bram', target: 'Aria', kind: 'heal' });
        const miss: CombatEvent = { ...hit, hit: false };
        const beats = battleBeats([miss, { type: 'miss', attacker: miss.attacker, target: miss.target }, hit, damage]);
        expect(beats).toHaveLength(2);
        expect(beats[0].motion?.hit).toBe(false);
        expect(beats[0].events).toHaveLength(2);
    });

    it('plays each saving-throw target separately and hides spell preambles until impact', () => {
        const save: CombatEvent = { type: 'save', target: 'Aria', ability: 'dex', dc: 12, roll: 8, modifier: 2, total: 10, saved: false };
        const events: CombatEvent[] = [
            { type: 'text', content: 'Goblin 1 casts Burning Hands! DC 12 DEX save. Damage: 4 fire.' },
            save, { ...damage, spell: 'Burning Hands' },
            { ...save, target: 'Bram' }, { ...damage, target: 'Bram', spell: 'Burning Hands' },
        ];
        const beats = battleBeats(events);
        expect(beats).toHaveLength(2);
        expect(beats[0].roll).toEqual(save);
        expect(beats[0].motion).toMatchObject({ source: 'Goblin 1', target: 'Aria', kind: 'spell' });
        expect(revealedBattleEvents(events, beats[0], 'windup', true)).toEqual([]);
        expect(revealedBattleEvents(events, beats[0], 'impact', true)).toEqual(events.slice(0, 3));
        expect(beats[1].motion?.target).toBe('Bram');
    });

    it('delays recovery until the healing impact and keeps turn boundaries intact', () => {
        const recovered: CombatEvent = { type: 'dying_end', characterId: 'a', name: 'Aria', reason: 'healed' };
        const [beat] = battleBeats([recovered, { type: 'text', content: 'Aria regains consciousness.' }, heal]);
        expect(beat.event).toEqual(heal);
        expect(beat.events).toHaveLength(3);
        const turn: CombatEvent = { type: 'turn_prompt', name: 'Bram', characterType: 'ally' };
        expect(battleBeats([hit, turn, damage])).toHaveLength(3);
    });

    it('does not seed post-impact roster HP into a previously unseen fighter', () => {
        const events: CombatEvent[] = [hit, damage, { type: 'party_status', members: [{ name: 'Aria', hp: 8, hp_max: 12, ac: 14 }] }];
        const prepared = prepareBattle(emptyBattle(), events, side);
        expect(prepared.fighters.find(f => f.name === 'Aria')?.hp).toBe(12);
        expect(applyBattleEvents(prepared, events).fighters.find(f => f.name === 'Aria')?.hp).toBe(8);
    });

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
        expect(selected.openingKey).toBe('opening');
        expect(selectBattle(items, 'victory')?.openingKey).toBe('opening');
        expect(selectBattle(items, 'next')?.openingKey).toBe('next');
        expect(selectBattle(items, 'next')?.before).toEqual([]);
        expect(selectBattle(items, 'missing')).toBeNull();
    });

    it('retains full dice arithmetic, saves, and engine narration in the expandable log', () => {
        expect(eventText(hit)).toContain('16+4 = 20 vs AC 14');
        expect(eventText(damage)).toContain('8/12 HP');
        expect(eventText({ type: 'save', target: 'Aria', ability: 'dex', roll: 8, modifier: -1, total: 7, dc: 12, saved: false })).toContain('8-1 = 7 vs DC 12 · Failed');
        expect(eventText({ type: 'text', content: 'Aria takes the Dodge action.' })).toBe('Aria takes the Dodge action.');
    });

    it('renders floating icon-only back, replay, and combat log HUD buttons with tooltips', () => {
        const cast = { portrait: () => null, side, isMine: (name: string) => name === 'Aria' };
        const html = renderToStaticMarkup(createElement(CombatEvents, {
            events: [hit, damage],
            cast,
            animate: false,
            logOpen: false,
            onLogOpenChange: vi.fn(),
            onBack: vi.fn(),
            backControlsId: 'story-panel',
        }));
        expect(html).toContain('aria-label="Back to story"');
        expect(html).toContain('data-tooltip="Back to story"');
        expect(html).toContain('aria-controls="story-panel"');
        expect(html).toContain('aria-label="Replay"');
        expect(html).toContain('data-tooltip="Replay"');
        expect(html).toContain('aria-label="Combat log"');
        expect(html).toContain('data-tooltip="Combat log"');
        expect(html).not.toMatch(/<\/svg>\s*(Replay|Combat log|Back to story)/);

        const logHtml = renderToStaticMarkup(createElement(CombatEvents, {
            events: [hit, damage],
            cast,
            animate: false,
            logOpen: true,
            onLogOpenChange: vi.fn(),
            onBack: vi.fn(),
        }));
        expect(logHtml).toContain('aria-label="Back to story"');
        expect(logHtml).toContain('aria-label="Battle animation"');
        expect(logHtml).toContain('data-tooltip="Battle animation"');
        expect(logHtml).not.toMatch(/<\/svg>\s*Battle animation/);
    });
});
