/**
 * Plays player and DM narration clips in order: a live turn,
 * or a replay of one message (the play button).
 *
 * Each run of clips starts with `start()`, which stops whatever was playing
 * and returns a ticket; clips and `end()` for any other ticket are ignored, so
 * a late clip from a stopped turn or an abandoned replay never plays.
 *
 * Clips are synthesized one sentence at a time and can arrive out of order or
 * not at all (a failed sentence is skipped by the server), so they are
 * buffered by `index` and played in sequence. If the next clip is missing
 * while later ones are waiting, it's skipped after a short wait instead of
 * stalling the queue.
 *
 * A clip can also be held (`held`): its message isn't on screen yet because
 * a combat card before it is still rolling dice. The queue waits there, in
 * order, until `resume()` finds it released.
 */

export interface ClipPlayer {
    /** Call `onPlaying` when audio starts, and `done` when it ends or fails. */
    play(url: string, done: () => void, speed?: number, onPlaying?: () => void): void;
    stop(): void;
}

export interface SpokenText {
    text: string;
    speaker?: string;
}

export interface ActiveSpeech extends SpokenText {
    /** Earlier clips in this message, so repeated words highlight in reading order. */
    previous: readonly SpokenText[];
}

export interface NarrationState {
    /** The DM message being voiced, or about to be (a replay that's loading). */
    key: string | null;
    /** A clip is playing or buffering in the browser. */
    playing: boolean;
    /** The audible passage; null while loading, held behind dice, or stopped. */
    speech: ActiveSpeech | null;
}

export interface NarrationOptions {
    player: ClipPlayer;
    onChange?: (state: NarrationState) => void;
    /** Not yet: this clip's message (`key`) is still hidden. Call `resume()` when that may have changed. */
    held?: (key: string | null) => boolean;
    /** How long to wait for a missing clip before skipping it. */
    gapMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (t: unknown) => void;
}

export interface StartOptions {
    /** A replay of this message: it counts as being voiced until the replay ends or is stopped. */
    key?: string;
    /** The first clip index to expect (joining a turn partway through). */
    from?: number;
    /** Called if this run is stopped or replaced before it ends. */
    onCancel?: () => void;
}

interface Clip {
    url: string | null;
    key: string | null;
    speed?: number;
    speech?: SpokenText;
}

export class Narration {
    private ticket = 0;
    private expected = 0;
    private waiting = new Map<number, Clip>();
    private playing = false;
    /** No more clips are coming for this ticket. */
    private ended = true;
    /** A replay: keep `key` set between clips until it ends. */
    private replay = false;
    private key: string | null = null;
    private onCancel: (() => void) | null = null;
    private gapTimer: unknown = null;
    private speech: ActiveSpeech | null = null;
    private spoken = new Map<string | null, readonly SpokenText[]>();
    private last: NarrationState = { key: null, playing: false, speech: null };
    private suppressed = false;
    private playbackId = 0;

    constructor(private readonly opts: NarrationOptions) {}

    get state(): NarrationState {
        return { key: this.key, playing: this.playing, speech: this.speech };
    }

    /** Nothing playing, queued, or loading. */
    get idle(): boolean {
        return !this.playing && this.waiting.size === 0 && this.key === null;
    }

    /** Includes buffered clips, so a pause between sentences is not a completed passage. */
    hasPending(matches: (key: string | null) => boolean): boolean {
        return (this.playing && matches(this.key))
            || [...this.waiting.values()].some(clip => clip.url !== null && matches(clip.key));
    }

    /** Begin a new run of clips, stopping whatever was playing. Pass the ticket to `push` and `end`. */
    start(opts: StartOptions = {}): number {
        this.drop();
        this.ticket++;
        this.expected = opts.from ?? 0;
        this.ended = false;
        this.replay = opts.key !== undefined;
        this.key = opts.key ?? null;
        this.onCancel = opts.onCancel ?? null;
        if (this.suppressed) this.stop();
        this.notify();
        return this.ticket;
    }

    /** Keep narration quiet while dictating, including new turns and replays. */
    setSuppressed(suppressed: boolean): void {
        if (this.suppressed === suppressed) return;
        this.suppressed = suppressed;
        this.stop();
    }

    /** Go quiet. Clips still arriving for what was playing are ignored. */
    stop(): void {
        this.drop();
        this.ticket++;
        this.ended = true;
        this.key = null;
        this.notify();
    }

