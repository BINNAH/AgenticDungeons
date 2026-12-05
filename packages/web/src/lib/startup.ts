import { api } from './api';
import type { ServerStatus } from './types';

/** One request at a time, including during long starts and brief server outages. */
export function watchStartup(onStatus: (status: ServerStatus) => void, onError: (message: string) => void): () => void {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
        try {
            const status = await api.status(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
            if (controller.signal.aborted) return;
            onStatus(status);
            // Older/embedded hosts without startup work are ready immediately.
            if (!status.startup || status.startup.ready) return;
        } catch {
            if (controller.signal.aborted) return;
            onError('Waiting for the game server to respond. Reconnecting automatically…');
        }
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 1000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
}
