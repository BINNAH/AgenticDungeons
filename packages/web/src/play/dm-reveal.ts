import type { ActiveSpeech } from '../audio/narration';
import type { Item } from './transcript';

/** Only the current live turn is paced; saved history and replays stay readable. */
export interface DmReveal {
    from: number;
    key: string | null;
    speech: ActiveSpeech | null;
    /** Tools whose preceding narration is still being synthesized or played. */
    pendingTools?: string[];
    /** Last tool reached by narration; earlier text stays fully visible, even if voice failed. */
    throughTool?: string;
}

/** Character roll cards wait for their spoken setup; combat animation owners remain mounted. */
export function revealDmItems(items: Item[], reveal: DmReveal | null, animating: readonly string[] = []): Item[] {
    if (!reveal) return items;
    const through = Math.max(items.findIndex(item => item.key === reveal.key), items.findIndex(item => item.key === reveal.throughTool));
    return items.filter((item, index) => {
        if (item.kind === 'tool' && index > through && reveal.pendingTools?.includes(item.key)
            && (item.name === 'skill_check' || item.name === 'saving_throw' || !animating.includes(item.key))) return false;
        return item.kind !== 'dm' || index < reveal.from || index <= through;
    });
}
