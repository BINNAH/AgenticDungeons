/**
 * @agentic-dungeons/engine — the rules engine.
 *
 * Pure game logic and state: dice, SRD data, combat, characters, campaign
 * templates, and the actions an AI Dungeon Master calls. No LLM, no HTTP.
 * Hosts (the app server, an MCP server, tests) supply an `ActionContext`.
 */
export * from './types';
export * from './character-options';
export * from './class-features';
export * from './progression';
export { GameDB, PartyMembershipError, deriveAc, type CreateCharacterInput, type UpdateCharacterInput } from './db';
export * from './dice';
export * from './dice-appearance';
export * from './player-roll';
export * from './public-vote';
export * from './events';
export * from './srd';
export * from './campaigns';
export * from './rules/character';
export * from './rules/leveling';
export {
    type CombatDeps,
    CR_TO_XP,
    damagePC, healPC, rollPcSave, checkConcentration, getAttackDetails,
    getEffectiveAc, getEffectiveHp, getEffectiveHpMax, isAlive, isDead,
    scaleDiceFormula, scaleCantripDice, canUseReaction, markReactionUsed,
    beginCombat, autoStartCombat, advancePlayerTurn, maybeFinishGridTurn, autopilotIds, joinActiveCombat, promoteNpcToEnemy,
    resolveAttack, resolveCast, resolveCombatMove,
    markDodging, markHelped, markDisengaged, addTurnMovement,
} from './rules/combat';
export * from './rules/grid';
export {
    VALID_CONDITIONS, normalizeConditionName, getConditionDescription,
    getConditions, hasCondition, isIncapacitated, addCondition, removeCondition,
    clearAllConditions, clearConditionsOnDamage, getConditionAttackModifiers,
    getConditionSaveEffect, getConditionAbilityCheckDisadvantage,
    getActiveEffects, addActiveEffect, removeActiveEffect, getConcentration,
    startConcentration, dropConcentration, computeEffectiveAc, getAttackSaveBonusDice,
    consumeGuidanceBonus, consumeGuidingBoltAdvantage, dispelMagicOnTarget,
} from './rules/effects';
export {
    NPC_DISPOSITIONS, MAX_ATTITUDE_NOTES, UNFRIENDLY_MIN_BUY_VALUE_GP,
    getNpcState, getNpcDisposition, setNpcDispositionState, addNpcAttitudeNote, removeNpcAttitudeNote,
    npcsAtLocation, findNpcHere, findTemplateNpc, npcToEnemy, formatNpcWares,
    itemPriceInGp, itemSellPriceInGp, npcBuyPriceInGp, npcSellPriceInGp, isUnfriendlyJunk,
    type NpcRecord,
} from './rules/npc';
export {
    templateQuests, findTemplateQuest, findTrackedQuest, findQuestObjective, syncQuests, availableTemplateQuestsHere,
    type QuestSyncResult,
} from './rules/quests';
export { formatGroundItem, lootAt } from './rules/scene';
export * from './npc/brain';
export * from './actions';
export * from './dm';
export { findCharacter, samePlayer } from './util';
