import { describe, expect, it } from 'vitest';
import type { CombatEvent, TranscriptEntry } from '../src/lib/types';
import { groupEncounters } from '../src/play/encounters';
import { fromTranscript, holdIndex, type Item } from '../src/play/transcript';

const tool = (key: string, events: CombatEvent[] = []): Item => ({
    kind: 'tool', key, name: 'unit_action', args: {}, result: 'Resolved', isError: false, live: true, timestamp: 0, events,
});
const dm = (key: string): Item => ({ kind: 'dm', key, text: key, thinking: '', streaming: false, timestamp: 0 });
const player = (key: string): Item => ({ kind: 'player', key, speaker: 'Aria', text: key, portraitUrl: null, playerId: 'a', timestamp: 0 });
const opening = tool('opening', [{ type: 'combat_start', round: 1 }]);
const hit = tool('attack', [{ type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 18, modifier: 2, total: 20, ac: 12, hit: true }]);
const victory = tool('victory', [{ type: 'combat_end', reason: 'victory', xp_total: 50 }]);

describe('completed encounters in chat', () => {
    it('keeps setup and the next conversation outside, with every combat message and event inside one card', () => {
        const setup = [player('explore'), dm('The goblins draw their swords.')];
        const combat = [opening, dm('Roll initiative!'), player('I attack.'), hit, tool('check'), dm('A solid hit.'), victory, dm('The goblin falls.')];
        const after = [player('I search the room.'), tool('search'), dm('You find a key.')];
        const items = [...setup, ...combat, ...after];
        const grouped = groupEncounters(items);
        expect(grouped.map(i => i.key)).toEqual([...setup.map(i => i.key), 'encounter-opening', ...after.map(i => i.key)]);
        expect(grouped[2]).toMatchObject({
            kind: 'encounter', items: combat, events: combat.flatMap(i => i.kind === 'tool' ? i.events : []),
            outcome: { type: 'combat_end', reason: 'victory', xp_total: 50 },
        });
        expect(items).toHaveLength(setup.length + combat.length + after.length);
        expect(grouped.flatMap(i => i.kind === 'encounter' ? i.items : [i])).toEqual(items);
    });

    it('waits for all live rolls and never exposes a queued ending', () => {
        const items = [opening, hit, victory, dm('Spoiler')];
        const queue = ['attack', 'victory'];
        const visible = items.slice(0, holdIndex(items, queue) + 1);
        expect(groupEncounters(visible, queue)).toEqual([opening, hit]);
        expect(groupEncounters(items, ['victory'])).toEqual(items);
        expect(groupEncounters(items)[0]).toMatchObject({ kind: 'encounter', key: 'encounter-opening' });
    });

    it('keeps an unfinished fight and noncombat healing as ordinary live entries', () => {
        const heal = tool('heal', [{ type: 'heal', caster: 'Aria', target: 'Aria', amount: 5, formula: '1d8', hp: 10, hp_max: 12 }]);
        const items = [heal, dm('Rested'), opening, player('Attack'), hit];
        expect(groupEncounters(items)).toEqual(items);
    });

    it('separates encounters and leaves postcombat tools and their narration in chat', () => {
        const defeat = tool('defeat', [{ type: 'combat_start', round: 1 }, { type: 'combat_end', reason: 'tpk' }]);
        const items = [opening, victory, dm('Victory!'), tool('move'), dm('A new room'), defeat];
        expect(groupEncounters(items).map(i => i.key)).toEqual(['encounter-opening', 'move', 'A new room', 'encounter-defeat']);
        expect(groupEncounters(items).at(-1)).toMatchObject({ outcome: { reason: 'tpk' } });
    });

    it('reconstructs the same replay from saved history, including sessions opened mid-fight', () => {
        const live = [hit, player('Finish it'), victory, dm('Done')];
        const saved: TranscriptEntry[] = live.map(i => i.kind === 'tool'
            ? { kind: 'tool', toolCallId: i.key, name: i.name, args: i.args, result: i.result!, isError: i.isError, details: { events: i.events }, timestamp: i.timestamp }
            : i as Extract<TranscriptEntry, { kind: 'dm' | 'player' }>);
        const card = groupEncounters(fromTranscript(saved))[0];
        expect(card).toMatchObject({ kind: 'encounter', key: 'encounter-attack' });
        if (card.kind !== 'encounter') throw new Error('Missing saved encounter');
        expect(card.events).toEqual(groupEncounters(live).flatMap(i => i.kind === 'encounter' ? i.events : []));
        expect(card.items).toHaveLength(4);
    });

    it('does not fold an older incomplete encounter into a later completed one', () => {
        const next = tool('new-fight', [{ type: 'combat_start', round: 1 }]);
        const grouped = groupEncounters([opening, hit, dm('Unfinished'), next, victory]);
        expect(grouped.map(i => i.key)).toEqual(['opening', 'attack', 'Unfinished', 'encounter-new-fight']);
    });

    it('keeps a stable card key as the closing narration streams in', () => {
        const before = groupEncounters([opening, victory])[0];
        const after = groupEncounters([opening, victory, { ...dm('ending'), streaming: true } as Item])[0];
        expect(after.key).toBe(before.key);
        expect(after).toMatchObject({ kind: 'encounter', items: [opening, victory, { kind: 'dm', streaming: true }] });
    });
});
