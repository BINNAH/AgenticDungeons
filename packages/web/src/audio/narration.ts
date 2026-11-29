/**
 * Plays the DM's narration clips in order: a live DM turn (`tts` messages),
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
    /** Play a clip at optional `speed` multiplier (default 1.0); call `done` when it ends or fails. */
    play(url: string, done: () => void, speed?: number): void;
    stop(): void;
}

export interface NarrationState {
    /** The DM message being voiced, or about to be (a replay that's loading). */
    key: string | null;
    /** Sound is coming out right now. */
    playing: boolean;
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
    url: string;
    key: string | null;
    speed?: number;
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
    private last: NarrationState = { key: null, playing: false };
    private suppressed = false;

    constructor(private readonly opts: NarrationOptions) {}

    get state(): NarrationState {
        return { key: this.key, playing: this.playing };
    }

    /** Nothing playing, queued, or loading. */
    get idle(): boolean {
        return !this.playing && this.waiting.size === 0 && this.key === null;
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
    push(ticket: number, index: number, url: string, key: string | null, speed?: number): void {
        if (this.suppressed || ticket !== this.ticket || index < this.expected) return;
        this.waiting.set(index, { url, key, speed });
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
        this.clearGap();
        this.waiting.clear();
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
        if (this.opts.held?.(clip.key)) {
            if (!this.replay) this.key = null;
            this.notify();
            return;
        }
        this.waiting.delete(this.expected);
        this.expected++;
        this.playing = true;
        this.key = clip.key;
        this.notify();
        const ticket = this.ticket;
        this.opts.player.play(clip.url, () => {
            if (ticket !== this.ticket) return; // finished after a stop or a restart
            this.playing = false;
            this.pump();
        }, clip.speed);
    }

    private notify(): void {
        const { key, playing } = this;
        if (key === this.last.key && playing === this.last.playing) return;
        this.last = { key, playing };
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

/**
 * Browser playback through one reused <audio> element. Phones only let a
 * page play sound after a tap, and iOS ties that permission to the element,
 * so `unlock()` plays silence on the first tap and every clip reuses it.
 */
export function createBrowserPlayer(): ClipPlayer & { unlock(): void } {
    let audio: HTMLAudioElement | null = null;
    const el = () => (audio ??= new Audio());
    /** Ends the clip playing now. A clip that was cut off can still reject its play() later; that must not end the next one. */
    let current: (() => void) | null = null;
    return {
        play(url, done, speed) {
            const a = el();
            const rate = typeof speed === 'number' && Number.isFinite(speed)
                ? Math.max(0.5, Math.min(2.0, speed))
                : 1;
            const end = () => {
                if (current !== end) return;
                current = null;
                done();
            };
            current = end;
            a.onended = end;
            a.onerror = end;
            a.defaultPlaybackRate = rate;
            a.src = url;
            a.playbackRate = rate;
            a.play().catch(end);
        },
        stop() {
            current = null;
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
