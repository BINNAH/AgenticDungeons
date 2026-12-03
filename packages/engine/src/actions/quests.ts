/**
 * update_quest: thin DM tool for narrative quest transitions (accept, update,
 * complete, fail).
 *
 * Mechanical objectives on campaign-template quests (visiting locations,
 * clearing room encounters, acquiring items, or losing a quest giver) update
 * automatically via `syncQuests()`. This tool covers what only the story knows:
 * when the party accepts a quest, resolves an objective through roleplay,
 * picks up an improvised quest, or turns one in.
 *
 * Completing a template quest automatically awards its XP bonus and transfers
 * promised gold/items from the quest giver's actual live inventory/gold (when
 * present and willing), so the DM doesn't need to chain multiple reward tools
 * and can never conjure or double-pay rewards.
 */
import { Type } from '@sinclair/typebox';
import { getCampaignTemplate } from '../campaigns';
import { canLevelUp, xpForNextLevel } from '../progression';
import { ensureNpcState, findNpcHere, findNpcItem, npcsAtLocation, removeNpcItem } from '../rules/npc';
import {
    createEntryFromTemplateQuest, findQuestObjective, findTemplateQuest, findTrackedQuest,
    makeQuestSlug, syncQuests, templateQuests,
} from '../rules/quests';
import type { CampaignCharacter, QuestEntry } from '../types';
import { findCharacter } from '../util';
import { cloneInv } from './character';
import { defineAction, NO_CAMPAIGN, textResult, type ActionContext } from './types';

export const MAX_ACTIVE_QUESTS = 12;
const MAX_OBJECTIVES = 12;

function pickRewardRecipient(
    ctx: ActionContext,
    party: CampaignCharacter[],
    requestedName?: string,
): { recipient?: CampaignCharacter; error?: string } {
    const living = party.filter(c => c.is_active && c.died_at == null);
    if (requestedName) {
        const match = findCharacter(party.filter(c => c.is_active), requestedName);
        if (!match) return { error: `Recipient "${requestedName}" not found in the active party.` };
        if (match.died_at != null) return { error: `${match.name} is dead and can't receive quest rewards.` };
        return { recipient: match };
    }
    // Prefer the speaking player's living character when turning in a quest.
    const speakerIds = ctx.turn?.characterIds;
    if (speakerIds?.length) {
        const speaker = living.find(c => speakerIds.includes(c.id));
        if (speaker) return { recipient: speaker };
    }
    return { recipient: living[0] };
}

function formatObjectiveChecklist(quest: QuestEntry): string[] {
    return quest.objectives.map(o => `- [${o.done ? 'x' : ' '}] ${o.description}${o.note ? ` *(${o.note})*` : ''} \`(${o.id})\``);
}

