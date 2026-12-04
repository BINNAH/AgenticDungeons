/**
 * Quest tracking rules: template quest lookup, programmatic objective triggers,
 * giver-death failure, and compact DM state formatting.
 *
 * Mechanical milestones on template quests (visiting locations, clearing room
 * encounters, acquiring items, or losing a quest giver) evaluate automatically
 * from live GameState whenever exploration, combat, or item actions run.
 * Narrative transitions (accepting, roleplay resolutions, turn-ins, improvised
 * quests) go through the `update_quest` DM tool.
 */
import type { CampaignQuest, CampaignTemplate, QuestObjectiveTrigger } from '../campaigns';
import { getCampaignTemplate } from '../campaigns';
import type { GameDB } from '../db';
import type { CampaignCharacter, GameState, QuestEntry, QuestObjectiveState, QuestRewardSummary } from '../types';
import { classifyItem, getNpcDisposition, npcsAtLocation } from './npc';

/** All quests declared in a campaign template (supports both `quest` and optional `quests`). */
export function templateQuests(template: CampaignTemplate | undefined): CampaignQuest[] {
    if (!template) return [];
    const seen = new Set<string>();
    const out: CampaignQuest[] = [];
    for (const q of [template.quest, ...(template.quests ?? [])]) {
        if (!q?.id || seen.has(q.id)) continue;
        seen.add(q.id);
        out.push(q);
    }
    return out;
}

/** Fuzzy-match a template quest by id or name. */
export function findTemplateQuest(template: CampaignTemplate | undefined, query: string): CampaignQuest | undefined {
    const list = templateQuests(template);
    const q = query.toLowerCase().trim();
    if (!q) return undefined;
    return list.find(t => t.id.toLowerCase() === q)
        || list.find(t => t.name.toLowerCase() === q)
        || list.find(t => t.name.toLowerCase().startsWith(q))
        || list.find(t => t.name.toLowerCase().includes(q))
        || list.find(t => t.id.toLowerCase().includes(q));
}

/** Fuzzy-match an existing tracked quest in GameState (prefers active quests on ambiguous matches). */
export function findTrackedQuest(state: GameState, query: string): QuestEntry | undefined {
    const list = state.quests ?? [];
    const q = query.toLowerCase().trim();
    if (!q || !list.length) return undefined;
    const matchIn = (subset: QuestEntry[]) =>
        subset.find(e => e.id.toLowerCase() === q || e.templateQuestId?.toLowerCase() === q)
        || subset.find(e => e.name.toLowerCase() === q)
        || subset.find(e => e.name.toLowerCase().startsWith(q))
        || subset.find(e => e.name.toLowerCase().includes(q))
        || subset.find(e => e.id.toLowerCase().includes(q));
    return matchIn(list.filter(e => e.status === 'active')) ?? matchIn(list);
}

/** Fuzzy-match an objective within a quest by id or description. */
export function findQuestObjective(quest: QuestEntry, query: string): QuestObjectiveState | undefined {
    const q = query.toLowerCase().trim();
    if (!q) return undefined;
    return quest.objectives.find(o => o.id.toLowerCase() === q)
        || quest.objectives.find(o => o.description.toLowerCase() === q)
        || quest.objectives.find(o => o.description.toLowerCase().includes(q))
        || quest.objectives.find(o => o.id.toLowerCase().includes(q));
}

/** Build a URL/ID-safe slug from freeform text, avoiding collisions with `existing`. */
export function makeQuestSlug(text: string, existing: Iterable<string>, fallback = 'quest'): string {
    const base = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || fallback;
    const used = new Set(existing);
    if (!used.has(base)) return base;
    let i = 2;
    while (used.has(`${base}_${i}`)) i++;
    return `${base}_${i}`;
}

