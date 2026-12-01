import type { CombatEvent } from '../lib/types';
import type { Item } from './transcript';

export interface Encounter {
    kind: 'encounter';
    key: string;
    items: Item[];
    events: CombatEvent[];
    outcome: Extract<CombatEvent, { type: 'combat_end' }>;
}

export type ChatItem = Item | Encounter;

/**
 * Fold completed encounters without changing the saved transcript or narration keys.
 * Setup before combat stays in chat; the closing DM narration belongs to the fight.
 * The next player message or tool starts ordinary chat again. A missing opening
 * (e.g. a session started mid-fight) still gets a replay from its recorded events.
 */
export function groupEncounters(items: Item[], animating: readonly string[] = []): ChatItem[] {
    const result: ChatItem[] = [];
    let emitted = 0;
    let start = -1;
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== 'tool') continue;
        const opening = item.events.some(e => e.type === 'combat_start');
        const combat = item.events.some(e => e.type !== 'text');
        // Never combine an unfinished older encounter with a new one.
        if (opening || (start === -1 && combat)) start = i;
        const outcome = item.events.find(e => e.type === 'combat_end');
        if (!outcome || start === -1) continue;
        let end = i + 1;
        while (end < items.length && items[end].kind === 'dm') end++;
        const entries = items.slice(start, end);
        // The live battlefield still owns this encounter until every roll finishes.
        if (!entries.some(entry => animating.includes(entry.key))) {
            result.push(...items.slice(emitted, start), {
                kind: 'encounter', key: `encounter-${items[start].key}`, items: entries,
                events: entries.flatMap(entry => entry.kind === 'tool' ? entry.events : []), outcome,
            });
            emitted = end;
        }
        start = -1;
        i = end - 1;
    }
    result.push(...items.slice(emitted));
    return result;
}
