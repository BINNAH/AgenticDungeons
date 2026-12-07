import type { CampaignCharacter } from './types';
import type { CombatEvent } from './events';

/** A player starts the roll; all randomness and outcome calculations stay in the engine. */
export interface PlayerRollRequest {
    characterId: string;
    name: string;
    label: string;
    /** Player-facing intent, without revealing the outcome or hidden information. */
    reason?: string;
    dice: string;
    /** Known check/save threshold and effects, before any dice are drawn. */
    check?: {
        dc: number;
        modifier: number;
        rollMode?: 'normal' | 'advantage' | 'disadvantage';
        bonus?: { dice: string; label: string };
        autoFailReason?: string;
    };
}

export interface PlayerRollHost {
    onPlayerRoll?: (request: PlayerRollRequest) => Promise<void>;
    /** Publish a resolved throw before the action waits for another roll or NPC turn. */
    onPlayerRollResult?: (characterId: string, event: CombatEvent) => void;
}

/** Each request authorizes only the dice for this step of the action. */
export async function requestPlayerRoll(host: PlayerRollHost, character: CampaignCharacter, label: string, dice: string, check?: PlayerRollRequest['check'], reason?: string): Promise<void> {
    if (!character.auto_combat) {
        await host.onPlayerRoll?.({ characterId: character.id, name: character.name, label, dice, ...(check && { check }), ...(reason && { reason }) });
    }
}
