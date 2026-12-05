import { useLayoutEffect, useState } from 'react';

/** Give each newly visible event its own spotlight, independent of narration. */
export function useEventHighlight(ready: boolean, eventKey?: string): boolean {
    const [recent, setRecent] = useState(false);
    useLayoutEffect(() => {
        if (!ready) return;
        setRecent(true);
        const timer = setTimeout(() => setRecent(false), 5_000);
        return () => clearTimeout(timer);
    }, [ready, eventKey]);
    return ready && recent;
}
