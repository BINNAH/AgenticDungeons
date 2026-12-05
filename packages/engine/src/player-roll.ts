import type { CampaignCharacter } from './types';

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
}

/** One click can roll an action's dice together (an attack and its damage, for example). */
export async function requestPlayerRoll(host: PlayerRollHost, character: CampaignCharacter, label: string, dice: string, check?: PlayerRollRequest['check'], reason?: string): Promise<void> {
    if (!character.auto_combat) {
        await host.onPlayerRoll?.({ characterId: character.id, name: character.name, label, dice, ...(check && { check }), ...(reason && { reason }) });
    }
}
