/**
 * Campaign template loader.
 *
 * Reads campaign JSON files from disk with mtime-based cache invalidation, so
 * edits are picked up on the next call without a restart. Discovery is a
 * directory scan: adding a campaign is just dropping in a file.
 *
 * The bundled campaigns live next to this file. Hosts can add their own
 * folders with `addCampaignDir()`; a template id found in a later folder
 * overrides one from an earlier folder.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameDB } from '../db';
import type { BattleGridTemplate, Campaign, GameState } from '../types';

export interface NpcVoiceHint {
    /** Preferred TTS voice id (e.g. a Kokoro voice like "bf_alice"); used when the provider has it. */
    id?: string;
    /** Used to pick a fitting voice on providers that don't have `id`. */
    gender?: 'female' | 'male';
    accent?: 'British' | 'American';
}

export interface NpcCombatStats {
    /** SRD monster index (e.g. "commoner", "guard", "thug"). Defaults to "commoner". */
    srd_index?: string;
    hp?: number;
    ac?: number;
    attack_bonus?: number;
    damage?: string;
    cr?: number;
}

export interface NpcStockEntry {
    /** SRD item slug (weapon, armor, shield, consumable) or custom slug. */
    item: string;
    /** Optional display name override. */
    name?: string;
    /** Quantity carried or in stock (default 1). */
    quantity?: number;
    /** Asking price in gp for merchants. Derived from SRD cost when omitted and for_sale is true. */
    price?: number;
    /** Whether this entry is listed for sale (defaults to true for role === "merchant"). */
    for_sale?: boolean;
}

export interface CampaignNpc {
    id: string;
    name: string;
    role: string;
    description: string;
    location: string;
    dialogue: Record<string, string>;
    /** Relative path to a portrait image alongside the campaign JSON. */
    portrait?: string;
    /** Optional bundled expression portraits (variant key → relative path alongside the campaign JSON). */
    portraits?: Record<string, string>;
    /** Optional TTS voice preference or casting hint for this NPC. */
    voice?: string | NpcVoiceHint;
    /** Combat statblock (defaults to SRD commoner when omitted). */
    stats?: NpcCombatStats;
    /** Starting gold carried by this NPC (quest payout, merchant till, pocket coin). */
    gold?: number;
    /** Starting items carried (and, for merchants, stock available for sale). */
    inventory?: NpcStockEntry[];
}

export interface QuestObjectiveTrigger {
    /** Satisfied once the party visits (or is currently at) this location ID. */
    visitLocation?: string;
    /** Satisfied once this location has been visited and has no living enemies left. */
    clearLocation?: string;
    /** Satisfied once any living active party member carries an item matching this slug or name. */
    hasItem?: string;
}

export interface QuestObjective {
    id: string;
    description: string;
    type: 'kill' | 'explore' | 'talk' | 'fetch';
    /** Optional declarative rule evaluated automatically from live GameState. */
    trigger?: QuestObjectiveTrigger;
}

export interface QuestRewardItem {
    /** SRD item slug or custom item slug/name carried by the quest giver. */
    item: string;
    /** Quantity to transfer (default 1). */
    quantity?: number;
}

export interface CampaignQuest {
    id: string;
    name: string;
    description: string;
    giver: string;
    objectives: QuestObjective[];
    rewards: { gold: number; xp_bonus: number; items?: QuestRewardItem[]; description: string };
}

export interface LocationEncounter {
    id: string;
    enemies: { name: string; srd_index?: string; portrait?: string }[];
    description: string;
    /** If true, enemies attack on sight — combat auto-starts on location entry */
    aggro?: boolean;
    /** DC for stealth check to avoid aggro encounter (null = can't sneak) */
    sneak_dc?: number | null;
}

export interface LocationLoot {
    description: string;
    gold?: number;
    item?: string;
}

export interface CampaignLocation {
    id: string;
    name: string;
    type: 'town' | 'wilderness' | 'dungeon' | 'building';
    description: string;
    dm_notes?: string;
    npcs?: string[];
    encounter?: LocationEncounter;
    connections: string[];
    loot?: LocationLoot[];
    /** Optional 2D tactical battle grid used when combat occurs here. */
    grid?: BattleGridTemplate;
}

