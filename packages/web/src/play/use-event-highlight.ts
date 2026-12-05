import { useLayoutEffect, useState } from 'react';

/** Give each newly visible event its own spotlight, independent of narration. */
export function useEventHighlight(ready: boolean, eventKey?: string, held = false): boolean {
    const [recent, setRecent] = useState(false);
    useLayoutEffect(() => {
        if (!ready) return;
        setRecent(true);
        // Rolling announcements stay lit; the full reading window starts on completion.
        if (held) return;
        const timer = setTimeout(() => setRecent(false), 5_000);
        return () => clearTimeout(timer);
    }, [ready, eventKey, held]);
    return ready && recent;
}