    /** A clip for this ticket; `key` is the DM message it voices. */
    push(ticket: number, index: number, url: string, key: string | null, speed?: number, speech?: SpokenText): void {
        if (this.suppressed || ticket !== this.ticket || index < this.expected) return;
        this.waiting.set(index, { url, key, speed, speech: speech && { text: speech.text, speaker: speech.speaker } });
        this.pump();
    }

    /** Advance past a deliberately muted clip without waiting for a missing-index timeout. */
    skip(ticket: number, index: number): void {
        if (ticket !== this.ticket || index < this.expected) return;
        this.waiting.set(index, { url: null, key: null });
        this.pump();
    }

    /** Mute one category while preserving the other clips in this run. */
    discard(matches: (key: string | null) => boolean): void {
        if (this.replay && matches(this.key)) { this.stop(); return; }
        for (const [index, clip] of this.waiting) {
            if (matches(clip.key)) this.waiting.set(index, { url: null, key: null });
        }
        if (matches(this.key)) {
            this.playbackId++;
            if (this.playing) this.opts.player.stop();
            this.playing = false;
            this.speech = null;
            this.key = null;
            this.replay = false;
        }
        this.pump();
    }

    /** No more clips are coming for this ticket. */
    end(ticket: number): void {
        if (ticket !== this.ticket) return;
        this.ended = true;
        this.onCancel = null;
        this.pump();
    }

    /** Whatever held the next clip back may have let go: play it if so. */
    resume(): void {
        this.pump();
    }

    private drop(): void {
        this.playbackId++;
        this.clearGap();
        this.waiting.clear();
        this.spoken.clear();
        this.speech = null;
        if (this.playing) this.opts.player.stop();
        this.playing = false;
        const cancel = this.onCancel;
        this.onCancel = null;
        cancel?.();
    }

    private pump(): void {
        if (this.playing) return;
        const clip = this.waiting.get(this.expected);
        if (!clip) {
            if (this.waiting.size > 0) this.armGap();
            // A live turn shows a message as voiced only while it plays; more may never come.
            else if (this.ended || !this.replay) this.key = null;
            this.notify();
            return;
        }
        this.clearGap();
        if (clip.url !== null && this.opts.held?.(clip.key)) {
            if (!this.replay) this.key = null;
            this.notify();
            return;
        }
        this.waiting.delete(this.expected);
        this.expected++;
        if (clip.url === null) { this.pump(); return; }
        this.playing = true;
        this.key = clip.key;
        this.notify();
        const ticket = this.ticket;
        const playbackId = ++this.playbackId;
        const speech = clip.speech ? { ...clip.speech, previous: this.spoken.get(clip.key) ?? [] } : null;
        if (speech) this.spoken.set(clip.key, [...speech.previous, clip.speech!]);
        this.opts.player.play(clip.url, () => {
            if (ticket !== this.ticket || playbackId !== this.playbackId) return;
            this.playing = false;
            this.speech = null;
            this.pump();
        }, clip.speed, () => {
            if (ticket !== this.ticket || playbackId !== this.playbackId || !this.playing) return;
            this.speech = speech;
            this.notify();
        });
    }

    private notify(): void {
        const { key, playing, speech } = this;
        if (key === this.last.key && playing === this.last.playing && speech === this.last.speech) return;
        this.last = { key, playing, speech };
        this.opts.onChange?.(this.last);
    }

    private armGap(): void {
        if (this.gapTimer !== null) return;
        const set = this.opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
        this.gapTimer = set(() => {
            this.gapTimer = null;
            if (this.playing || this.waiting.has(this.expected) || this.waiting.size === 0) return this.pump();
            this.expected = Math.min(...this.waiting.keys());
            this.pump();
        }, this.opts.gapMs ?? 4000);
    }