/** Build a tracked `QuestEntry` when the party accepts a campaign template quest. */
export function createEntryFromTemplateQuest(
    template: CampaignTemplate,
    tplQuest: CampaignQuest,
    now: number = Date.now(),
): QuestEntry {
    const giverNpc = template.npcs.find(n => n.id === tplQuest.giver);
    const rewardItems = tplQuest.rewards.items?.map(entry => {
        const { name } = classifyItem(entry.item);
        const qty = entry.quantity ?? 1;
        return qty > 1 ? `${qty}× ${name}` : name;
    });
    const rewards: QuestRewardSummary = {
        ...(tplQuest.rewards.gold > 0 ? { gold: tplQuest.rewards.gold } : {}),
        ...(tplQuest.rewards.xp_bonus > 0 ? { xp: tplQuest.rewards.xp_bonus } : {}),
        ...(rewardItems?.length ? { items: rewardItems } : {}),
        ...(tplQuest.rewards.description ? { description: tplQuest.rewards.description } : {}),
    };
    return {
        id: tplQuest.id,
        name: tplQuest.name,
        description: tplQuest.description,
        status: 'active',
        templateQuestId: tplQuest.id,
        ...(giverNpc ? { giverNpcId: giverNpc.id, giver: giverNpc.name } : tplQuest.giver ? { giver: tplQuest.giver } : {}),
        objectives: tplQuest.objectives.map(o => ({
            id: o.id,
            description: o.description,
            done: false,
        })),
        rewards,
        acceptedAt: now,
        updatedAt: now,
    };
}

// ── Programmatic trigger evaluation ──────────────────────────────────

