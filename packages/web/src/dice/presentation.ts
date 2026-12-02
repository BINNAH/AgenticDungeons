import { create } from 'zustand';
import type { DiceRoll } from './rolls';
import type { ThrowGesture } from './gesture';

export interface DicePresentation { id: number; roll: DiceRoll; gesture?: ThrowGesture }
export const useDiceTray = create<{ queue: DicePresentation[]; last: DicePresentation | null; minimized: boolean }>(() => ({ queue: [], last: null, minimized: false }));
const pending = new Map<number, { resolve: () => void; timer: ReturnType<typeof setTimeout> }>();
let serial = 0;

/** Release narration independently of the visible tray. No game actions are sent. */
function settleDice(id: number, retain: boolean): void {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    useDiceTray.setState(s => ({ queue: s.queue.filter(job => job.id !== id),
        last: retain ? s.queue.find(job => job.id === id) ?? s.last : s.last }));
    entry.resolve();
}

/** Keep the same presentation object mounted, including its landed 3D canvas. */
export function finishDice(id: number): void { settleDice(id, true); }

/** Expiring an old result must never dismiss a newer roll or release narration. */
export function dismissDice(id: number): void {
    useDiceTray.setState(s => s.last?.id === id ? { last: null } : s);
}

export function minimizeDice(minimized: boolean): void { useDiceTray.setState({ minimized }); }

export function presentDice(roll: DiceRoll, gesture?: ThrowGesture) {
    const id = ++serial;
    const done = new Promise<void>(resolve => {
        // A missing canvas or an unmounted view must never hold narration forever.
        pending.set(id, { resolve, timer: setTimeout(() => settleDice(id, false), 15_000) });
    });
    useDiceTray.setState(s => ({ queue: [...s.queue, { id, roll, gesture }], minimized: false }));
    return { done, cancel: () => settleDice(id, false) };
}

export function resetDice(): void {
    for (const id of [...pending.keys()]) settleDice(id, false);
    useDiceTray.setState({ last: null, minimized: false });
}

export function reducedDiceMotion(): boolean {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
