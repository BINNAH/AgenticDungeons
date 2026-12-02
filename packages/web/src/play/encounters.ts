import type { CombatEvent } from '../lib/types';
import type { Item } from './transcript';

export interface Encounter {
    kind: 'encounter';
    key: string;
    /** The combat tool item that closed this encounter (where the replay button attaches). */
    endToolKey: string;
    items: Item[];
    events: CombatEvent[];
    outcome: Extract<CombatEvent, { type: 'combat_end' }>;
}

/**
 * Completed encounters in the transcript, keyed to their closing combat tool item.
 * Setup before combat stays in chat; the closing DM narration belongs to the fight.
 * A missing opening (e.g. a session started mid-fight) still gets a replay from its recorded events.
 */
export function completedEncounters(items: Item[], animating: readonly string[] = []): Encounter[] {
    const result: Encounter[] = [];
    let start = -1;
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== 'tool' || item.isError) continue;
        const opening = item.events.some(e => e.type === 'combat_start');
        const combat = item.events.some(e => e.type !== 'text');
        // Never combine an unfinished older encounter with a new one.
        if (opening || (start === -1 && combat)) start = i;
        const outcome = item.events.find(e => e.type === 'combat_end');
        if (!outcome || start === -1) continue;
        let end = i + 1;
        while (end < items.length && items[end].kind === 'dm') end++;
        const entries = items.slice(start, end);
        // Don't offer a completed replay until every live roll finishes.
        if (!entries.some(entry => animating.includes(entry.key))) {
            result.push({
                kind: 'encounter',
                key: `encounter-${items[start].key}`,
                endToolKey: item.key,
                items: entries,
                events: entries.flatMap(entry => entry.kind === 'tool' ? entry.events : []),
                outcome,
            });
        }
        start = -1;
        i = end - 1;
    }
    return result;
}

/**
 * The latest combat tool belonging to an unfinished (or still-animating) battle,
 * so returning from the battlefield still offers a way back from chat.
 */
export function activeCombatToolKey(items: Item[], animating: readonly string[] = []): string | null {
    let active: string | null = null;
    for (const item of items) {
        if (item.kind !== 'tool' || item.isError) continue;
        if (!item.events.some(e => e.type !== 'text')) continue;
        if (item.events.some(e => e.type === 'combat_end') && !animating.includes(item.key)) {
            active = null;
        } else {
            active = item.key;
        }
    }
    return active;
}
