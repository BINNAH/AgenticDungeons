import { describe, expect, it } from 'vitest';
import type { CombatEvent, TranscriptEntry } from '../src/lib/types';
import { activeCombatToolKey, completedEncounters } from '../src/play/encounters';
import { fromTranscript, holdIndex, type Item } from '../src/play/transcript';

const tool = (key: string, events: CombatEvent[] = []): Extract<Item, { kind: 'tool' }> => ({
    kind: 'tool', key, name: 'unit_action', args: {}, result: 'Resolved', isError: false, live: true, timestamp: 0, events,
});
const dm = (key: string): Item => ({ kind: 'dm', key, text: key, thinking: '', streaming: false, timestamp: 0 });
const player = (key: string): Item => ({ kind: 'player', key, speaker: 'Aria', text: key, portraitUrl: null, playerId: 'a', timestamp: 0 });
const opening = tool('opening', [{ type: 'combat_start', round: 1 }]);
const hit = tool('attack', [{ type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 18, modifier: 2, total: 20, ac: 12, hit: true }]);
const victory = tool('victory', [{ type: 'combat_end', reason: 'victory', xp_total: 50 }]);

describe('completed encounters in chat', () => {
    it('attaches completed encounters to their closing combat tool without duplicating story items', () => {
        const setup = [player('explore'), dm('The goblins draw their swords.')];
        const artwork: Item = { ...tool('picture'), name: 'generate_image' };
        const combat = [opening, dm('Roll initiative!'), player('I attack.'), hit, artwork, tool('check'), dm('A solid hit.'), victory, dm('The goblin falls.')];
        const after = [player('I search the room.'), tool('search'), dm('You find a key.')];
        const items = [...setup, ...combat, ...after];
        const encounters = completedEncounters(items);
        expect(encounters).toHaveLength(1);
        expect(encounters[0]).toMatchObject({
            kind: 'encounter',
            key: 'encounter-opening',
            endToolKey: 'victory',
            items: combat,
            events: combat.flatMap(i => i.kind === 'tool' ? i.events : []),
            outcome: { type: 'combat_end', reason: 'victory', xp_total: 50 },
        });
    });

    it('waits for all live rolls and never exposes a queued ending', () => {
        const items = [opening, hit, victory, dm('Spoiler')];
        const queue = ['attack', 'victory'];
        const visible = items.slice(0, holdIndex(items, queue) + 1);
        expect(completedEncounters(visible, queue)).toEqual([]);
        expect(completedEncounters(items, ['victory'])).toEqual([]);
        expect(completedEncounters(items)).toEqual([expect.objectContaining({ kind: 'encounter', key: 'encounter-opening', endToolKey: 'victory' })]);
    });

    it('keeps an unfinished fight and noncombat healing out of completed replays', () => {
        const heal = tool('heal', [{ type: 'heal', caster: 'Aria', target: 'Aria', amount: 5, formula: '1d8', hp: 10, hp_max: 12 }]);
        const items = [heal, dm('Rested'), opening, player('Attack'), hit];
        expect(completedEncounters(items)).toEqual([]);
    });

    it('separates multiple encounters and keys each replay to its closing tool', () => {
        const defeat = tool('defeat', [{ type: 'combat_start', round: 1 }, { type: 'combat_end', reason: 'tpk' }]);
        const items = [opening, victory, dm('Victory!'), tool('move'), dm('A new room'), defeat];
        const encounters = completedEncounters(items);
        expect(encounters.map(e => ({ key: e.key, endToolKey: e.endToolKey, reason: e.outcome.reason }))).toEqual([
            { key: 'encounter-opening', endToolKey: 'victory', reason: 'victory' },
            { key: 'encounter-defeat', endToolKey: 'defeat', reason: 'tpk' },
        ]);
    });

    it('reconstructs the same replay from saved history, including sessions opened mid-fight', () => {
        const live = [hit, player('Finish it'), victory, dm('Done')];
        const saved: TranscriptEntry[] = live.map(i => i.kind === 'tool'
            ? { kind: 'tool', toolCallId: i.key, name: i.name, args: i.args, result: i.result!, isError: i.isError, details: { events: i.events }, timestamp: i.timestamp }
            : i as Extract<TranscriptEntry, { kind: 'dm' | 'player' }>);
        const restored = fromTranscript(saved);
        const card = completedEncounters(restored).at(-1)!;
        expect(card).toMatchObject({ kind: 'encounter', key: 'encounter-attack', endToolKey: 'victory' });
        expect(card.events).toEqual(completedEncounters(live).flatMap(e => e.events));
        expect(card.items).toHaveLength(4);
    });

    it('does not include an older incomplete encounter in a later replay', () => {
        const next = tool('new-fight', [{ type: 'combat_start', round: 1 }]);
        const encounters = completedEncounters([opening, hit, dm('Unfinished'), next, victory]);
        expect(encounters).toHaveLength(1);
        expect(encounters[0]).toMatchObject({ key: 'encounter-new-fight', endToolKey: 'victory', items: [next, victory] });
    });

    it('keeps a stable replay key as the closing narration streams in', () => {
        const before = completedEncounters([opening, victory]).at(-1)!;
        const after = completedEncounters([opening, victory, { ...dm('ending'), streaming: true } as Item]).at(-1)!;
        expect(after.key).toBe(before.key);
        expect(after).toMatchObject({ kind: 'encounter', endToolKey: 'victory', items: [opening, victory, { kind: 'dm', streaming: true }] });
    });

    it('tracks the latest live combat tool until its ending finishes animating', () => {
        expect(activeCombatToolKey([player('Explore')])).toBeNull();
        expect(activeCombatToolKey([opening])).toBe('opening');
        expect(activeCombatToolKey([opening, hit])).toBe('attack');
        expect(activeCombatToolKey([opening, hit, victory], ['victory'])).toBe('victory');
        expect(activeCombatToolKey([opening, hit, victory])).toBeNull();
    });
});
