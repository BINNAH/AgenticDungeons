/**
 * Hooks a host calls around the DM's turn.
 */
import type { GameDB } from './db';

/**
 * Call when a real player message arrives, before the DM responds.
 *
 * When combat starts and NPCs act first, the engine sets
 * `combat.awaitingPlayerInput` so the DM can't immediately take the next
 * player's turn for them. A player speaking is what releases that gate.
 */
export function onPlayerMessage(db: GameDB, campaignId: string): void {
    const state = db.getGameState(campaignId);
    if (state?.combat?.awaitingPlayerInput) {
        state.combat.awaitingPlayerInput = false;
        db.saveGameState(campaignId, state);
    }
}
