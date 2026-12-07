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
import type { CombatEvent, InitiativeRequest } from '../events';
import { CombatEventCollector } from '../events';
import type { PlayerRollHost } from '../player-roll';
import type { PublicVoteHost, PublicVoteResult } from '../public-vote';

/**
 * The DM's allowance for responding to one player message.
 *
 * The host creates a fresh PlayerTurn for every player message, from who
 * actually sent it (never from model output), and passes it in ActionContext
 * for that whole DM turn. It is never saved. Rules it enforces:
 *
 * - Actions that commit a character (attack, cast, drink, equip, give, talk,
 *   ...) only work for characters the speaker controls.
 * - In combat, at most one turn-consuming action per message, and only on
 *   that character's initiative turn. A declared attack or spell can follow
 *   initiative in the same message if that character goes first; otherwise
 *   the player chooses again after seeing what happened.
 * - At most one location change per message.
 *
 * A host that can't see message boundaries (MCP) makes a fresh PlayerTurn per
 * tool call instead: that keeps the first rule and drops the per-message limits.
 * Without a PlayerTurn in the context, actions are ungated (tests, scripts,
 * an MCP game master).
 */
export interface PlayerTurn {
    /** Who sent the message, for refusal messages (e.g. their character's name). */
    speaker: string;
    /** Characters the speaking player controls. */
    characterIds: string[];
    /** A combat action was taken, or combat startup requires a fresh player decision. */
    actionUsed: boolean;
    /** The party already changed location this message. */
    moved: boolean;
}

export function createPlayerTurn(speaker: string, characterIds: string[]): PlayerTurn {
    return { speaker, characterIds, actionUsed: false, moved: false };
}

export interface ActionContext extends PlayerRollHost, PublicVoteHost {
    db: GameDB;
    /** The campaign being played. Actions refuse to run without one. */
    campaignId: string | null;
    /** The player message the DM is responding to. See PlayerTurn. */
    turn?: PlayerTurn;
    /** Decides enemy and ally turns. Without one, NPCs use the built-in fallback attack. */
    npcBrain?: NpcBrain;
    /** Optional multiplayer ready-up step, before any combat turns resolve. */
    onInitiative?: (request: InitiativeRequest) => Promise<void>;
    /** Called whenever a character's sheet changes (HP, inventory, slots). */
    onCharacterUpdated?: (characterId: string) => void;
    /**
     * True when this player character's player isn't here. The engine then
     * plays their combat turns like an AI ally's (see autopilotIds). Without
     * it, combat waits for every player.
     */
    playerAway?: (characterId: string) => boolean;
}

export interface ActionResult {
    content: { type: 'text'; text: string }[];
    details: {
        /** Structured combat events, when the action resolved combat. */
        events?: CombatEvent[];
        /** Structured public vote outcome, when the action ran a table vote. */
        voteResult?: PublicVoteResult;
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
    return {
        ...action,
        execute(ctx, params) {
            if (ctx.campaignId && action.name !== 'read_character' && action.name !== 'roll_dice') {
                for (const id of ctx.db.startCampaign(ctx.campaignId)) ctx.onCharacterUpdated?.(id);
            }
            return action.execute(ctx, params);
        },
    };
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
