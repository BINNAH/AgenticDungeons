import type { GameAction } from './types';
import { startCombat, unitAction } from './combat';
import { moveTo, takeItem } from './exploration';
import { dropItem, equipItem, giveItem, readCharacter, rest, skillCheck, stabilize, useConsumable } from './character';
import { loadEncounter, spawnEnemies } from './encounters';
import { useFeature } from './features';
import { sceneNote } from './notes';
import { tradeWithNpc } from './npc';
import { awardXp, levelUp } from './progression';
import { updateQuest } from './quests';
import { rollDice } from './roll';

export * from './types';
export { MAX_NOTES } from './notes';
export { MAX_ACTIVE_QUESTS } from './quests';
export {
    startCombat, unitAction, useFeature,
    moveTo, takeItem,
    readCharacter, skillCheck, equipItem, giveItem, dropItem, rest, useConsumable, stabilize,
    awardXp, levelUp,
    spawnEnemies, loadEncounter, sceneNote, updateQuest, rollDice, tradeWithNpc,
};

/**
 * The Dungeon Master's tools: one list for every host (the app's agent, the
 * MCP server). Hosts may add tools that aren't game actions (MCP's campaign
 * setup) but never pick a subset, so a tool or fix can't reach one DM and
 * miss the other.
 */
export const dmActions: GameAction<any>[] = [
    readCharacter,
    skillCheck,
    rollDice,
    moveTo,
    unitAction,
    useFeature,
    startCombat,
    loadEncounter,
    spawnEnemies,
    equipItem,
    takeItem,
    giveItem,
    dropItem,
    rest,
    useConsumable,
    stabilize,
    awardXp,
    levelUp,
    tradeWithNpc,
    sceneNote,
    updateQuest,
];
