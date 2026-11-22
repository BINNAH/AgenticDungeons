/**
 * Plays the DM's narration clips (`tts` messages) in order.
 *
 * Clips are synthesized one sentence at a time and can arrive out of order
 * or not at all (a failed sentence is skipped by the server), so they are
 * buffered by `index` and played in sequence. If the next clip is missing
 * while later ones are waiting, it's skipped after a short wait instead of
 * stalling the queue. `reset()` on each `dm_start` drops the previous turn.
 */

export interface ClipPlayer {
    /** Play a clip; call `done` when it ends or fails. */
    play(url: string, done: () => void): void;
    stop(): void;
}

export interface NarrationOptions {
    player: ClipPlayer;
    /** How long to wait for a missing clip before skipping it. */
    gapMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (t: unknown) => void;
}

export class Narration {
    private expected = 0;
    private waiting = new Map<number, string>();
    private playing = false;
    private gapTimer: unknown = null;
    private generation = 0;
    enabled = true;

    constructor(private readonly opts: NarrationOptions) {}

    get isPlaying(): boolean {
        return this.playing;
    }

    /** A new DM turn: stop what's playing and forget queued clips. */
    reset(): void {
        this.generation++;
        this.expected = 0;
        this.waiting.clear();
        this.clearGap();
        if (this.playing) this.opts.player.stop();
        this.playing = false;
    }

    push(index: number, url: string): void {
        if (!this.enabled || index < this.expected) return;
        this.waiting.set(index, url);
        this.pump();
    }

    private pump(): void {
        if (this.playing) return;
        const url = this.waiting.get(this.expected);
        if (url === undefined) {
            if (this.waiting.size > 0) this.armGap();
            return;
        }
        this.clearGap();
        this.waiting.delete(this.expected);
        this.expected++;
        this.playing = true;
        const gen = this.generation;
        this.opts.player.play(url, () => {
            if (gen !== this.generation) return; // finished after a reset
            this.playing = false;
            this.pump();
        });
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

/**
 * Browser playback through one reused <audio> element. Phones only let a
 * page play sound after a tap, and iOS ties that permission to the element,
 * so `unlock()` plays silence on the first tap and every clip reuses it.
 */
export function createBrowserPlayer(): ClipPlayer & { unlock(): void } {
    let audio: HTMLAudioElement | null = null;
    const el = () => (audio ??= new Audio());
    let finish: (() => void) | null = null;
    const end = () => {
        const f = finish;
        finish = null;
        f?.();
    };
    return {
        play(url, done) {
            const a = el();
            finish = done;
            a.onended = end;
            a.onerror = end;
            a.src = url;
            a.play().catch(end);
        },
        stop() {
            finish = null;
            const a = el();
            a.pause();
            a.onended = null;
            a.onerror = null;
        },
        unlock() {
            const a = el();
            if (a.src) return;
            // A tiny silent WAV.
            a.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
            a.play().catch(() => {});
        },
    };
}