    private clearGap(): void {
        if (this.gapTimer === null) return;
        (this.opts.clearTimer ?? (t => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.gapTimer);
        this.gapTimer = null;
    }
}

/** True for live streaming PCM URLs (`/api/audio/live/<hash>`). */
export function isLiveAudioUrl(url: string): boolean {
    return /\/audio\/live\/[a-f0-9]{20}(?:\?|$)/.test(url);
}

/**
 * Decode interleaved signed 16-bit little-endian PCM chunks with carry-over
 * for frames split across network chunk boundaries.
 */
export function takePcm16Frames(
    incoming: Uint8Array,
    carry: Uint8Array | null,
    channels = 1,
): { channelsData: Float32Array[]; frames: number; remainder: Uint8Array | null } {
    const buf = carry && carry.byteLength > 0
        ? (() => {
            const combined = new Uint8Array(carry.byteLength + incoming.byteLength);
            combined.set(carry, 0);
            combined.set(incoming, carry.byteLength);
            return combined;
        })()
        : incoming;
    const ch = Math.max(1, channels);
    const frameBytes = ch * 2;
    const frames = Math.floor(buf.byteLength / frameBytes);
    const usableBytes = frames * frameBytes;
    const remainder = usableBytes < buf.byteLength ? buf.slice(usableBytes) : null;
    if (frames === 0) return { channelsData: [], frames: 0, remainder };

    const view = new DataView(buf.buffer, buf.byteOffset, usableBytes);
    const channelsData = Array.from({ length: ch }, () => new Float32Array(frames));
    for (let f = 0; f < frames; f++) {
        for (let c = 0; c < ch; c++) {
            channelsData[c][f] = view.getInt16((f * ch + c) * 2, true) / 32768;
        }
    }
    return { channelsData, frames, remainder };
}

function appendWavFormat(url: string): string {
    return `${url}${url.includes('?') ? '&' : '?'}format=wav`;
}

/**
 * Browser playback through one reused <audio> element (plus Web Audio API for
 * low-latency live PCM streams). Phones only let a page play sound after a tap,
 * and iOS ties that permission to the element/context, so `unlock()` primes both
 * on each tap, including returning from a dice prompt.
 */
export function createBrowserPlayer(): ClipPlayer & { unlock(): void } {
    let audio: HTMLAudioElement | null = null;
    let audioCtx: AudioContext | null = null;
    const el = () => (audio ??= new Audio());
    const ctx = () => {
        if (audioCtx) return audioCtx;
        const Ctor = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        try {
            audioCtx = new Ctor();
        } catch {
            return null;
        }
        return audioCtx;
    };
    /** Ends the clip playing now. A clip that was cut off can still reject its play() later; that must not end the next one. */
    let current: (() => void) | null = null;
    let cancelSource: (() => void) | null = null;

    const releaseSource = () => {
        const cancel = cancelSource;
        cancelSource = null;
        cancel?.();
    };

    const stopCurrent = () => {
        current = null;
        releaseSource();
        if (audio) {
            audio.pause();
            audio.onended = null;
            audio.onerror = null;
            audio.onplaying = null;
        }
    };

    const failClip = (end: () => void, error: unknown) => {
        if (current !== end) return;
        console.warn('[tts] Narration playback failed; advancing to the next clip.', error);
        end();
    };

    const playElement = (url: string, rate: number, end: () => void, started: () => void,
        failed = (error: unknown) => failClip(end, error)) => {
        const a = el();
        // A media error can also reject play(). Settle each attempt just once,
        // including when a retry is still part of the same narration clip.
        let active = true;
        const fail = (error: unknown) => {
            if (!active || current !== end) return;
            active = false;
            failed(error);
        };
        a.onended = () => {
            if (!active || current !== end) return;
            active = false;
            end();
        };
        a.onerror = () => fail(a.error ?? new Error('Audio element failed'));
        a.onplaying = () => { if (active && current === end) started(); };
        a.defaultPlaybackRate = rate;
        a.src = url;
        a.playbackRate = rate;
        a.play().catch(fail);
    };

    /** All WAV streaming paths share one recovery policy, including custom speeds.
     * Keep the clip in the queue while fetching the complete WAV for one retry.
     * Never repeat a passage that has already started speaking.
     */
    const playWavStream = (url: string, rate: number, end: () => void, started: () => void) => {
        let began = false;
        playElement(url, rate, end, () => { began = true; started(); }, error => {
            if (began) { failClip(end, error); return; }
            console.warn('[tts] Streaming WAV playback failed; retrying buffered audio.', error);
            const abort = new AbortController();
            const timeout = setTimeout(() => abort.abort(), 20_000);
            let objectUrl: string | null = null;
            cancelSource = () => {
                clearTimeout(timeout);
                abort.abort();
                if (objectUrl) URL.revokeObjectURL(objectUrl);
            };
            void (async () => {
                try {
                    const response = await fetch(url, { signal: abort.signal });
                    if (!response.ok) throw new Error(`Buffered narration HTTP ${response.status}`);
                    const wav = await response.blob();
                    if (abort.signal.aborted || current !== end) return;
                    clearTimeout(timeout);
                    objectUrl = URL.createObjectURL(wav);
                    playElement(objectUrl, rate, end, started);
                } catch (failure) {
                    failClip(end, failure);
                }
            })();
        });
    };

    const playPcmStream = (url: string, end: () => void, started: () => void) => {
        const ac = ctx();
        if (!ac) {
            playWavStream(appendWavFormat(url), 1, end, started);
            return;
        }
        const abort = new AbortController();
        const active = new Set<AudioBufferSourceNode>();
        let stopped = false;
        let scheduledAny = false;

        const cancel = () => {
            stopped = true;
            abort.abort();
            for (const src of active) {
                src.onended = null;
                try { src.stop(); } catch { /* already stopped */ }
                try { src.disconnect(); } catch { /* ignore */ }
            }
            active.clear();
        };
        cancelSource = cancel;
        const fallback = () => {
            if (stopped || current !== end) return;
            cancel();
            cancelSource = null;
            // Result clips can sit behind automatic dice until their stream has
            // finished. A failed PCM request/decoder must not silently skip that
            // narration: the same endpoint serves its completed WAV too.
            playWavStream(appendWavFormat(url), 1, end, started);
        };

        void (async () => {
            try {
                if (ac.state !== 'running' && ac.state !== 'closed') {
                    await ac.resume().catch(() => {});
                }
                if (stopped || current !== end) return;
                if (ac.state !== 'running') {
                    // Autoplay blocked AudioContext; fall back to the unlocked <audio> element.
                    fallback();
                    return;
                }

                const res = await fetch(url, { signal: abort.signal });
                if (stopped || current !== end) return;
                if (!res.ok || !res.body) {
                    fallback();
                    return;
                }

                const sampleRate = Number(res.headers.get('x-sample-rate')) || 24000;
                const channels = Math.max(1, Number(res.headers.get('x-channels')) || 1);
                const reader = res.body.getReader();
                let carry: Uint8Array | null = null;
                let nextTime = 0;
                let readerDone = false;

                try {
                    while (!stopped && current === end) {
                        const { done: eof, value } = await reader.read();
                        if (eof) break;
                        if (!value || value.byteLength === 0) continue;

                        const { channelsData, frames, remainder } = takePcm16Frames(value, carry, channels);
                        carry = remainder;
                        if (frames === 0) continue;

                        const buffer = ac.createBuffer(channels, frames, sampleRate);
                        for (let c = 0; c < channels; c++) {
                            buffer.getChannelData(c).set(channelsData[c]);
                        }
                        const src = ac.createBufferSource();
                        src.buffer = buffer;
                        src.connect(ac.destination);
                        const startAt = Math.max(ac.currentTime + 0.02, nextTime);
                        nextTime = startAt + buffer.duration;
                        active.add(src);
                        src.onended = () => {
                            active.delete(src);
                            try { src.disconnect(); } catch { /* ignore */ }
                            if (!stopped && readerDone && active.size === 0) end();
                        };
                        src.start(startAt);
                        if (!scheduledAny) started();
                        scheduledAny = true;
                    }
                } finally {
                    reader.releaseLock();
                }

                readerDone = true;
                if (!stopped && current === end) {
                    if (!scheduledAny) fallback();
                    else if (active.size === 0) end();
                }
            } catch (error) {
                if (!stopped && current === end) {
                    if (!scheduledAny) fallback();
                    else failClip(end, error);
                }
            }
        })();
    };

    return {
        play(url, done, speed, onPlaying) {
            stopCurrent();
            const rate = typeof speed === 'number' && Number.isFinite(speed)
                ? Math.max(0.5, Math.min(2.0, speed))
                : 1;
            const end = () => {
                if (current !== end) return;
                current = null;
                releaseSource();
                done();
            };
            current = end;
            const started = () => { if (current === end) onPlaying?.(); };
            if (isLiveAudioUrl(url)) {
                // Use Web Audio PCM streaming at 1.0x for instant playback; at custom
                // speeds fall back to progressive WAV on <audio> so pitch is preserved.
                if (Math.abs(rate - 1) < 0.005) {
                    playPcmStream(url, end, started);
                } else {
                    playWavStream(appendWavFormat(url), rate, end, started);
                }
                return;
            }
            playElement(url, rate, end, started);
        },
        stop() {
            stopCurrent();
        },
        unlock() {
            const a = el();
            if (!current) {
                // Re-prime an idle element without replaying its previous narration or
                // interrupting a live clip. Include a PCM frame so the WAV is playable.
                a.onended = null;
                a.onerror = null;
                a.onplaying = null;
                a.src = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
                a.play().catch(() => {});
            }
            const ac = ctx();
            if (ac && ac.state !== 'running' && ac.state !== 'closed') {
                ac.resume().catch(() => {});
            }
        },
    };
}
