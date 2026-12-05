import { IconChevronRight, IconVolume } from '../components/icons';
import { useNarration, usePlay } from '../store/play';

/** Always reachable above the composer, even when the reader has scrolled up. */
export function NarrationControl() {
    const revealing = usePlay(s => !!s.dmReveal);
    const stop = usePlay(s => s.stopNarration);
    const playing = useNarration(s => !!s.speech);
    if (!revealing) return null;
    return (
        <div className="shrink-0 border-t border-line/60 bg-surface px-3 sm:px-5 py-2 flex items-center justify-between gap-3 text-xs">
            <span className="flex items-center gap-2 text-dim" role="status">
                <IconVolume size={14} /> {playing ? 'Following narration…' : 'Waiting for narration…'}
            </span>
            <button type="button" onClick={stop} title="Stop narration and reveal the full response"
                className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-ink bg-surface2 hover:bg-raised focus-visible:outline-2 focus-visible:outline-accent">
                Skip · Show all <IconChevronRight size={14} />
            </button>
        </div>
    );
}
