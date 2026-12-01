import { useState } from 'react';

const loadedBackgrounds = new Set<string>();

/** Decorative only: a missing or failed image leaves the normal battlefield intact. */
export function ArenaBackdrop({ url }: { url: string }) {
    // CombatEvents remounts for each action; already-seen scenery must not flash or fade again.
    const [loaded, setLoaded] = useState(() => loadedBackgrounds.has(url));
    return <div className={`battle-backdrop${loaded ? ' is-loaded' : ''}`} aria-hidden="true">
        <img src={url} alt="" draggable={false} decoding="async"
            onLoad={() => { loadedBackgrounds.add(url); setLoaded(true); }}
            onError={() => { loadedBackgrounds.delete(url); setLoaded(false); }} />
    </div>;
}