function normalizeItemKey(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function isLocationVisited(state: GameState, locationId: string): boolean {
    return state.currentLocationId === locationId || (state.visitedLocations ?? []).includes(locationId);
}

/**
 * True when the party has visited `locationId` and no living non-NPC enemies
 * remain there (neither in active combat, waiting in the scene, nor stored in
 * `enemiesByLocation`).
 */
export function isLocationCleared(state: GameState, locationId: string): boolean {
    if (!isLocationVisited(state, locationId)) return false;
    if (state.currentLocationId === locationId) {
        const combatLiving = state.combat?.active
            ? state.combat.enemies.some(e => e.hp > 0 && !e.npcId)
            : false;
        const sceneLiving = (state.enemies ?? []).some(e => e.hp > 0 && !e.npcId);
        return !combatLiving && !sceneLiving;
    }
    const stored = state.enemiesByLocation?.[locationId] ?? [];
    return !stored.some(e => e.hp > 0 && !e.npcId);
}

function partyHasItem(party: CampaignCharacter[], itemQuery: string): boolean {
    const raw = itemQuery.toLowerCase().trim();
    const norm = normalizeItemKey(itemQuery);
    if (!raw) return false;
    for (const c of party) {
        if (!c.is_active || c.died_at != null || !c.inventory?.items.length) continue;
        for (const item of c.inventory.items) {
            if (item.quantity <= 0) continue;
            if (
                item.index.toLowerCase() === raw
                || item.name.toLowerCase() === raw
                || normalizeItemKey(item.index) === norm
                || normalizeItemKey(item.name) === norm
            ) {
                return true;
            }
        }
    }
    return false;
}

function isTriggerSatisfied(
    trigger: QuestObjectiveTrigger,
    state: GameState,
    getParty: () => CampaignCharacter[],
): boolean {
    let checked = false;
    if (trigger.visitLocation) {
        checked = true;
        if (!isLocationVisited(state, trigger.visitLocation)) return false;
    }
    if (trigger.clearLocation) {
        checked = true;
        if (!isLocationCleared(state, trigger.clearLocation)) return false;
    }
    if (trigger.hasItem) {
        checked = true;
        if (!partyHasItem(getParty(), trigger.hasItem)) return false;
    }
    return checked;
}

export interface QuestSyncResult {
    changed: boolean;
    /** Human-readable lines describing automatic quest progress or failure. */
    updates: string[];
}

/**
 * Evaluate all active quests against live GameState and party inventories.
 * Mutates `state.quests` in place when objectives complete or a quest giver dies.
 */
export function syncQuests(
    db: GameDB,
    campaignId: string,
    state: GameState,
    now: number = Date.now(),
): QuestSyncResult {
    const quests = state.quests;
    if (!quests?.length) return { changed: false, updates: [] };

    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const tplMap = new Map(templateQuests(template).map(q => [q.id, q]));
    let cachedParty: CampaignCharacter[] | null = null;
    const getParty = () => {
        if (!cachedParty) cachedParty = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
        return cachedParty;
    };

    let changed = false;
    const updates: string[] = [];

    for (const quest of quests) {
        if (quest.status !== 'active') continue;

        if (quest.giverNpcId && state.npcs?.[quest.giverNpcId]?.status === 'dead') {
            quest.status = 'failed';
            quest.outcome = `${quest.giver ?? 'The quest giver'} has died.`;
            quest.completedAt = now;
            quest.updatedAt = now;
            changed = true;
            updates.push(`Quest failed — **${quest.name}**: ${quest.outcome}`);
            continue;
        }

        const tplQuest = quest.templateQuestId ? tplMap.get(quest.templateQuestId) : undefined;
        if (!tplQuest) continue;

        const tplObjectives = new Map(tplQuest.objectives.map(o => [o.id, o]));
        const newlyDone: string[] = [];
        for (const obj of quest.objectives) {
            if (obj.done) continue;
            const trigger = tplObjectives.get(obj.id)?.trigger;
            if (!trigger) continue;
            if (isTriggerSatisfied(trigger, state, getParty)) {
                obj.done = true;
                changed = true;
                newlyDone.push(obj.description);
            }
        }
        if (newlyDone.length > 0) {
            quest.updatedAt = now;
            for (const desc of newlyDone) {
                updates.push(`Quest updated — **${quest.name}**: ✓ ${desc}`);
            }
        }
    }

    return { changed, updates };
}

/** Template quests offered by living NPCs at the current location that haven't been accepted yet. */
export function availableTemplateQuestsHere(
    state: GameState,
    template: CampaignTemplate | undefined,
): { quest: CampaignQuest; giverName: string }[] {
    if (!template || !state.currentLocationId) return [];
    const trackedIds = new Set((state.quests ?? []).map(q => q.templateQuestId ?? q.id));
    const livingHere = new Map(
        npcsAtLocation(state, template, state.currentLocationId)
            .filter(r => r.state.status === 'alive' && getNpcDisposition(r.state) !== 'hostile')
            .map(r => [r.npc.id, r.npc.name]),
    );
    const out: { quest: CampaignQuest; giverName: string }[] = [];
    for (const q of templateQuests(template)) {
        if (trackedIds.has(q.id)) continue;
        const giverName = livingHere.get(q.giver);
        if (giverName) out.push({ quest: q, giverName });
    }
    return out;
}

/** Format active/available/finished quest summaries for the `<game-state>` block. */
export function formatQuestsForStateNote(state: GameState, template: CampaignTemplate | undefined): string[] {
    const lines: string[] = [];
    const quests = state.quests ?? [];
    const active = quests.filter(q => q.status === 'active');
    const finished = quests.filter(q => q.status !== 'active');

    if (active.length > 0) {
        const summaries = active.map(q => {
            if (!q.objectives.length) return `${q.name} (id: ${q.id})`;
            const doneCount = q.objectives.filter(o => o.done).length;
            const steps = q.objectives.map(o => `${o.done ? '✓' : '○'} ${o.id}: ${o.description}`).join('; ');
            return `${q.name} [${doneCount}/${q.objectives.length}: ${steps}]`;
        });
        lines.push(`Active quests: ${summaries.join(' | ')}.`);
    }

    const available = availableTemplateQuestsHere(state, template);
    if (available.length > 0) {
        const offers = available.map(a => `"${a.quest.name}" (id: ${a.quest.id}, from ${a.giverName})`);
        lines.push(`Unaccepted quests here: ${offers.join('; ')} — call update_quest(accept) only after the party agrees to take it.`);
    }

    if (finished.length > 0) {
        const labels = finished.map(q => `${q.name} (${q.status})`);
        lines.push(`Finished quests: ${labels.join(', ')}.`);
    }

    return lines;
}
