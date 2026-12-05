import { afterEach, expect, it, vi } from 'vitest';
import { Narration } from '../src/audio/narration';
import { TurnNarration, type PlayerPreface } from '../src/audio/turn-narration';
import type { NarrationClip } from '../src/lib/types';

afterEach(() => vi.useRealTimers());
function setup() {
    const played: string[] = [];
    const completions: (() => void)[] = [];
    const narration = new Narration({ player: {
        play: (url, done) => { played.push(url); completions.push(done); }, stop: vi.fn(),
    } });
    const live = new TurnNarration(narration);
    let emit!: (clip: NarrationClip) => void;
    let finish!: () => void;
    let signal!: AbortSignal;
    const prefix: PlayerPreface = { key: 'player', read: (cb, abort) => {
        emit = cb; signal = abort;
        return new Promise<void>(resolve => { finish = resolve; });
    } };
    return { played, completions, narration, live, prefix, emit: () => emit, finish: () => finish(), signal: () => signal };
}

it('waits for slow player synthesis, then plays player and DM clips in one queue without overlap', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.live.start('turn', s.prefix);
    await Promise.resolve();
    s.live.accept('turn', { index: 0, url: 'dm', key: 'dm' });
    await vi.advanceTimersByTimeAsync(10_000); // longer than the normal missing-clip timeout
    expect(s.played).toEqual([]);
    s.emit()({ index: 0, text: 'Hello', url: 'player' });
    expect(s.played).toEqual(['player']);
    s.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.played).toEqual(['player']);
    s.completions[0]();
    expect(s.played).toEqual(['player', 'dm']);
});

it('lets the DM continue after timeout and rejects late player clips', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.live.start('turn', s.prefix);
    await Promise.resolve();
    s.live.accept('turn', { index: 0, url: 'dm', key: 'dm' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.signal().aborted).toBe(true);
    expect(s.played).toEqual(['dm']);
    s.emit()({ index: 0, text: 'Late', url: 'late' });
    expect(s.played).toEqual(['dm']);
});

it('holds the DM behind every player voice, even when the human finishes before the ally is ready', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.live.start('turn', [{
        key: 'human', read: async onClip => { onClip({ index: 0, text: 'Your turn!', url: 'human' }); },
    }, s.prefix]);
    s.live.accept('turn', { index: 0, url: 'dm', key: 'dm' });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.played).toEqual(['human']);
    s.completions[0]();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.played).toEqual(['human']);
    s.emit()({ index: 0, text: 'Ready!', url: 'ally' });
    expect(s.played).toEqual(['human', 'ally']);
    s.finish();
    await vi.advanceTimersByTimeAsync(0);
    s.completions[1]();
    expect(s.played).toEqual(['human', 'ally', 'dm']);
});

it('continues with the ally and DM if synthesizing the human voice fails', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.live.start('turn', [{ key: 'human', read: async () => { throw new Error('TTS failed'); } }, s.prefix]);
    s.live.accept('turn', { index: 0, url: 'dm', key: 'dm' });
    await vi.advanceTimersByTimeAsync(0);
    s.emit()({ index: 0, text: 'Ready!', url: 'ally' });
    s.finish();
    await vi.advanceTimersByTimeAsync(0);
    s.completions[0]();
    expect(s.played).toEqual(['ally', 'dm']);
});

it('rejects stale turns, cancels requests on replay/stop, and never revives stopped live audio', async () => {
    const s = setup();
    s.live.start('old', s.prefix);
    await Promise.resolve();
    const oldEmit = s.emit();
    s.live.start('new');
    expect(s.signal().aborted).toBe(true);
    oldEmit({ index: 0, text: 'Late', url: 'old-player' });
    s.live.accept('old', { index: 0, url: 'old-dm', key: 'dm' });
    s.live.accept('new', { index: 0, url: 'new-dm', key: 'dm' });
    s.narration.stop();
    s.live.accept('new', { index: 1, url: 'stopped-dm', key: 'dm' });
    expect(s.played).toEqual(['new-dm']);
});

it('mutes DM clips without muting the player and skips muted indices immediately', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.live.start('turn', s.prefix);
    await Promise.resolve();
    s.live.accept('turn', { index: 0, url: 'muted-dm', key: 'dm' });
    s.live.muteDm();
    s.emit()({ index: 0, text: 'Hello', url: 'player' });
    s.finish();
    await vi.advanceTimersByTimeAsync(0);
    s.completions[0]();
    s.live.accept('turn', { index: 1, url: 'next-dm', key: 'dm' });
    expect(s.played).toEqual(['player', 'next-dm']);
});

it('canceling a player does not cancel the queued DM, and a discarded clip cannot finish a newer one', async () => {
    const s = setup();
    s.live.start('turn', s.prefix);
    await Promise.resolve();
    s.emit()({ index: 0, text: 'Hello', url: 'player' });
    s.live.accept('turn', { index: 0, url: 'dm', key: 'dm' });
    s.live.cancelPlayer();
    s.narration.discard(key => key === 'player');
    expect(s.played).toEqual(['player', 'dm']);
    s.live.accept('turn', { index: 1, url: 'dm2', key: 'dm' });
    s.completions[0](); // late browser callback from the canceled player clip
    expect(s.played).toEqual(['player', 'dm']);
    s.completions[1]();
    expect(s.played).toEqual(['player', 'dm', 'dm2']);
});

it('queues a proactive ally suffix right after DM clips finish without interrupting them', async () => {
    const s = setup();
    s.live.start('turn');
    s.live.accept('turn', { index: 0, url: 'dm-1', key: 'dm' });
    s.live.accept('turn', { index: 1, url: 'dm-2', key: 'dm' });
    expect(s.played).toEqual(['dm-1']);

    s.live.append('turn', 2, {
        key: 'ally-1',
        read: async onClip => {
            onClip({ index: 0, text: 'Whoa!', url: 'ally-clip' });
        },
    });
    await Promise.resolve();
    // DM clip 1 is still playing; ally clip waits behind dm-2.
    expect(s.played).toEqual(['dm-1']);
    s.completions[0]();
    expect(s.played).toEqual(['dm-1', 'dm-2']);
    s.completions[1]();
    expect(s.played).toEqual(['dm-1', 'dm-2', 'ally-clip']);
});
