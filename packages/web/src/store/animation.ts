/**
 * Combat event batches play one at a time on the persistent battlefield.
 * While a batch is playing, everything after it in the transcript waits, so the DM's
 * narration ("the goblin falls!") doesn't spoil the dice.
 */
import { create } from 'zustand';
import { resetDice } from '../dice/presentation';

const finished = new Set<string>();
const safety = new Map<string, ReturnType<typeof setTimeout>>();

/** A card can't hold the chat forever (e.g. a stuck tab): give up after this long. */
const MAX_HOLD_MS = 120_000;

export const useAnimations = create<{ queue: string[] }>(() => ({ queue: [] }));

export function enqueueAnimation(key: string): void {
    const { queue } = useAnimations.getState();
    if (finished.has(key) || queue.includes(key)) return;
    useAnimations.setState({ queue: [...queue, key] });
    safety.set(key, setTimeout(() => finishAnimation(key), MAX_HOLD_MS));
}

export function finishAnimation(key: string): void {
    finished.add(key);
    clearTimeout(safety.get(key));
    safety.delete(key);
    const { queue } = useAnimations.getState();
    if (queue.includes(key)) useAnimations.setState({ queue: queue.filter(k => k !== key) });
}

/** Drop everything queued (the transcript was reloaded). */
export function resetAnimations(): void {
    resetDice();
    for (const key of useAnimations.getState().queue) finishAnimation(key);
}
