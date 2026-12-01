import type { ArenaBackground } from '../lib/types';
import type { Item } from './transcript';

/** Late REST snapshots must not replace a finished image with a pending one. */
export function withArenaBackgrounds(current: Record<string, ArenaBackground>, incoming: ArenaBackground[]): Record<string, ArenaBackground> {
    const next = { ...current };
    for (const background of incoming) {
        const previous = next[background.toolCallId];
        if (background.status === 'pending' && previous && previous.status !== 'pending') continue;
        next[background.toolCallId] = background;
    }
    return next;
}

/** Select the opening belonging to this playback cursor, never a later fight or today's location. */
export function encounterBackground(items: Item[], backgrounds: Record<string, ArenaBackground>, throughKey?: string): string | null {
    let opening: string | undefined;
    for (const item of items) {
        if (item.kind === 'tool' && item.events.some(e => e.type === 'combat_start')) opening = item.key;
        if (item.key === throughKey) break;
    }
    const background = opening ? backgrounds[opening] : undefined;
    return background?.status === 'ready' ? background.url : null;
}
