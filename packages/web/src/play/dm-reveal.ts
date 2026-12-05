import type { ActiveSpeech } from '../audio/narration';
import type { Item } from './transcript';

/** Only the current live turn is paced; saved history and replays stay readable. */
export interface DmReveal {
    from: number;
    key: string | null;
    speech: ActiveSpeech | null;
}

/** Tools remain available, especially rolls that need the player to continue. */
export function revealDmItems(items: Item[], reveal: DmReveal | null): Item[] {
    if (!reveal) return items;
    const through = items.findIndex(item => item.key === reveal.key);
    return items.filter((item, index) => item.kind !== 'dm' || index < reveal.from || index <= through);
}
