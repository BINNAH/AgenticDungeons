import { IconSkipForward, IconStop } from '../components/icons';
import { useNarration, usePlay } from '../store/play';

/** One control for live narration and replays, including audio still loading. */
export function NarrationControl() {
    const revealing = usePlay(s => !!s.dmReveal || s.allyReveal.length > 0);
    const active = useNarration(s => s.key !== null || s.playing);
    const stop = usePlay(s => s.stopNarration);
    if (!revealing && !active) return null;
    const label = revealing ? 'Skip narration and show all' : 'Stop reading';
    return (
        <button type="button" onClick={stop} aria-label={label} title={label}
            className="group relative w-11 h-11 shrink-0 rounded-xl flex items-center justify-center text-dim hover:text-ink hover:bg-surface2 transition-colors touch-manipulation focus-visible:outline-2 focus-visible:outline-accent">
            {revealing ? <IconSkipForward size={20} /> : <IconStop size={18} />}
            <span aria-hidden="true"
                className="pointer-events-none invisible absolute bottom-full right-0 z-20 mb-2 w-max max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-raised px-3 py-2 text-xs font-medium text-ink shadow-lg opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100 motion-reduce:transition-none">
                {label}
            </span>
        </button>
    );
}
