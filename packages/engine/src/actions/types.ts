/**
 * Game actions — the tools the AI Dungeon Master calls.
 *
 * An action is host-agnostic: a name, a description, a TypeBox parameter
 * schema (which is plain JSON Schema), and an `execute(ctx, params)`. Hosts
 * adapt actions to their tool format: an agent framework's tool, an MCP tool,
 * or a direct function call. The result shape (`content` text blocks) matches
 * both agent tool results and MCP tool results.
 *
 * Everything an action needs from the host arrives in `ActionContext`. There
 * is no hidden global state.
 */
import type { Static, TSchema } from '@sinclair/typebox';
import type { GameDB } from '../db';
import type { NpcBrain } from '../npc/brain';
import type { CombatEvent } from '../events';
import { CombatEventCollector } from '../events';

/** Limits the party to one location change per DM turn. */
export interface MoveGate {
    /** True if the party already completed a move this turn. */
    hasMovedThisTurn(): boolean;
    /** Called after a successful move to mark the turn as used. */
    markMovedThisTurn(): void;
}

export interface ActionContext {
    db: GameDB;
    /** The campaign being played. Actions refuse to run without one. */
    campaignId: string | null;
    /**
     * Name of the character whose player sent the latest message. `unit_action`
     * refuses to act for any other player character, so the DM can't play for
     * people. The HOST sets this from who actually spoke; it must never come
     * from model output. Null/undefined disables the check (e.g. solo play).
     */
    actingCharacter?: string | null;
    /** Decides enemy and ally turns. Without one, NPCs use the built-in fallback attack. */
    npcBrain?: NpcBrain;
    /** Optional one-move-per-turn limit for `move_to`. */
    moveGate?: MoveGate;
    /** Called whenever a character's sheet changes (HP, inventory, slots). */
    onCharacterUpdated?: (characterId: string) => void;
}

export interface ActionResult {
    content: { type: 'text'; text: string }[];
    details: {
        /** Structured combat events, when the action resolved combat. */
        events?: CombatEvent[];
        [key: string]: unknown;
    };
}

export interface GameAction<P extends TSchema = TSchema> {
    name: string;
    label: string;
    description: string;
    parameters: P;
    execute(ctx: ActionContext, params: Static<P>): Promise<ActionResult>;
}

/** Define an action with its parameter types inferred from the schema. */
export function defineAction<P extends TSchema>(action: GameAction<P>): GameAction<P> {
    return action;
}

/** A plain text result. */
export function textResult(text: string, details: Record<string, unknown> = {}): ActionResult {
    return { content: [{ type: 'text', text }], details };
}

/**
 * A result built from a combat event collector. The text keeps the encoded
 * event format; `details.events` carries the same events structurally.
 */
export function collectorResult(collector: CombatEventCollector, prefix?: string): ActionResult {
    const encoded = collector.encode();
    const text = prefix ? `${prefix}\n\n${encoded}` : encoded;
    return {
        content: [{ type: 'text', text }],
        details: collector.hasCombatEvents() ? { events: collector.events } : {},
    };
}

export const NO_CAMPAIGN = textResult('No active campaign. Start or resume a campaign first.');
