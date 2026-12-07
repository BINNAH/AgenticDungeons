/**
 * Structured combat events.
 *
 * Actions that resolve combat collect these so a UI can animate dice, damage,
 * and turn order. They are returned two ways:
 *   - in `ActionResult.details.events` (structured, for hosts), and
 *   - encoded into the result text behind COMBAT_EVENTS_MARKER, which is the
 *     format the original app stored in conversation history.
 */

import type { DiceAppearance } from './dice-appearance';
import type { GridCoord, GridLandmark, GridTheme } from './types';

export interface GridInitToken {
    id: string;
    name: string;
    side: 'pc' | 'ally' | 'npc';
    x: number;
    y: number;
    speed: number;
}

export type AoeShape = 'cone' | 'sphere' | 'cube' | 'line' | 'cylinder';

export type CombatEvent = (
    | { type: 'combat_start'; round: number }
    | { type: 'grid_init'; width: number; height: number; rows: string[]; theme: GridTheme; background?: string; landmarks: GridLandmark[]; tokens: GridInitToken[] }
    | { type: 'move'; combatantId: string; name: string; path: GridCoord[]; costFt: number; remainingFt: number; teleport?: boolean }
    | { type: 'aoe'; caster: string; spell: string; shape: AoeShape; sizeFt: number; origin: GridCoord; targetPoint?: GridCoord; tiles: GridCoord[] }
    | { type: 'initiative'; entries: InitiativeEntry[] }
    | { type: 'attack'; attacker: string; target: string; roll: number; modifier: number; total: number; ac: number; hit: boolean; crit?: boolean; fumble?: boolean; spell?: string; ranged?: boolean; opportunity?: boolean; cover?: 'half' | 'three_quarters'; rolls?: number[]; rollMode?: 'normal' | 'advantage' | 'disadvantage' }
    | { type: 'damage'; attacker: string; target: string; amount: number; formula: string; hp: number; hp_max: number; killed?: boolean; subRolls?: SubRoll[]; spell?: string }
    | { type: 'heal'; caster: string; target: string; amount: number; formula: string; hp: number; hp_max: number }
    | { type: 'miss'; attacker: string; target: string }
    | { type: 'round'; number: number }
    | { type: 'turn_prompt'; name: string; characterType: 'pc' | 'npc' | 'ally' }
    | { type: 'combat_end'; reason: 'victory' | 'tpk'; xp_total?: number; xp_each?: number; survivors?: number }
    | { type: 'party_status'; members: { name: string; hp: number; hp_max: number; ac: number }[] }
    | { type: 'enemy_status'; enemies: { name: string; hp: number; hp_max: number; ac: number }[] }
    | { type: 'save'; target: string; ability: string; dc: number; roll: number; modifier: number; total: number; saved: boolean; rolls?: number[]; rollMode?: 'normal' | 'advantage' | 'disadvantage' }
    | { type: 'death_save'; characterId: string; name: string; roll?: number; result: 'success' | 'fail' | 'nat_1_fail' | 'nat_20_revive'; successes?: number; failures?: number }
    | { type: 'dying_start'; characterId: string; name: string }
    | { type: 'dying_end'; characterId: string; name: string; reason: 'healed' | 'nat_20' }
    | { type: 'dying_stable'; characterId: string; name: string }
    | { type: 'character_died'; characterId: string; name: string; reason?: 'massive_damage' }
    | { type: 'ally_speech'; characterId: string; name: string; text: string; tone?: string }
    | { type: 'text'; content: string }
) & {
    /** Host-supplied cosmetics captured with the roll, never a rules input. */ diceAppearance?: DiceAppearance;
    /** Matches an immediately published player roll so live playback does not repeat it. */ playerRollId?: string;
};

export interface SubRoll {
    natural: number;
    modifier: number;
    total: number;
    formula: string;
}

export interface InitiativeEntry {
    diceAppearance?: DiceAppearance;
    name: string;
    characterType: 'pc' | 'npc' | 'ally';
    roll: number;
    modifier: number;
    total: number;
}

/** The host may wait for players to click; dice and modifiers still belong to the engine. */
export interface InitiativeRequest {
    participants: { id: string; name: string; characterType: InitiativeEntry['characterType']; modifier: number }[];
    opening: CombatEvent[];
    /** Rolls once per participant. Repeated calls return the same authoritative result. */
    roll(characterId: string): InitiativeEntry;
}

export interface CombatEventPayload {
    combatEvents: CombatEvent[];
    summary: string; // Plain text fallback
}

/** Prefix marker for detecting combat event JSON in tool results */
export const COMBAT_EVENTS_MARKER = '<!--COMBAT_EVENTS-->';

/** Encode combat events for tool result output */
export function encodeCombatEvents(events: CombatEvent[], summary: string): string {
    const payload: CombatEventPayload = { combatEvents: events, summary };
    return COMBAT_EVENTS_MARKER + JSON.stringify(payload);
}

/** Try to decode combat events from a tool result string. Returns null if not combat events. */
export function decodeCombatEvents(text: string): CombatEventPayload | null {
    if (!text.startsWith(COMBAT_EVENTS_MARKER)) return null;
    try {
        return JSON.parse(text.slice(COMBAT_EVENTS_MARKER.length));
    } catch {
        return null;
    }
}

/** Collects events and narration lines while an action resolves. */
export class CombatEventCollector {
    events: CombatEvent[] = [];
    textLines: string[] = [];

    add(event: CombatEvent): void {
        this.events.push(event);
    }

    text(line: string): void {
        this.textLines.push(line);
        this.events.push({ type: 'text', content: line });
    }

    /** Add another collector's events and lines after this one's: consequences after their cause. */
    append(other: CombatEventCollector): void {
        this.events.push(...other.events);
        this.textLines.push(...other.textLines);
    }

    /** True if there are real combat events (not just text messages like errors). */
    hasCombatEvents(): boolean {
        return this.events.some(e => e.type !== 'text');
    }

    encode(): string {
        // Only use the combat marker when there are real combat events. Plain
        // text errors (e.g. "Target not found") must stay readable — a renderer
        // that ignores text-only events would otherwise hide them.
        if (!this.hasCombatEvents()) {
            return this.textLines.join('\n');
        }
        return encodeCombatEvents(this.events, this.textLines.join('\n'));
    }
}
