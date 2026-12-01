import { create } from 'zustand';
import type { DiceRoll } from './rolls';

export interface DicePresentation { id: number; roll: DiceRoll }
export const useDiceTray = create<{ queue: DicePresentation[] }>(() => ({ queue: [] }));
const pending = new Map<number, { resolve: () => void; timer: ReturnType<typeof setTimeout> }>();
let serial = 0;

/** Canceling/finishing only releases presentation; it never sends a game action. */
export function finishDice(id: number): void {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    useDiceTray.setState(s => ({ queue: s.queue.filter(job => job.id !== id) }));
    entry.resolve();
}

export function presentDice(roll: DiceRoll) {
    const id = ++serial;
    const done = new Promise<void>(resolve => {
        // A missing canvas or an unmounted view must never hold narration forever.
        pending.set(id, { resolve, timer: setTimeout(() => finishDice(id), 15_000) });
    });
    useDiceTray.setState(s => ({ queue: [...s.queue, { id, roll }] }));
    return { done, cancel: () => finishDice(id) };
}

export function resetDice(): void {
    for (const id of [...pending.keys()]) finishDice(id);
}

export function reducedDiceMotion(): boolean {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
