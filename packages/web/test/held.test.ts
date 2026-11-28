import { describe, expect, it } from 'vitest';
import { HeldUpdates } from '../src/play/held';

function setup() {
    const applied: string[] = [];
    const held = new HeldUpdates<string>((v, waited) => applied.push(waited ? `${v} (waited)` : v));
    return { held, applied };
}

describe('HeldUpdates', () => {
    it('applies at once when nothing is rolling or running', () => {
        const { held, applied } = setup();
        held.add('hp', []);
        expect(applied).toEqual(['hp']);
    });

    it('holds an HP change made while a tool runs until that tool\'s card has rolled', () => {
        const { held, applied } = setup();
        held.add('grimm hp', ['t1']); // the wolf bit Grimm while unit_action ran
        let busy = new Set(['t1']); // the tool ended and its card started rolling
        held.release(k => busy.has(k));
        held.add('game state', ['t1']);
        expect(applied).toEqual([]);
        busy = new Set(); // the dice are done
        held.release(k => busy.has(k));
        expect(applied).toEqual(['grimm hp (waited)', 'game state (waited)']);
    });

    it('lets go once the tool ends without a card to roll', () => {
        const { held, applied } = setup();
        held.add('healed', ['t1']); // a potion: no combat card
        held.release(() => false);
        expect(applied).toEqual(['healed (waited)']);
    });

    it('lets updates go card by card, in arrival order', () => {
        const { held, applied } = setup();
        held.add('after card 1', ['c1']);
        held.add('after card 2', ['c1', 'c2']);
        expect(applied).toEqual([]);
        held.release(k => k === 'c2'); // card 1 done, card 2 rolling
        expect(applied).toEqual(['after card 1 (waited)']);
        held.add('later', ['c2']);
        held.release(() => false);
        expect(applied).toEqual(['after card 1 (waited)', 'after card 2 (waited)', 'later (waited)']);
    });

    it('never lets a later update jump one that still waits', () => {
        const { held, applied } = setup();
        held.add('first', ['c1']);
        held.add('second', ['c1']);
        held.release(k => k === 'c1');
        held.add('now free', []); // nothing busy any more: everything goes, first to last
        expect(applied).toEqual(['first (waited)', 'second (waited)', 'now free (waited)']);
    });

    it('forgets what it held when cleared (the transcript was reloaded)', () => {
        const { held, applied } = setup();
        held.add('stale', ['c1']);
        held.clear();
        held.release(() => false);
        held.add('fresh', []);
        expect(applied).toEqual(['fresh']);
    });
});