export interface CampaignTemplate {
    id: string;
    name: string;
    description: string;
    level_range: [number, number];
    recommended_players?: number;
    setting: string;
    npcs: CampaignNpc[];
    quest: CampaignQuest;
    /** Optional additional quests offered in this campaign template. */
    quests?: CampaignQuest[];
    locations: CampaignLocation[];
    dm_guidance: string;
}

const BUNDLED_DIR = fileURLToPath(new URL('.', import.meta.url));

const campaignDirs: string[] = [BUNDLED_DIR];

interface CacheEntry {
    template: CampaignTemplate;
    mtimeMs: number;
    path: string;
}

/** file path → cached template + mtime. */
const fileCache = new Map<string, CacheEntry>();

/** Add a folder of campaign JSON files. Later folders override earlier ones by template id. */
export function addCampaignDir(dir: string): void {
    const abs = resolve(dir);
    if (!campaignDirs.includes(abs)) campaignDirs.push(abs);
}

/** The folders currently scanned for campaigns, bundled folder first. */
export function getCampaignDirs(): string[] {
    return [...campaignDirs];
}

function readTemplate(path: string): CampaignTemplate | null {
    try {
        return JSON.parse(readFileSync(path, 'utf8')) as CampaignTemplate;
    } catch (err) {
        console.warn(`[campaigns] failed to load ${path}:`, err);
        return null;
    }
}

/** Scan every campaign folder, refreshing any file whose mtime changed. Returns id → winning entry. */
function scanEntries(): Map<string, CacheEntry> {
    const byId = new Map<string, CacheEntry>();
    const seen = new Set<string>();

    for (const dir of campaignDirs) {
        let entries: string[];
        try {
            entries = readdirSync(dir);
        } catch {
            continue; // missing folder: skip quietly
        }

        for (const name of entries) {
            if (!name.endsWith('.json')) continue;
            const path = join(dir, name);
            let mtimeMs: number;
            try {
                mtimeMs = statSync(path).mtimeMs;
            } catch {
                continue;
            }
            seen.add(path);

            let entry = fileCache.get(path);
            if (!entry || entry.mtimeMs !== mtimeMs) {
                const template = readTemplate(path);
                if (!template?.id) {
                    fileCache.delete(path);
                    continue;
                }
                entry = { template, mtimeMs, path };
                fileCache.set(path, entry);
            }
            byId.set(entry.template.id, entry);
        }
    }

    // Drop cache entries for deleted files.
    for (const path of fileCache.keys()) {
        if (!seen.has(path)) fileCache.delete(path);
    }

    return byId;
}

export function getCampaignTemplate(id: string): CampaignTemplate | undefined {
    return scanEntries().get(id)?.template;
}

export function listCampaignTemplates(): CampaignTemplate[] {
    return [...scanEntries().values()].map(e => e.template);
}

const IMAGE_EXT = /\.(png|webp|jpe?g)$/i;

/**
 * Resolve a campaign-bundled image path (relative to the template's JSON file)
 * to an absolute path on disk, or null if the template/file doesn't exist or
 * escapes the template's folder.
 */
export function resolveCampaignAsset(templateId: string, assetPath: string): string | null {
    const entry = scanEntries().get(templateId);
    if (!entry || !assetPath || isAbsolute(assetPath) || !IMAGE_EXT.test(assetPath)) return null;
    const baseDir = dirname(entry.path);
    const full = resolve(baseDir, assetPath);
    const rel = relative(baseDir, full);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    return existsSync(full) ? full : null;
}

/**
 * Create a campaign that plays a template adventure: named after it (unless
 * a name is given), with the party at the first location. Returns null when
 * there is no template with that id.
 */
export function startCampaignFromTemplate(db: GameDB, templateId: string, name?: string): Campaign | null {
    const template = getCampaignTemplate(templateId);
    if (!template) return null;
    const campaign = db.createCampaign({ name: name?.trim() || template.name, setting: template.setting });
    const start = template.locations[0];
    const state: GameState = {
        combat: null,
        enemies: [],
        templateId: template.id,
        currentLocationId: start?.id,
        visitedLocations: start ? [start.id] : [],
    };
    db.saveGameState(campaign.id, state);
    return campaign;
}
