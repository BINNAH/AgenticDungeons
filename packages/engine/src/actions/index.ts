import type { GameAction } from './types';
import { startCombat, unitAction } from './combat';
import { endConversation, moveTo, takeItem, talkToNpc } from './exploration';
import { equipItem, giveItem, readCharacter, rest, skillCheck, stabilize, useConsumable } from './character';
import { loadEncounter, spawnEnemies } from './encounters';

export * from './types';
export {
    startCombat, unitAction,
    moveTo, talkToNpc, endConversation, takeItem,
    readCharacter, skillCheck, equipItem, giveItem, rest, useConsumable, stabilize,
    spawnEnemies, loadEncounter,
};

/**
 * The Dungeon Master's default toolset for template campaigns (the set the
 * original app registered). Combat starts automatically via `unit_action`
 * and aggro encounters in `move_to`.
 */
export const dmActions: GameAction<any>[] = [
    readCharacter,
    skillCheck,
    moveTo,
    unitAction,
    equipItem,
    takeItem,
    giveItem,
    rest,
    useConsumable,
    stabilize,
    talkToNpc,
    endConversation,
];

/**
 * Extra actions for freeform (non-template) play and testing: put enemies in
 * the scene by name, load a canned encounter, or start combat explicitly.
 */
export const freeformActions: GameAction<any>[] = [
    spawnEnemies,
    loadEncounter,
    startCombat,
];

/** Every action the engine provides. */
export const allActions: GameAction<any>[] = [...dmActions, ...freeformActions];
