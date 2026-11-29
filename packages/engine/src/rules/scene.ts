/**
 * What's at the party's current scene beyond the template: items lying on the
 * ground and the DM's scene notes. Shared by the actions that change them and
 * by the <game-state> note, so the DM sees exactly what the tools track.
 */
import type { CampaignLocation, LocationLoot } from '../campaigns';
import type { GameState, GroundItem, SceneNote } from '../types';

/** The scene key for campaigns without a map (and before the first move_to). */
export const NO_LOCATION = 'here';

/** Where the party is, as a key for ground items and scene notes. */
export function sceneKey(state: GameState): string {
    return state.currentLocationId ?? NO_LOCATION;
}

export interface LootHere {
    /** The template's loot for this location that hasn't been taken, with its index in `location.loot`. */
    placed: { loot: LocationLoot; idx: number }[];
    /** Items dropped or left here. */
    ground: GroundItem[];
}

/** Everything that can be picked up at a scene. */
export function lootAt(state: GameState, location: CampaignLocation | undefined, key = location?.id ?? sceneKey(state)): LootHere {
    const taken = new Set(location ? (state.takenLoot?.[location.id] ?? []) : []);
    return {
        placed: (location?.loot ?? []).map((loot, idx) => ({ loot, idx })).filter(e => !taken.has(e.idx)),
        ground: state.groundItems?.[key] ?? [],
    };
}

/** "Longsword (in the blackberry bushes)", "Arrow ×20", "50gp (on Elder Maren)". */
export function formatGroundItem(item: GroundItem): string {
    if (item.type === 'gold') {
        return `${item.quantity}gp${item.where ? ` (${item.where})` : ''}`;
    }
    const qty = item.quantity > 1 ? ` ×${item.quantity}` : '';
    return `${item.name}${qty}${item.where ? ` (${item.where})` : ''}`;
}

/** Put an item on the ground at a scene, stacking with the same item left in the same spot. */
export function addGroundItem(state: GameState, key: string, item: GroundItem): void {
    const here = [...(state.groundItems?.[key] ?? [])];
    const same = here.findIndex(g => g.index === item.index && (g.where ?? '') === (item.where ?? ''));
    if (same >= 0) here[same] = { ...here[same], quantity: here[same].quantity + item.quantity };
    else here.push(item);
    state.groundItems = { ...state.groundItems, [key]: here };
}

/** Take a whole stack off the ground. */
export function removeGroundItem(state: GameState, key: string, item: GroundItem): void {
    const here = (state.groundItems?.[key] ?? []).filter(g => g !== item);
    const { [key]: _old, ...rest } = state.groundItems ?? {};
    state.groundItems = here.length ? { ...rest, [key]: here } : rest;
}

/** The notes that apply at a scene: its own, and the ones true everywhere. */
export function notesAt(state: GameState, key: string): { here: SceneNote[]; everywhere: SceneNote[] } {
    const notes = state.notes ?? [];
    return {
        here: notes.filter(n => n.scene === key),
        everywhere: notes.filter(n => n.scene === undefined),
    };
}

/** "#3 The east door is barred." */
export function formatNotes(notes: SceneNote[]): string {
    return notes.map(n => `#${n.id} ${n.text}`).join(' ');
}