export const updateQuest = defineAction({
    name: 'update_quest',
    label: 'Update Quest',
    description:
        'Track quests in the party\'s quest log. ' +
        'Use action "accept" ONLY once the party agrees to take a quest (template quest by id/name, or an improvised quest with description and objectives). ' +
        'Mechanical progress on template quests (visiting places, clearing encounters, picking up items) updates automatically; ' +
        'use "update" for roleplay solutions (e.g. calming wolves, negotiating with goblins) or adding/removing improvised objectives. ' +
        'Use "complete" when the party turns in or finishes a quest — for template quests this automatically awards quest XP and transfers promised gold/items from the quest giver\'s actual inventory/gold when they are here (so don\'t double-pay with award_xp or give_item). ' +
        'Use "fail" when a quest is failed or abandoned.',
    parameters: Type.Object({
        action: Type.Union([
            Type.Literal('accept'),
            Type.Literal('update'),
            Type.Literal('complete'),
            Type.Literal('fail'),
        ], { description: 'What to do: "accept" a new quest, "update" objectives, "complete" a quest, or "fail" it.' }),
        quest: Type.String({ minLength: 1, description: 'Quest id or name (for template quests, e.g. "clear_the_cave" or "Clear the Goblin Cave"; for improvised quests on accept, the quest title).' }),
        description: Type.Optional(Type.String({ description: 'For improvised quests on accept: one or two sentences describing the quest.' })),
        giver: Type.Optional(Type.String({ description: 'For improvised quests on accept: name of who offered the quest (optional).' })),
        objectives: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: 'For improvised quests on accept: initial checklist of objectives.' })),
        reward_description: Type.Optional(Type.String({ description: 'For improvised quests on accept: promised reward text shown on the quest card (optional).' })),
        complete_objectives: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: 'For "update": objective ids or descriptions resolved through roleplay.' })),
        note: Type.Optional(Type.String({ description: 'For "update": brief note on how the objective(s) were resolved (e.g. "Calmed the wolves with Animal Handling").' })),
        add_objectives: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: 'For "update": new objectives to add to the quest.' })),
        remove_objectives: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description: 'For "update": objective ids or descriptions to remove.' })),
        outcome: Type.Optional(Type.String({ description: 'For "complete" or "fail": brief closing summary of how the quest ended.' })),
        recipient: Type.Optional(Type.String({ description: 'For "complete": living party member who receives gold/item rewards from the quest giver (defaults to the speaking character).' })),
        pay_reward: Type.Optional(Type.Boolean({ description: 'For "complete": true (default) automatically pays template XP and transfers promised gold/items the quest giver actually carries here; pass false if the party declined the reward.' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId, onCharacterUpdated } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
        const now = Date.now();
        const query = params.quest.trim();
        if (!query) return textResult('Specify a quest id or name.');

        // ── accept ───────────────────────────────────────────────────
        if (params.action === 'accept') {
            const existing = findTrackedQuest(state, query);
            if (existing) {
                return textResult(`Quest "${existing.name}" is already ${existing.status} in the quest log.`);
            }

            const activeCount = (state.quests ?? []).filter(q => q.status === 'active').length;
            if (activeCount >= MAX_ACTIVE_QUESTS) {
                return textResult(`There are already ${MAX_ACTIVE_QUESTS} active quests. Complete or fail one before accepting another.`);
            }

            const tplQuest = findTemplateQuest(template, query);
            let entry: QuestEntry;

            if (tplQuest && template) {
                const alreadyTracked = (state.quests ?? []).find(q => q.templateQuestId === tplQuest.id || q.id === tplQuest.id);
                if (alreadyTracked) {
                    return textResult(`Quest "${alreadyTracked.name}" is already ${alreadyTracked.status} in the quest log.`);
                }
                if (tplQuest.giver && state.npcs?.[tplQuest.giver]?.status === 'dead') {
                    const giverName = template.npcs.find(n => n.id === tplQuest.giver)?.name ?? tplQuest.giver;
                    return textResult(`Can't accept "${tplQuest.name}": ${giverName} is dead.`);
                }
                entry = createEntryFromTemplateQuest(template, tplQuest, now);
            } else {
                const existingIds = (state.quests ?? []).map(q => q.id);
                const id = makeQuestSlug(query, existingIds);
                const giverName = params.giver?.trim();
                const giverHere = giverName ? findNpcHere(state, giverName) : undefined;
                if (giverHere && giverHere.state.status === 'dead') {
                    return textResult(`Can't accept a quest from ${giverHere.npc.name}: they are dead.`);
                }

                const objectiveIds: string[] = [];
                const objectives = (params.objectives ?? [])
                    .map(text => text.trim())
                    .filter(Boolean)
                    .slice(0, MAX_OBJECTIVES)
                    .map(description => {
                        const objId = makeQuestSlug(description, objectiveIds, 'step');
                        objectiveIds.push(objId);
                        return { id: objId, description, done: false };
                    });

                const rewardDesc = params.reward_description?.trim();
                entry = {
                    id,
                    name: query,
                    description: params.description?.trim() || query,
                    status: 'active',
                    ...(giverHere ? { giverNpcId: giverHere.npc.id, giver: giverHere.npc.name } : giverName ? { giver: giverName } : {}),
                    objectives,
                    ...(rewardDesc ? { rewards: { description: rewardDesc } } : {}),
                    acceptedAt: now,
                    updatedAt: now,
                };
            }

            state.quests = [...(state.quests ?? []), entry];
            // Retro-check any mechanical objectives already accomplished before accepting (WoW style).
            const synced = syncQuests(db, campaignId, state, now);
            db.saveGameState(campaignId, state);

            const lines = [`Quest accepted: **${entry.name}**${entry.giver ? ` (from ${entry.giver})` : ''}.`];
            if (entry.description && entry.description !== entry.name) lines.push(entry.description);
            if (entry.objectives.length > 0) {
                lines.push('', ...formatObjectiveChecklist(entry));
            }
            if (entry.rewards?.description) lines.push('', `Reward: ${entry.rewards.description}`);
            if (synced.updates.length > 0) {
                lines.push('', ...synced.updates);
            }
            return textResult(lines.join('\n'), { quest: entry });
        }

        // Remaining actions operate on an existing tracked quest.
        const quest = findTrackedQuest(state, query);
        if (!quest) {
            const activeNames = (state.quests ?? []).filter(q => q.status === 'active').map(q => `"${q.name}" (${q.id})`);
            const hint = activeNames.length
                ? `Active quests: ${activeNames.join(', ')}.`
                : 'There are no active quests yet — call update_quest with action "accept" first.';
            return textResult(`Quest "${query}" not found in the quest log. ${hint}`);
        }
        if (quest.status !== 'active') {
            return textResult(`Quest "${quest.name}" is already ${quest.status}.`);
        }

        // ── update ───────────────────────────────────────────────────
        if (params.action === 'update') {
            const changes: string[] = [];
            const missing: string[] = [];
            const note = params.note?.trim();

            for (const target of params.complete_objectives ?? []) {
                const obj = findQuestObjective(quest, target);
                if (!obj) {
                    missing.push(target);
                    continue;
                }
                if (!obj.done || (note && obj.note !== note)) {
                    obj.done = true;
                    if (note) obj.note = note;
                    changes.push(`✓ ${obj.description}${note ? ` (${note})` : ''}`);
                }
            }

            for (const target of params.remove_objectives ?? []) {
                const obj = findQuestObjective(quest, target);
                if (!obj) {
                    missing.push(target);
                    continue;
                }
                quest.objectives = quest.objectives.filter(o => o.id !== obj.id);
                changes.push(`Removed objective: ${obj.description}`);
            }

            for (const raw of params.add_objectives ?? []) {
                const desc = raw.trim();
                if (!desc) continue;
                if (quest.objectives.length >= MAX_OBJECTIVES) {
                    changes.push(`Couldn't add "${desc}": max ${MAX_OBJECTIVES} objectives per quest.`);
                    break;
                }
                const objId = makeQuestSlug(desc, quest.objectives.map(o => o.id), 'step');
                quest.objectives.push({ id: objId, description: desc, done: false });
                changes.push(`Added objective: ${desc}`);
            }

            const synced = syncQuests(db, campaignId, state, now);
            if (!changes.length && !synced.changed) {
                const lines = [`No changes applied to **${quest.name}**.`];
                if (missing.length) lines.push(`Not matched: ${missing.join(', ')}.`);
                if (quest.objectives.length) lines.push('', ...formatObjectiveChecklist(quest));
                return textResult(lines.join('\n'));
            }

            quest.updatedAt = now;
            db.saveGameState(campaignId, state);

            const lines = [`Quest updated: **${quest.name}**`, ...changes.map(c => `- ${c}`)];
            if (missing.length) lines.push(`Unmatched objectives: ${missing.join(', ')}.`);
            if (synced.updates.length) lines.push(...synced.updates);
            return textResult(lines.join('\n'), { quest });
        }

        // ── fail ─────────────────────────────────────────────────────
        if (params.action === 'fail') {
            quest.status = 'failed';
            quest.completedAt = now;
            quest.updatedAt = now;
            const outcome = params.outcome?.trim();
            if (outcome) quest.outcome = outcome;
            db.saveGameState(campaignId, state);
            return textResult(`Quest failed: **${quest.name}**${outcome ? ` — ${outcome}` : ''}.`, { quest });
        }

        // ── complete ─────────────────────────────────────────────────
        syncQuests(db, campaignId, state, now);
        // Check again in case syncQuests auto-failed it due to giver death.
        if ((quest.status as string) !== 'active') {
            db.saveGameState(campaignId, state);
            return textResult(`Quest "${quest.name}" could not be completed: ${quest.outcome || `status is ${quest.status}`}.`, { quest });
        }

        const tplQuest = quest.templateQuestId
            ? templateQuests(template).find(q => q.id === quest.templateQuestId)
            : undefined;

        // Auto-check turn-in ("talk") objectives on template quests when completing.
        if (tplQuest) {
            const talkIds = new Set(tplQuest.objectives.filter(o => o.type === 'talk').map(o => o.id));
            for (const obj of quest.objectives) {
                if (!obj.done && talkIds.has(obj.id)) obj.done = true;
            }
        }

        quest.status = 'completed';
        quest.completedAt = now;
        quest.updatedAt = now;
        const outcome = params.outcome?.trim();
        if (outcome) quest.outcome = outcome;

        const lines = [`Quest completed: **${quest.name}**!${outcome ? ` ${outcome}` : ''}`];
        const rewardLines: string[] = [];
        const levelUps: string[] = [];
        let paidAnyTemplateReward = false;

        if (tplQuest && params.pay_reward !== false && !quest.rewardsPaid) {
            quest.rewardsPaid = true;
            const party = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
            const livingParty = party.filter(c => c.died_at == null);

            // 1. Automatic XP bonus to every living party member
            if (tplQuest.rewards.xp_bonus > 0 && livingParty.length > 0) {
                const xpEach = tplQuest.rewards.xp_bonus;
                paidAnyTemplateReward = true;
                rewardLines.push(`Awarded **+${xpEach} XP each** to ${livingParty.length} living party member${livingParty.length === 1 ? '' : 's'}:`);
                for (const c of livingParty) {
                    const newXp = db.addXp(c.id, xpEach) ?? ((c.xp ?? 0) + xpEach);
                    onCharacterUpdated?.(c.id);
                    const lvl = c.level || 1;
                    const next = xpForNextLevel(lvl);
                    const progress = next != null ? `${newXp}/${next} XP` : `${newXp} XP (max level)`;
                    const ready = canLevelUp(lvl, newXp);
                    rewardLines.push(`- ${c.name} (Lv ${lvl}): ${progress}${ready ? ` — **ready for level ${lvl + 1}!**` : ''}`);
                    if (ready) levelUps.push(`${c.name} (ready for level ${lvl + 1})`);
                }
            }

            // 2. Physical gold / item payout from the quest giver's real inventory/gold
            const wantsGold = tplQuest.rewards.gold > 0;
            const wantsItems = (tplQuest.rewards.items?.length ?? 0) > 0;
            const giverId = quest.giverNpcId ?? tplQuest.giver;

            if ((wantsGold || wantsItems) && giverId) {
                const giverHere = npcsAtLocation(state, template, state.currentLocationId).find(r => r.npc.id === giverId);
                if (!giverHere) {
                    const giverName = quest.giver ?? template?.npcs.find(n => n.id === giverId)?.name ?? giverId;
                    rewardLines.push(`${giverName} isn't here, so no gold or items were transferred from them.`);
                } else if (giverHere.state.status === 'dead') {
                    rewardLines.push(`${giverHere.npc.name} is dead, so no reward was handed over.`);
                } else if (giverHere.state.hostile) {
                    rewardLines.push(`${giverHere.npc.name} is hostile and won't pay out a reward.`);
                } else if (state.combat?.active && state.combat.enemies.some(e => e.npcId === giverHere.npc.id && e.hp > 0)) {
                    rewardLines.push(`${giverHere.npc.name} is in combat right now and couldn't hand over the reward.`);
                } else {
                    const { recipient, error } = pickRewardRecipient(ctx, party, params.recipient);
                    if (error || !recipient) {
                        rewardLines.push(error ?? 'No living party member available to receive the reward.');
                    } else {
                        const npcState = ensureNpcState(state, giverHere.npc);
                        const recipientInv = cloneInv(recipient.inventory);
                        let recipientChanged = false;

                        if (wantsGold) {
                            const toPay = Math.min(tplQuest.rewards.gold, Math.max(0, npcState.gold));
                            if (toPay > 0) {
                                npcState.gold -= toPay;
                                recipientInv.gold += toPay;
                                recipientChanged = true;
                                paidAnyTemplateReward = true;
                                const shortNote = toPay < tplQuest.rewards.gold
                                    ? ` (promised ${tplQuest.rewards.gold}gp, but ${giverHere.npc.name} only had ${toPay}gp left)`
                                    : '';
                                rewardLines.push(`${giverHere.npc.name} hands **${toPay}gp** to **${recipient.name}**${shortNote}. (${giverHere.npc.name}: ${npcState.gold}gp left, ${recipient.name}: ${recipientInv.gold}gp)`);
                            } else {
                                rewardLines.push(`${giverHere.npc.name} has no gold left to hand over (already paid or empty-handed).`);
                            }
                        }

                        for (const entry of tplQuest.rewards.items ?? []) {
                            const wantQty = entry.quantity ?? 1;
                            const found = findNpcItem(npcState.items, entry.item);
                            if (!found || found.quantity <= 0) {
                                rewardLines.push(`${giverHere.npc.name} doesn't have "${entry.item}" left to give.`);
                                continue;
                            }
                            const qty = Math.min(wantQty, found.quantity);
                            removeNpcItem(npcState, found, qty);
                            const existing = recipientInv.items.find(i => i.index === found.index);
                            if (existing) existing.quantity += qty;
                            else recipientInv.items.push({ index: found.index, name: found.name, type: found.type, quantity: qty });
                            recipientChanged = true;
                            paidAnyTemplateReward = true;
                            const qtyLabel = qty === 1 ? found.name : `${qty}× ${found.name}`;
                            rewardLines.push(`${giverHere.npc.name} hands **${qtyLabel}** to **${recipient.name}**.`);
                        }

                        if (recipientChanged) {
                            db.updateCharacter(recipient.id, { inventory: recipientInv });
                            onCharacterUpdated?.(recipient.id);
                        }
                    }
                }
            }
        }

        db.saveGameState(campaignId, state);

        if (rewardLines.length > 0) {
            lines.push('', ...rewardLines);
            if (paidAnyTemplateReward) {
                lines.push('(Quest rewards handled automatically — do not call award_xp or give_item again for this quest.)');
            }
        }
        if (levelUps.length > 0) {
            lines.push(`Level up ready: ${levelUps.join(', ')}. Ask their player if they want to level up now (and whether to take average HP or roll their hit die).`);
        }

        return textResult(lines.join('\n'), { quest });
    },
});
