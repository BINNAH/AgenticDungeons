import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserPlayer, isLiveAudioUrl, Narration, takePcm16Frames, type ClipPlayer, type NarrationState } from '../src/audio/narration';

/** A fake player: records what's played; `finish()` ends the current clip. */
function fakePlayer() {
    const played: string[] = [];
    const speeds: Array<number | undefined> = [];
    let done: (() => void) | null = null;
    let started: (() => void) | undefined;
    let stops = 0;
    const player: ClipPlayer = {
        play(url, cb, speed, onPlaying) { played.push(url); speeds.push(speed); done = cb; started = onPlaying; },
        stop() { stops++; done = null; },
    };
    return { player, played, speeds, begin: () => started?.(), finish: () => { const d = done; done = null; d?.(); }, stops: () => stops };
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

function setup() {
    const p = fakePlayer();
    const t = fakeTimers();
    const states: NarrationState[] = [];
    const n = new Narration({ player: p.player, onChange: s => states.push(s), ...t });
    return { p, t, n, states };
}

describe('Narration', () => {
    it('distinguishes unfinished setup speech from result audio held behind dice', () => {
        const p = fakePlayer();
        const n = new Narration({ player: p.player, held: key => key === 'result' });
        const ticket = n.start();
        n.push(ticket, 0, 'ally', 'setup');
        n.push(ticket, 1, 'dm', 'setup');
        n.push(ticket, 2, 'result', 'result');
        expect(n.hasPending(key => key === 'setup')).toBe(true);
        p.finish();
        expect(n.hasPending(key => key === 'setup')).toBe(true);
        p.finish();
        expect(n.idle).toBe(false);
        expect(n.hasPending(key => key === 'setup')).toBe(false);
        expect(n.hasPending(key => key === 'result')).toBe(true);
        n.discard(key => key === 'result');
        expect(n.hasPending(() => true)).toBe(false);
    });

    it('announces each audible passage, waits for playback to start, and clears on stop', () => {
        const { n, p, states } = setup();
        const turn = n.start();
        const first = { text: 'Wait.', speaker: 'Maren' };
        const second = { text: 'Come closer.', speaker: 'Maren' };
        n.push(turn, 0, 'a', 'dm', undefined, first);
        n.push(turn, 1, 'b', 'dm', undefined, second);
        expect(n.state.speech).toBeNull(); // still downloading/buffering
        p.begin();
        expect(n.state.speech).toEqual({ ...first, previous: [] });
        p.finish();
        expect(n.state.speech).toBeNull();
        p.begin();
        expect(states.at(-1)?.speech).toEqual({ ...second, previous: [first] });
        n.stop();
        p.begin(); // a late browser callback cannot restore a stopped highlight
        expect(n.state.speech).toBeNull();
        const replay = n.start({ key: 'dm' });
        n.push(replay, 0, 'a', 'dm', undefined, first);
        p.begin();
        expect(n.state.speech?.previous).toEqual([]);
        n.end(replay);
        p.finish();
        expect(n.state.speech).toBeNull();
    });

    it('never highlights queued, held, muted, failed, or obsolete audio', () => {
        let held = true;
        const p = fakePlayer();
        const n = new Narration({ player: p.player, held: () => held });
        const turn = n.start();
        n.push(turn, 0, 'held', 'dm', undefined, { text: 'Hidden.' });
        expect(n.state.speech).toBeNull();
        held = false;
        n.resume();
        p.finish(); // playback failed before onPlaying
        expect(n.state.speech).toBeNull();
        n.push(turn, 1, 'speaking', 'dm', undefined, { text: 'Visible.' });
        p.begin();
        expect(n.state.speech?.text).toBe('Visible.');
        n.discard(() => true);
        p.begin();
        expect(n.state.speech).toBeNull();
        n.setSuppressed(true);
        n.push(turn, 2, 'late', 'dm', undefined, { text: 'Late.' });
        expect(n.state.speech).toBeNull();
    });

    it('plays clips in index order even when they arrive out of order', () => {
        const { p, n } = setup();
        const turn = n.start();
        n.push(turn, 1, 'b', 'm1');
        expect(p.played).toEqual([]);
        n.push(turn, 0, 'a', 'm1');
        expect(p.played).toEqual(['a']);
        n.push(turn, 2, 'c', 'm1');
        p.finish();
        expect(p.played).toEqual(['a', 'b']);
        p.finish();
        expect(p.played).toEqual(['a', 'b', 'c']);
    });

    it('skips a clip that never arrives instead of stalling', () => {
        const { p, t, n } = setup();
        const turn = n.start();
        n.push(turn, 0, 'a', 'm1');
        p.finish();
        n.push(turn, 2, 'c', 'm1'); // 1 failed on the server
        expect(p.played).toEqual(['a']);
        t.fire();
        expect(p.played).toEqual(['a', 'c']);
    });

    it('starts over on a new turn, ignoring the old clip finishing late and old clips arriving late', () => {
        const { p, n } = setup();
        const old = n.start();
        n.push(old, 0, 'old-0', 'm1');
        n.push(old, 1, 'old-1', 'm1');
        const turn = n.start();
        expect(p.stops()).toBe(1);
        n.push(old, 2, 'old-2', 'm1');
        n.push(turn, 0, 'new-0', 'm2');
        expect(p.played).toEqual(['old-0', 'new-0']);
        p.finish();
        expect(p.played).toEqual(['old-0', 'new-0']); // old-1 and old-2 were dropped
    });

    it('tracks which message is being read: during a live turn, only while a clip plays', () => {
        const { p, n } = setup();
        const turn = n.start();
        expect(n.state).toEqual({ key: null, playing: false, speech: null });
        n.push(turn, 0, 'a', 'm1');
        expect(n.state).toEqual({ key: 'm1', playing: true, speech: null });
        n.push(turn, 1, 'b', 'm2'); // the text after a tool call
        p.finish();
        expect(n.state).toEqual({ key: 'm2', playing: true, speech: null });
        p.finish();
        expect(n.state).toEqual({ key: null, playing: false, speech: null });
        expect(n.idle).toBe(true);
    });

    it('stops on request and stays quiet for the rest of that run', () => {
        const { p, n, states } = setup();
        const turn = n.start();
        n.push(turn, 0, 'a', 'm1');
        n.stop();
        expect(p.stops()).toBe(1);
        expect(states.at(-1)).toEqual({ key: null, playing: false, speech: null });
        n.push(turn, 1, 'b', 'm1');
        expect(p.played).toEqual(['a']);
    });

    it('replays a message: loading until the first clip, then reading until the last clip has played', () => {
        const { p, n } = setup();
        const replay = n.start({ key: 'm1' });
        expect(n.state).toEqual({ key: 'm1', playing: false, speech: null }); // loading
        n.push(replay, 0, 'a', 'm1');
        expect(n.state).toEqual({ key: 'm1', playing: true, speech: null });
        p.finish();
        expect(n.state).toEqual({ key: 'm1', playing: false, speech: null }); // waiting for the next clip
        n.push(replay, 1, 'b', 'm1');
        n.end(replay);
        expect(n.state).toEqual({ key: 'm1', playing: true, speech: null });
        p.finish();
        expect(n.state).toEqual({ key: null, playing: false, speech: null });
        expect(p.played).toEqual(['a', 'b']);
    });

    it('cancels a replay that gets stopped or replaced, but not one that finished', () => {
        const { n } = setup();
        let cancelled = 0;
        n.start({ key: 'm1', onCancel: () => cancelled++ });
        n.start({ key: 'm2', onCancel: () => cancelled++ });
        expect(cancelled).toBe(1);
        n.stop();
        expect(cancelled).toBe(2);
        const done = n.start({ key: 'm3', onCancel: () => cancelled++ });
        n.end(done);
        expect(n.idle).toBe(true);
        n.stop();
        expect(cancelled).toBe(2);
    });

    it("holds a clip until its message is on screen, keeping order, and doesn't skip it as missing", () => {
        const p = fakePlayer();
        const t = fakeTimers();
        const hidden = new Set(['m2']);
        const n = new Narration({ player: p.player, held: key => key !== null && hidden.has(key), ...t });
        const turn = n.start();
        n.push(turn, 0, 'a', 'm1');
        n.push(turn, 1, 'b', 'm2'); // after a combat card that's still rolling
        n.push(turn, 2, 'c', 'm2');
        p.finish();
        expect(p.played).toEqual(['a']);
        expect(n.state).toEqual({ key: null, playing: false, speech: null });
        expect(n.idle).toBe(false);
        t.fire(); // no gap timer may skip a held clip
        n.resume();
        expect(p.played).toEqual(['a']);
        hidden.clear(); // the dice finished
        n.resume();
        expect(p.played).toEqual(['a', 'b']);
        p.finish();
        expect(p.played).toEqual(['a', 'b', 'c']);
    });

    it('joins a turn partway through without waiting for the clips it missed', () => {
        const { p, n } = setup();
        const turn = n.start({ from: 3 });
        n.push(turn, 3, 'd', 'm1');
        expect(p.played).toEqual(['d']);
    });

    it('keeps new turns and replays silent during dictation, without playing a backlog afterwards', () => {
        const { p, n } = setup();
        const first = n.start();
        n.push(first, 0, 'first', 'm1');
        n.setSuppressed(true);
        expect(p.stops()).toBe(1);
        n.push(first, 1, 'late', 'm1');
        const during = n.start();
        n.push(during, 0, 'during', 'm2');
        let cancelled = false;
        const replay = n.start({ key: 'm1', onCancel: () => { cancelled = true; } });
        n.push(replay, 0, 'replay', 'm1');
        expect(cancelled).toBe(true);
        expect(n.state).toEqual({ key: null, playing: false, speech: null });
        n.setSuppressed(false);
        n.push(replay, 1, 'late-replay', 'm1');
        n.push(during, 1, 'late-during', 'm2');
        expect(p.played).toEqual(['first']);
        const next = n.start();
        n.push(next, 0, 'next', 'm3');
        expect(p.played).toEqual(['first', 'next']);
    });

    it('forwards per-clip playback speed to the player', () => {
        const { p, n } = setup();
        const turn = n.start();
        n.push(turn, 0, 'dm', 'm1', 1.25);
        n.push(turn, 1, 'npc', 'm1', 0.9);
        p.finish();
        expect(p.played).toEqual(['dm', 'npc']);
        expect(p.speeds).toEqual([1.25, 0.9]);
    });
});

describe('browser narration after a roll', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    function browser(state = 'suspended') {
        const played: string[] = [];
        const element = {
            src: '', defaultPlaybackRate: 1, playbackRate: 1,
            onended: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onplaying: null as (() => void) | null,
            play: async () => { played.push(element.src); }, pause: vi.fn(),
        };
        const context = { state, resume: vi.fn(async () => { context.state = 'running'; }) };
        vi.stubGlobal('Audio', function () { return element; });
        vi.stubGlobal('AudioContext', function () { return context; });
        return { player: createBrowserPlayer(), element, played, context };
    }

    it('re-primes idle audio after the introduction without replaying it or firing its callbacks again', () => {
        const { player, element, played } = browser();
        const done = vi.fn();
        player.play('/intro.wav', done);
        element.onended?.();
        player.unlock();
        expect(played).toHaveLength(2);
        expect(played[1]).toMatch(/^data:audio\/wav;base64,/);
        const wav = Buffer.from(played[1].split(',')[1], 'base64');
        expect(wav.length).toBe(44 + wav.readUInt32LE(40));
        expect(wav.readUInt32LE(40)).toBeGreaterThan(0);
        expect(element.onended).toBeNull();
        expect(element.onerror).toBeNull();
        expect(element.onplaying).toBeNull();
        expect(done).toHaveBeenCalledOnce();
        player.play('/result.wav', vi.fn());
        expect(played.at(-1)).toBe('/result.wav');
    });

    it('preserves a clip that is already playing when another roll wakes audio', () => {
        const { player, element, played } = browser();
        const done = vi.fn();
        player.play('/intro.wav', done);
        player.unlock();
        expect(played).toEqual(['/intro.wav']);
        element.onended?.();
        expect(done).toHaveBeenCalledOnce();
    });

    it.each(['suspended', 'interrupted'])('resumes a %s narration context from the roll gesture', state => {
        const { player, context } = browser(state);
        player.unlock();
        expect(context.state).toBe('running');
        expect(context.resume).toHaveBeenCalledOnce();
        player.unlock();
        expect(context.resume).toHaveBeenCalledOnce();
    });

    it.each(['request', 'response', 'decode'] as const)('keeps post-roll narration when PCM startup fails at %s', async failure => {
        const { player, element, played } = browser('running');
        vi.stubGlobal('fetch', failure === 'request' ? vi.fn().mockRejectedValue(new Error('Stream interrupted'))
            : vi.fn().mockResolvedValue(new Response(new Uint8Array([0, 0]), { status: failure === 'response' ? 503 : 200 })));
        // This browser has no PCM createBuffer API; completed WAV playback still works.
        let rolling = true;
        const narration = new Narration({ player, held: () => rolling });
        const ticket = narration.start();
        const url = '/api/audio/live/0123456789abcdef0123';
        narration.push(ticket, 0, url, 'result', 1, { text: 'You notice tracks.' });
        expect(played).toEqual([]);
        rolling = false;
        narration.resume();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(played).toEqual([`${url}?format=wav`]);
        expect(narration.idle).toBe(false);
        element.onplaying?.();
        expect(narration.state.speech?.text).toBe('You notice tracks.');
        element.onended?.();
        expect(narration.idle).toBe(true);
    });

    it('does not revive canceled narration when its old stream request fails', async () => {
        const { player, played } = browser('running');
        let reject!: (error: Error) => void;
        vi.stubGlobal('fetch', () => new Promise((_resolve, fail) => { reject = fail; }));
        const oldDone = vi.fn();
        player.play('/api/audio/live/0123456789abcdef0123', oldDone);
        player.stop();
        player.play('/next.wav', vi.fn());
        reject(new Error('Aborted'));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(played).toEqual(['/next.wav']);
        expect(oldDone).not.toHaveBeenCalled();
    });

    it('recovers both DM passages at a custom speed without advancing the dice or losing their speech', async () => {
        const { player, element, played } = browser();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:intro').mockReturnValueOnce('blob:result');
        const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const fetchWav = vi.fn(async () => new Response(new Blob(['audio'], { type: 'audio/wav' })));
        vi.stubGlobal('fetch', fetchWav);
        let rolling = true;
        const narration = new Narration({ player, held: key => key === 'result' && rolling });
        const ticket = narration.start();
        const intro = '/api/audio/live/0123456789abcdef0123';
        const result = '/api/audio/live/123456789abcdef01234';
        narration.push(ticket, 0, intro, 'intro', 1.2, { text: 'Look around.' });
        narration.push(ticket, 1, result, 'result', 1.2, { text: 'You find tracks.' });
        element.onerror?.();
        expect(narration.state).toMatchObject({ key: 'intro', playing: true, speech: null });
        await vi.waitFor(() => expect(played).toEqual([`${intro}?format=wav`, 'blob:intro']));
        expect(element.playbackRate).toBe(1.2);
        element.onplaying?.();
        expect(narration.state.speech?.text).toBe('Look around.');
        element.onended?.();
        expect(narration.state.speech).toBeNull();
        expect(played).toHaveLength(2); // Result still waits for the dice.
        expect(revokeUrl).toHaveBeenCalledWith('blob:intro');
        rolling = false;
        narration.resume();
        element.onerror?.();
        await vi.waitFor(() => expect(played.at(-1)).toBe('blob:result'));
        element.onplaying?.();
        expect(narration.state.speech?.text).toBe('You find tracks.');
        element.onended?.();
        expect(narration.idle).toBe(true);
        expect(createUrl).toHaveBeenCalledTimes(2);
        expect(revokeUrl).toHaveBeenCalledWith('blob:result');
        expect(fetchWav.mock.calls).toHaveLength(2);
    });

    it.each(['stop', 'replace'] as const)('cancels buffered recovery on %s and ignores late audio', async action => {
        const { player, element, played } = browser();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const createUrl = vi.spyOn(URL, 'createObjectURL');
        let resolve!: (response: Response) => void;
        const fetchWav = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(done => { resolve = done; }));
        vi.stubGlobal('fetch', fetchWav);
        const done = vi.fn();
        player.play('/api/audio/live/0123456789abcdef0123', done, 1.2);
        element.onerror?.();
        if (action === 'stop') player.stop();
        else player.play('/next.wav', vi.fn());
        expect(fetchWav.mock.calls[0][1].signal?.aborted).toBe(true);
        resolve(new Response(new Blob(['late audio'])));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(createUrl).not.toHaveBeenCalled();
        expect(done).not.toHaveBeenCalled();
        expect(played).toHaveLength(action === 'stop' ? 1 : 2);
    });

    it('retries a failed WAV only once even when the media error also rejects play()', async () => {
        const { player, element } = browser();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:retry');
        const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        let reject!: (error: Error) => void;
        vi.spyOn(element, 'play').mockImplementationOnce(() => new Promise<void>((_done, fail) => { reject = fail; }));
        const fetchWav = vi.fn(async () => new Response(new Blob(['audio'])));
        vi.stubGlobal('fetch', fetchWav);
        const done = vi.fn();
        player.play('/api/audio/live/0123456789abcdef0123', done, 1.2);
        const failedAttempt = element.onerror;
        failedAttempt?.();
        await vi.waitFor(() => expect(element.src).toBe('blob:retry'));
        reject(new Error('Late play rejection'));
        failedAttempt?.();
        await Promise.resolve();
        expect(fetchWav).toHaveBeenCalledOnce();
        expect(done).not.toHaveBeenCalled();
        element.onerror?.(); // The one buffered retry also failed.
        expect(done).toHaveBeenCalledOnce();
        expect(revokeUrl).toHaveBeenCalledWith('blob:retry');
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it('does not repeat a passage after it has already started speaking', () => {
        const { player, element } = browser();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fetchWav = vi.fn();
        vi.stubGlobal('fetch', fetchWav);
        const done = vi.fn();
        player.play('/api/audio/live/0123456789abcdef0123', done, 1.2);
        element.onplaying?.();
        element.onerror?.();
        expect(done).toHaveBeenCalledOnce();
        expect(fetchWav).not.toHaveBeenCalled();
    });
});

describe('live PCM helpers', () => {
    it('recognizes live streaming audio URLs and ignores cached files', () => {
        expect(isLiveAudioUrl('/api/audio/live/0123456789abcdef0123')).toBe(true);
        expect(isLiveAudioUrl('/api/audio/live/0123456789abcdef0123?format=wav')).toBe(true);
        expect(isLiveAudioUrl('/api/audio/0123456789abcdef0123.wav')).toBe(false);
        expect(isLiveAudioUrl('/api/audio/live/short')).toBe(false);
    });

    it('decodes s16le PCM frames cleanly across odd-byte chunk boundaries', () => {
        // Two mono samples: +16384 (0x00, 0x40) and -16384 (0x00, 0xc0), split 3 bytes + 1 byte.
        const first = takePcm16Frames(new Uint8Array([0x00, 0x40, 0x00]), null, 1);
        expect(first.frames).toBe(1);
        expect(first.channelsData[0][0]).toBeCloseTo(0.5, 4);
        expect(Array.from(first.remainder ?? [])).toEqual([0x00]);

        const second = takePcm16Frames(new Uint8Array([0xc0]), first.remainder, 1);
        expect(second.frames).toBe(1);
        expect(second.channelsData[0][0]).toBeCloseTo(-0.5, 4);
        expect(second.remainder).toBeNull();
    });
});
