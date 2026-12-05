import { DEFAULT_DICE_APPEARANCE } from '@agentic-dungeons/engine/dice-appearance';
import type { DiceRoll } from './rolls';

// Transcript virtualization can remount cards. Keep a bounded set of actual 3D
// result frames so revisiting them neither replays a throw nor holds GPU contexts.
const snapshots = new Map<string, string>();

export function diceSnapshotKey(roll: DiceRoll): string {
    const { color, background } = roll.appearance ?? DEFAULT_DICE_APPEARANCE;
    return `${color}:${background}:${roll.values.join(',')}:${(roll.sides ?? roll.values.map(() => 20)).join(',')}:${(roll.keptIndices ?? [roll.kept]).join(',')}`;
}

export function diceSnapshot(roll: DiceRoll): string | undefined {
    return snapshots.get(diceSnapshotKey(roll));
}

export function rememberDiceSnapshot(roll: DiceRoll, image: string): void {
    const key = diceSnapshotKey(roll);
    snapshots.delete(key);
    snapshots.set(key, image);
    if (snapshots.size > 48) snapshots.delete(snapshots.keys().next().value!);
}
