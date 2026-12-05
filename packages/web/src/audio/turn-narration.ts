import type { NarrationClip } from '../lib/types';
import { Narration } from './narration';

interface DmClip { index: number; url: string | null; key: string | null; speed?: number; text?: string; speaker?: string }
interface Run {
    id: string;
    ticket: number;
    request: AbortController;
    pending: boolean;
    offset: number;
    dm: DmClip[];
    suffix?: { afterDmClips: number; read: PlayerPreface };
    finishPrefix: () => void;
}
export interface PlayerPreface {
    key: string;
    read(onClip: (clip: NarrationClip) => void, signal: AbortSignal): Promise<void>;
}

/** One playback queue: synthesize player audio on demand while the DM thinks.
 * DM clips wait until the prefix has finished arriving, so the ordinary missing
 * clip timeout cannot skip a slow player's voice. Turn IDs reject stale audio.
 */
export class TurnNarration {
    private run: Run | null = null;
    constructor(private readonly narration: Narration, private readonly onReady?: (playerKeys: readonly string[]) => void) {}

    get turnId(): string | null { return this.run?.id ?? null; }
    get pending(): boolean { return !!this.run?.pending || !!this.run?.dm.length; }

    start(id: string, prefix?: PlayerPreface | PlayerPreface[], from = 0): void {
        const prefixes = prefix ? (Array.isArray(prefix) ? prefix : [prefix]) : [];
        const request = new AbortController();
        const ticket = this.narration.start({ from, onCancel: () => request.abort() });
        const run: Run = { id, ticket, request, pending: prefixes.length > 0, offset: 0, dm: [], finishPrefix: () => {} };
        this.run = run;
        if (!prefixes.length) return;
        let timer: ReturnType<typeof setTimeout>;
        const finish = () => {
            clearTimeout(timer);
            if (!run.pending) return;
            run.pending = false;
            if (!request.signal.aborted) {
                for (const clip of run.dm) this.push(run, clip);
                if (run.suffix) {
                    const { afterDmClips, read } = run.suffix;
                    run.suffix = undefined;
                    this.startSuffix(run, afterDmClips, read);
                }
            }
            run.dm = [];
            this.onReady?.(prefixes.map(prefix => prefix.key));
        };
        run.finishPrefix = finish;
        const timeout = () => { finish(); request.abort(); };
        timer = setTimeout(timeout, 20_000);
        void Promise.resolve().then(async () => {
            // An addressed ally may reply before the DM starts. Read both the
            // human and ally, keeping each message's key and one shared clip order.
            for (const prefix of prefixes) {
                if (!run.pending || request.signal.aborted || this.run !== run) break;
                clearTimeout(timer);
                timer = setTimeout(timeout, 20_000);
                let reading = true;
                try {
                    await prefix.read(clip => {
                        if (!reading || !run.pending || request.signal.aborted || this.run !== run) return;
                        clearTimeout(timer);
                        timer = setTimeout(timeout, 20_000);
                        // Compact successful clips, including after a provider failure.
                        this.narration.push(ticket, run.offset++, clip.url, prefix.key, clip.speed, clip);
                    }, request.signal);
                } catch { /* A failed voice must not skip the following speaker. */ }
                finally { reading = false; }
            }
        }).finally(finish);
        request.signal.addEventListener('abort', finish, { once: true });
    }

    /** Queue a post-DM follow-up voice (e.g. proactive AI ally chime-in) right after `afterDmClips` DM clips finish. */
    append(id: string, afterDmClips: number, suffix: PlayerPreface): void {
        const run = this.run;
        if (!run || run.id !== id || run.request.signal.aborted) {
            this.onReady?.([suffix.key]);
            return;
        }
        if (run.pending) {
            run.suffix = { afterDmClips, read: suffix };
            return;
        }
        this.startSuffix(run, afterDmClips, suffix);
    }

    private startSuffix(run: Run, afterDmClips: number, suffix: PlayerPreface): void {
        let index = 0;
        void Promise.resolve().then(() => suffix.read(clip => {
            if (run.request.signal.aborted || this.run !== run) return;
            this.narration.push(run.ticket, run.offset + afterDmClips + index++, clip.url, suffix.key, clip.speed, clip);
        }, run.request.signal)).catch(() => {}).finally(() => this.onReady?.([suffix.key]));
    }

    accept(id: string, clip: DmClip): void {
        const run = this.run;
        if (!run || run.id !== id) return;
        if (run.pending) run.dm.push(clip);
        else this.push(run, clip);
    }

    cancelPlayer(): void {
        this.run?.finishPrefix();
        this.run?.request.abort();
    }

    muteDm(): void {
        if (this.run) this.run.dm = this.run.dm.map(clip => ({ ...clip, url: null }));
    }

    reset(): void {
        this.run?.request.abort();
        this.run = null;
    }

    private push(run: Run, clip: DmClip): void {
        if (clip.url === null) this.narration.skip(run.ticket, run.offset + clip.index);
        else this.narration.push(run.ticket, run.offset + clip.index, clip.url, clip.key, clip.speed,
            clip.text ? { text: clip.text, speaker: clip.speaker } : undefined);
    }
}
