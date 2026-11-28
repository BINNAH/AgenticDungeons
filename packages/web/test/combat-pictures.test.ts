import { describe, expect, it } from 'vitest';
import type { CombatPicture } from '../src/lib/types';
import { showCombatPicture, withCombatPictures } from '../src/play/combat-pictures';
import { applyLive, fromTranscript } from '../src/play/transcript';

const pending: CombatPicture = { toolCallId: 'attack-1', eventIndex: 2, kind: 'finisher', caption: 'Aria defeats Goblin', status: 'pending', url: null };
const ready: CombatPicture = { ...pending, status: 'ready', url: '/api/combat-pictures/art.png' };

describe('combat illustrations', () => {
    it('preserves finished images when a stale history response arrives and keeps different actions separate', () => {
        const current = withCombatPictures({}, [ready]);
        const merged = withCombatPictures(current, [pending, { ...pending, toolCallId: 'attack-2' }]);
        expect(merged['attack-1']).toEqual(ready);
        expect(merged['attack-2']).toMatchObject({ status: 'pending' });
        expect(withCombatPictures(merged, [{ ...pending, toolCallId: 'attack-2', status: 'failed' }])['attack-2'].status).toBe('failed');
    });

    it('does not reveal critical hits, kills, or their pending captions before the dice', () => {
        for (const kind of ['critical', 'finisher'] as const) {
            expect(showCombatPicture({ ...ready, kind }, true)).toBe(false);
            expect(showCombatPicture({ ...pending, kind }, true)).toBe(false);
            expect(showCombatPicture({ ...ready, kind }, false)).toBe(true);
        }
        expect(showCombatPicture({ ...ready, kind: 'opening' }, true)).toBe(true);
        expect(showCombatPicture({ ...ready, status: 'failed' }, false)).toBe(false);
        expect(showCombatPicture(undefined, false)).toBe(false);
    });

    it('matches saved and live cards by the original action id, including a mid-turn join', () => {
        const history = fromTranscript([{ kind: 'tool', toolCallId: 'attack-1', name: 'unit_action', args: {}, result: 'Hit', isError: false, timestamp: 1 }]);
        const live = applyLive([], { type: 'tool_end', id: 'attack-1', name: 'unit_action', isError: false, result: 'Hit' });
        expect(history[0].key).toBe(ready.toolCallId);
        expect(live[0].key).toBe(history[0].key);
        expect(fromTranscript([{ kind: 'tool', name: 'rest', args: {}, result: 'Rested', isError: false, timestamp: 1 }])[0].key).toBe('h0');
    });
});
