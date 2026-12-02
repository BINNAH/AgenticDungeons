import { describe, expect, it } from 'vitest';
import type { ServerMessage } from '../src/lib/types';
import { applyLive, fromTranscript, holdIndex, isHeldBack, segmentKey, splitThink, type Item } from '../src/play/transcript';

const play = (msgs: ServerMessage[], start: Item[] = []) => msgs.reduce(applyLive, start);
const shape = (items: Item[]) => items.map(i =>
    i.kind === 'dm' ? `dm:${i.text}${i.thinking ? `|think:${i.thinking}` : ''}${i.streaming ? '…' : ''}`
        : i.kind === 'tool' ? `tool:${i.name}:${i.result ?? 'running'}`
            : i.kind === 'player' ? `player:${i.speaker}:${i.text}` : `notice:${i.text}`);

describe('live DM turns', () => {
    it('splits one turn into text, tool cards, and more text, in arrival order', () => {
        const items = play([
            { type: 'player_message', playerId: 'p1', speaker: 'Aria', text: 'I head out.', portraitUrl: null, timestamp: 1 },
            { type: 'dm_start' },
            { type: 'thinking_delta', delta: 'They want ' },
            { type: 'thinking_delta', delta: 'to travel.' },
            { type: 'text_delta', delta: 'You set ' },
            { type: 'text_delta', delta: 'off.' },
            { type: 'tool_start', id: 't1', name: 'move_to', args: { location: 'trail' } },
            { type: 'tool_end', id: 't1', name: 'move_to', isError: false, result: '## Forest Trail' },
            { type: 'text_delta', delta: 'Trees close in.' },
        ]);
        expect(shape(items)).toEqual([
            'player:Aria:I head out.',
            'dm:You set off.|think:They want to travel.',
            'tool:move_to:## Forest Trail',
            'dm:Trees close in.…',
        ]);
        expect(shape(applyLive(items, { type: 'dm_done', contextTokens: 10, contextWindow: 100 })).at(-1)).toBe('dm:Trees close in.');
    });

    it('drops an empty text segment when the model goes straight to a tool', () => {
        const items = play([
            { type: 'text_delta', delta: '' },
            { type: 'tool_start', id: 't1', name: 'skill_check', args: {} },
        ]);
        expect(shape(items)).toEqual(['tool:skill_check:running']);
    });

    it('keeps combat events from the tool result for the animation', () => {
        const items = play([
            { type: 'tool_start', id: 't1', name: 'unit_action', args: {} },
            { type: 'tool_end', id: 't1', name: 'unit_action', isError: false, result: 'x', events: [{ type: 'combat_start', round: 1 }] },
        ]);
        expect(items[0]).toMatchObject({ kind: 'tool', live: true, events: [{ type: 'combat_start', round: 1 }] });
    });

    it('shows a tool that finished even if we joined after it started', () => {
        const items = play([{ type: 'tool_end', id: 'late', name: 'rest', isError: false, result: 'Rested.' }]);
        expect(shape(items)).toEqual(['tool:rest:Rested.']);
    });

    it('turns a DM error into a notice and closes the open segment', () => {
        const items = play([
            { type: 'text_delta', delta: 'Half a' },
            { type: 'dm_error', error: 'The model timed out.' },
        ]);
        expect(shape(items)).toEqual(['dm:Half a', 'notice:The model timed out.']);
    });
});

describe('segmentKey', () => {
    it("finds the message a narration clip voices: the current turn's text after that many tool calls", () => {
        const items = play([
            { type: 'player_message', playerId: 'p1', speaker: 'Aria', text: 'Hi', portraitUrl: null, timestamp: 1 },
            { type: 'text_delta', delta: 'Old turn.' },
            { type: 'player_message', playerId: 'p1', speaker: 'Aria', text: 'I head out.', portraitUrl: null, timestamp: 2 },
            { type: 'text_delta', delta: 'You set off.' },
            { type: 'tool_start', id: 't1', name: 'move_to', args: {} },
            { type: 'tool_end', id: 't1', name: 'move_to', isError: false, result: '## Forest Trail' },
            { type: 'tool_start', id: 't2', name: 'skill_check', args: {} },
            { type: 'tool_end', id: 't2', name: 'skill_check', isError: false, result: 'PASS' },
            { type: 'text_delta', delta: 'Trees close in.' },
        ]);
        const key = (text: string) => items.find(i => i.kind === 'dm' && i.text === text)!.key;
        expect(segmentKey(items, 0)).toBe(key('You set off.'));
        expect(segmentKey(items, 2)).toBe(key('Trees close in.'));
        expect(segmentKey(items, 1)).toBeNull();
    });
});

describe('isHeldBack', () => {
    it('holds the DM text after a combat card that is still rolling, but not the text before it', () => {
        const items = play([
            { type: 'player_message', playerId: 'p1', speaker: 'Grimm', text: 'I attack the wolf.', portraitUrl: null, timestamp: 1 },
            { type: 'text_delta', delta: 'You swing.' },
            { type: 'tool_start', id: 't1', name: 'unit_action', args: {} },
            { type: 'tool_end', id: 't1', name: 'unit_action', isError: false, result: 'x', events: [{ type: 'round', number: 2 }] },
            { type: 'text_delta', delta: 'The wolf yelps!' },
        ]);
        const before = segmentKey(items, 0);
        const after = segmentKey(items, 1);
        expect(holdIndex(items, ['t1'])).toBe(2);
        expect(isHeldBack(items, ['t1'], before)).toBe(false);
        expect(isHeldBack(items, ['t1'], 't1')).toBe(true); // the tool's spoken outcome also waits
        expect(isHeldBack(items, ['t1'], after)).toBe(true);
        expect(isHeldBack(items, ['t1'], null)).toBe(true); // can't place it: wait
        expect(isHeldBack(items, [], after)).toBe(false); // the dice are done
        expect(isHeldBack(items, [], 't1')).toBe(false);
        expect(isHeldBack(items, [], null)).toBe(false);
    });
});

describe('history', () => {
    it('maps saved transcript entries, with combat events from tool details', () => {
        const items = fromTranscript([
            { kind: 'player', speaker: 'Bram', text: 'Hi', timestamp: 1 },
            { kind: 'dm', text: 'Hello.', thinking: 'Greet them.', timestamp: 2 },
            { kind: 'tool', name: 'unit_action', args: {}, result: 'r', isError: false, details: { events: [{ type: 'round', number: 2 }] }, timestamp: 3 },
        ]);
        expect(shape(items)).toEqual(['player:Bram:Hi', 'dm:Hello.|think:Greet them.', 'tool:unit_action:r']);
        expect(items[2]).toMatchObject({ live: false, events: [{ type: 'round', number: 2 }] });
    });
});

describe('splitThink', () => {
    it('separates leaked <think> blocks, closed or still streaming', () => {
        expect(splitThink('<think>plan</think>\n\nHello.')).toEqual({ text: 'Hello.', thinking: 'plan' });
        expect(splitThink('plan only</think>Hi')).toEqual({ text: 'Hi', thinking: 'plan only' });
        expect(splitThink('<think>still going')).toEqual({ text: '', thinking: 'still going' });
        expect(splitThink('Plain.')).toEqual({ text: 'Plain.', thinking: '' });
    });
});
