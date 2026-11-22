import { describe, expect, it } from 'vitest';
import { Narration, type ClipPlayer } from '../src/audio/narration';

/** A fake player: records what's played; `finish()` ends the current clip. */
function fakePlayer() {
    const played: string[] = [];
    let done: (() => void) | null = null;
    let stops = 0;
    const player: ClipPlayer = {
        play(url, cb) { played.push(url); done = cb; },
        stop() { stops++; done = null; },
    };
    return { player, played, finish: () => { const d = done; done = null; d?.(); }, stops: () => stops };
}

/** Manual timers so the gap-skip is deterministic. */
function fakeTimers() {
    const timers: (() => void)[] = [];
    return {
        setTimer: (fn: () => void) => { timers.push(fn); return timers.length - 1; },
        clearTimer: (t: unknown) => { timers[t as number] = () => {}; },
        fire: () => { for (const t of timers.splice(0)) t(); },
    };
}

describe('Narration', () => {
    it('plays clips in index order even when they arrive out of order', () => {
        const p = fakePlayer();
        const n = new Narration({ player: p.player, ...fakeTimers() });
        n.push(1, 'b');
        expect(p.played).toEqual([]);
        n.push(0, 'a');
        expect(p.played).toEqual(['a']);
        n.push(2, 'c');
        p.finish();
        expect(p.played).toEqual(['a', 'b']);
        p.finish();
        expect(p.played).toEqual(['a', 'b', 'c']);
    });

    it('skips a clip that never arrives instead of stalling', () => {
        const p = fakePlayer();
        const t = fakeTimers();
        const n = new Narration({ player: p.player, ...t });
        n.push(0, 'a');
        p.finish();
        n.push(2, 'c'); // 1 failed on the server
        expect(p.played).toEqual(['a']);
        t.fire();
        expect(p.played).toEqual(['a', 'c']);
    });

    it('starts over on a new turn, ignoring the old clip finishing late', () => {
        const p = fakePlayer();
        const n = new Narration({ player: p.player, ...fakeTimers() });
        n.push(0, 'old-0');
        n.push(1, 'old-1');
        n.reset();
        expect(p.stops()).toBe(1);
        n.push(0, 'new-0');
        expect(p.played).toEqual(['old-0', 'new-0']);
        p.finish();
        expect(p.played).toEqual(['old-0', 'new-0']); // old-1 was dropped
    });

    it('does nothing when voice is off on this device', () => {
        const p = fakePlayer();
        const n = new Narration({ player: p.player, ...fakeTimers() });
        n.enabled = false;
        n.push(0, 'a');
        expect(p.played).toEqual([]);
    });
});
