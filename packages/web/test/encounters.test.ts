import { describe, expect, it } from 'vitest';
import type { CombatEvent, TranscriptEntry } from '../src/lib/types';
import { withEncounterLinks } from '../src/play/encounters';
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
    it('keeps every combat message and image tool in the story, adding only a replay link after the closing narration', () => {
        const setup = [player('explore'), dm('The goblins draw their swords.')];
        const artwork: Item = { ...tool('picture'), name: 'generate_image' };
        const combat = [opening, dm('Roll initiative!'), player('I attack.'), hit, artwork, tool('check'), dm('A solid hit.'), victory, dm('The goblin falls.')];
        const after = [player('I search the room.'), tool('search'), dm('You find a key.')];
        const items = [...setup, ...combat, ...after];
        const story = withEncounterLinks(items);
        expect(story.map(i => i.key)).toEqual([...setup.map(i => i.key), ...combat.map(i => i.key), 'encounter-opening', ...after.map(i => i.key)]);
        expect(story[setup.length + combat.length]).toMatchObject({
            kind: 'encounter', items: combat, events: combat.flatMap(i => i.kind === 'tool' ? i.events : []),
            outcome: { type: 'combat_end', reason: 'victory', xp_total: 50 },
        });
        expect(items).toHaveLength(setup.length + combat.length + after.length);
        expect(story.filter(i => i.kind !== 'encounter')).toEqual(items);
    });

    it('waits for all live rolls and never exposes a queued ending', () => {
        const items = [opening, hit, victory, dm('Spoiler')];
        const queue = ['attack', 'victory'];
        const visible = items.slice(0, holdIndex(items, queue) + 1);
        expect(withEncounterLinks(visible, queue)).toEqual([opening, hit]);
        expect(withEncounterLinks(items, ['victory'])).toEqual(items);
        expect(withEncounterLinks(items).at(-1)).toMatchObject({ kind: 'encounter', key: 'encounter-opening' });
    });

    it('keeps an unfinished fight and noncombat healing as ordinary live entries', () => {
        const heal = tool('heal', [{ type: 'heal', caster: 'Aria', target: 'Aria', amount: 5, formula: '1d8', hp: 10, hp_max: 12 }]);
        const items = [heal, dm('Rested'), opening, player('Attack'), hit];
        expect(withEncounterLinks(items)).toEqual(items);
    });

    it('separates encounters and leaves postcombat tools and their narration in chat', () => {
        const defeat = tool('defeat', [{ type: 'combat_start', round: 1 }, { type: 'combat_end', reason: 'tpk' }]);
        const items = [opening, victory, dm('Victory!'), tool('move'), dm('A new room'), defeat];
        expect(withEncounterLinks(items).map(i => i.key)).toEqual(['opening', 'victory', 'Victory!', 'encounter-opening', 'move', 'A new room', 'defeat', 'encounter-defeat']);
        expect(withEncounterLinks(items).at(-1)).toMatchObject({ outcome: { reason: 'tpk' } });
    });

    it('reconstructs the same replay from saved history, including sessions opened mid-fight', () => {
        const live = [hit, player('Finish it'), victory, dm('Done')];
        const saved: TranscriptEntry[] = live.map(i => i.kind === 'tool'
            ? { kind: 'tool', toolCallId: i.key, name: i.name, args: i.args, result: i.result!, isError: i.isError, details: { events: i.events }, timestamp: i.timestamp }
            : i as Extract<TranscriptEntry, { kind: 'dm' | 'player' }>);
        const restored = fromTranscript(saved);
        const card = withEncounterLinks(restored).at(-1)!;
        expect(card).toMatchObject({ kind: 'encounter', key: 'encounter-attack' });
        if (card.kind !== 'encounter') throw new Error('Missing saved encounter');
        expect(card.events).toEqual(withEncounterLinks(live).flatMap(i => i.kind === 'encounter' ? i.events : []));
        expect(card.items).toHaveLength(4);
        expect(withEncounterLinks(restored).filter(i => i.kind !== 'encounter')).toEqual(restored);
    });

    it('does not include an older incomplete encounter in a later replay', () => {
        const next = tool('new-fight', [{ type: 'combat_start', round: 1 }]);
        const story = withEncounterLinks([opening, hit, dm('Unfinished'), next, victory]);
        expect(story.map(i => i.key)).toEqual(['opening', 'attack', 'Unfinished', 'new-fight', 'victory', 'encounter-new-fight']);
        expect(story.at(-1)).toMatchObject({ items: [next, victory] });
    });

    it('keeps a stable replay key as the closing narration streams in', () => {
        const before = withEncounterLinks([opening, victory]).at(-1)!;
        const after = withEncounterLinks([opening, victory, { ...dm('ending'), streaming: true } as Item]).at(-1)!;
        expect(after.key).toBe(before.key);
        expect(after).toMatchObject({ kind: 'encounter', items: [opening, victory, { kind: 'dm', streaming: true }] });
    });
});
