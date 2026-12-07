import type { GameAction } from './types';
import { combatMove, endTurn, startCombat, unitAction } from './combat';
import { moveTo, takeItem } from './exploration';
import { dropItem, equipItem, giveItem, readCharacter, rest, skillCheck, stabilize, useConsumable } from './character';
import { loadEncounter, spawnEnemies } from './encounters';
import { useFeature } from './features';
import { sceneNote } from './notes';
import { setNpcDisposition, tradeWithNpc } from './npc';
import { awardXp, levelUp } from './progression';
import { updateQuest } from './quests';
import { rollDice } from './roll';
import { prepareSpells, savingThrow, setCondition } from './saves';
import { callVote } from './vote';

export * from './types';
export { MAX_NOTES } from './notes';
export { MAX_ACTIVE_QUESTS } from './quests';
export {
    startCombat, unitAction, combatMove, endTurn, useFeature,
    moveTo, takeItem,
    readCharacter, skillCheck, savingThrow, setCondition, prepareSpells,
    equipItem, giveItem, dropItem, rest, useConsumable, stabilize,
    awardXp, levelUp,
    spawnEnemies, loadEncounter, sceneNote, updateQuest, rollDice, tradeWithNpc, setNpcDisposition,
    callVote,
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
    savingThrow,
    rollDice,
    moveTo,
    unitAction,
    combatMove,
    endTurn,
    useFeature,
    setCondition,
    prepareSpells,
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
    setNpcDisposition,
    sceneNote,
    updateQuest,
    callVote,
];
