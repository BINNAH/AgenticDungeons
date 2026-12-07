import { create } from 'zustand';
import type { DiceRoll } from './rolls';
import type { ThrowGesture } from './gesture';
import type { PlayerRollPrompt, RecordedThrow } from '../lib/types';

/** Carry the ready layout through the server round trip without changing its copy or size. */
export interface DicePrompt {
    name: string;
    label: string;
    reason?: string;
    dice: string;
    check?: PlayerRollPrompt['check'];
    eyebrow: string;
    statusHint?: string;
    minimized: boolean;
}

export interface DicePresentation {
    id: number;
    roll: DiceRoll;
    gesture?: ThrowGesture;
    throw?: RecordedThrow;
    source?: 'initiative' | 'player';
    characterId?: string;
    toolCallId?: string;
    prompt?: DicePrompt;
}
export const useDiceTray = create<{ queue: DicePresentation[]; last: DicePresentation | null; minimized: boolean; handoffId: number | null; revealedRolls: string[] }>(
    () => ({ queue: [], last: null, minimized: false, handoffId: null, revealedRolls: [] }));
const pending = new Map<number, { resolve: () => void; timer: ReturnType<typeof setTimeout> }>();
let pendingThrow: { toolCallId: string; gesture?: ThrowGesture; prompt?: DicePrompt; throw?: RecordedThrow } | null = null;
let serial = 0;

/** Closing a pending roll only hides its modal; the transcript can reopen that same request. */
export const useRollPrompt = create<{ minimizedKey: string | null }>(() => ({ minimizedKey: null }));

export function minimizeRollPrompt(key: string, minimized: boolean): void {
    useRollPrompt.setState(s => minimized ? { minimizedKey: key } : s.minimizedKey === key ? { minimizedKey: null } : s);
    if (pendingThrow?.toolCallId === key && pendingThrow.prompt) {
        pendingThrow = { ...pendingThrow, prompt: { ...pendingThrow.prompt, minimized } };
    }
}

/** Key used to pair a player's initiative flick gesture with their engine result. */
export function initiativeThrowKey(initiativeId: string, characterId: string): string {
    return `initiative:${initiativeId}:${characterId}`;
}

/** Remember a player's swipe/drag so the engine's resulting 3D dice throw uses it. */
export function rememberThrow(toolCallId: string, gesture: ThrowGesture | undefined, prompt?: DicePrompt, recordedThrow?: RecordedThrow): void {
    pendingThrow = { toolCallId, gesture, prompt, throw: recordedThrow };
}

export function promptForTool(toolCallId: string): DicePrompt | undefined {
    return pendingThrow?.toolCallId === toolCallId ? pendingThrow.prompt : undefined;
}

/** Read the remembered swipe/drag for a matching tool call (StrictMode-safe until cleared). */
export function throwForTool(toolCallId: string | undefined): ThrowGesture | undefined {
    return toolCallId && pendingThrow?.toolCallId === toolCallId ? pendingThrow.gesture : undefined;
}

/** Read the full recorded throw (gesture + seed) for a matching tool call. */
export function recordedThrowForTool(toolCallId: string | undefined): RecordedThrow | undefined {
    return toolCallId && pendingThrow?.toolCallId === toolCallId ? pendingThrow.throw : undefined;
}

/** Clear the remembered swipe/drag once its tool call's roll finishes or is replaced. */
export function clearThrow(toolCallId?: string): void {
    if (!toolCallId || pendingThrow?.toolCallId === toolCallId) pendingThrow = null;
}

/** Complete the dice motion; narration separately waits for the retained tray to be dismissed. */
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

/** Reserve the final chat card's size before moving the settled tray into it. */
export function startDiceHandoff(id: number): void {
    useDiceTray.setState(s => s.last?.id === id && s.queue.length === 0 ? { handoffId: id } : s);
}

/** Expiring an old result must never dismiss a newer roll or release narration. */
export function dismissDice(id: number): void {
    useDiceTray.setState(s => s.last?.id === id ? { last: null, handoffId: null } : s);
}

export function minimizeDice(minimized: boolean): void { useDiceTray.setState({ minimized }); }

/** A mounted reader owns completion; the watchdog is only for missing/unmounted trays. */
export function mountDicePresentation(id: number): () => void {
    const entry = pending.get(id);
    if (entry) clearTimeout(entry.timer);
    return () => {
        const current = pending.get(id);
        if (current) current.timer = setTimeout(() => settleDice(id, false), 15_000);
    };
}

export function presentDice(
    roll: DiceRoll,
    gesture?: ThrowGesture,
    meta?: Pick<DicePresentation, 'source' | 'characterId' | 'toolCallId' | 'prompt' | 'throw'>,
) {
    const id = ++serial;
    const done = new Promise<void>(resolve => {
        // A missing canvas or an unmounted view must never hold narration forever.
        pending.set(id, { resolve, timer: setTimeout(() => settleDice(id, false), 15_000) });
    });
    useDiceTray.setState(s => ({ queue: [...s.queue, { id, roll, gesture, ...meta }], last: null, handoffId: null, minimized: meta?.prompt?.minimized ?? false }));
    return { done, cancel: () => settleDice(id, false) };
}

export function resetDice(): void {
    for (const id of [...pending.keys()]) settleDice(id, false);
    pendingThrow = null;
    useRollPrompt.setState({ minimizedKey: null });
    useDiceTray.setState({ last: null, minimized: false, handoffId: null, revealedRolls: [] });
}

export function reducedDiceMotion(): boolean {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
