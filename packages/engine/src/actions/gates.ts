/**
 * PlayerTurn checks shared by the player actions. See PlayerTurn in ./types.
 *
 * Every refusal tells the DM what to do instead, so a refused call becomes
 * "narrate and wait" rather than a retry loop.
 */
import type { CombatEventCollector } from '../events';
import { runAutopilotTurns } from '../rules/combat';
import type { CampaignCharacter, GameState } from '../types';
import { collectorResult, textResult, type ActionContext, type ActionResult } from './types';

/** Refuse if the speaking player doesn't control this character. AI allies have no player and may act when asked. */
export function checkActor(ctx: ActionContext, char: CampaignCharacter): ActionResult | null {
    const turn = ctx.turn;
    if (!turn || char.auto_combat || turn.characterIds.includes(char.id)) return null;
    return textResult(`Can't act for ${char.name}: this message is from ${turn.speaker}. A character only acts when their own player says so. Describe the moment, ask ${char.name}'s player what they do, and end your turn.`);
}

/** The dead and the unconscious can't act. The refusal says what would help. */
export function checkCanAct(char: CampaignCharacter): ActionResult | null {
    if (char.died_at != null) {
        return textResult(`${char.name} is dead and can't act. Only a revivify spell brings them back.`);
    }
    if ((char.hp_current ?? char.hp_max ?? 1) <= 0) {
        return textResult(`${char.name} is unconscious at 0 HP and can't act. Another character can heal or stabilize them.`);
    }
    return null;
}

/**
 * Refuse a turn-consuming combat action that isn't allowed right now: an AI
 * ally's turn, someone else's turn, or the message's action already used.
 * Call only while combat is active.
 */
export function checkCombatAction(ctx: ActionContext, state: GameState, char: CampaignCharacter): ActionResult | null {
    const combat = state.combat!;
    const current = combat.initiative[combat.currentTurn];

    if (char.auto_combat) {
        return textResult(`${char.name} is an AI-controlled ally — their combat turns resolve automatically.`);
    }
    if (current.type === 'ally') {
        return textResult(`${current.name} is an AI-controlled ally — their turn resolves automatically.`);
    }
    if (current.id !== char.id) {
        return textResult(`It's not ${char.name}'s turn — it's ${current.name}'s. Narrate what's happening and end your turn.`);
    }
    if (ctx.turn?.actionUsed) {
        return textResult(`${char.name}'s action for this message is already used. Narrate the outcome and end your turn; ${char.name}'s player chooses their next action in their next message.`);
    }
    return null;
}

/**
 * checkCombatAction, after catching up: if combat is waiting on someone whose
 * player isn't here, the engine plays those turns first, into `collector`
 * (and saves). A refusal then carries what just happened, so the DM can
 * narrate it. Call only while combat is active.
 */
export async function readyCombatAction(
    ctx: ActionContext, state: GameState, characters: CampaignCharacter[], char: CampaignCharacter, collector: CombatEventCollector,
): Promise<ActionResult | null> {
    const caughtUp = await runAutopilotTurns(state, characters, ctx, collector);
    if (caughtUp) {
        ctx.db.saveGameState(ctx.campaignId!, state);
        if (!state.combat?.active) return collectorResult(collector, `The fight ended before ${char.name}'s turn came up.`);
    }
    const refused = checkCombatAction(ctx, state, char);
    if (!refused || !caughtUp) return refused;
    return collectorResult(collector, refused.content[0].text);
}

/** Record that this message's combat action is spent. */
export function useAction(ctx: ActionContext): void {
    if (ctx.turn) ctx.turn.actionUsed = true;
}
