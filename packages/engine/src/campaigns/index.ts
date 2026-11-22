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
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameDB } from '../db';
import type { Campaign, GameState } from '../types';

export interface CampaignNpc {
    id: string;
    name: string;
    role: string;
    description: string;
    location: string;
    dialogue: Record<string, string>;
}

export interface QuestObjective {
    id: string;
    description: string;
    type: 'kill' | 'explore' | 'talk' | 'fetch';
}

export interface CampaignQuest {
    id: string;
    name: string;
    description: string;
    giver: string;
    objectives: QuestObjective[];
    rewards: { gold: number; xp_bonus: number; description: string };
}

export interface LocationEncounter {
    id: string;
    enemies: { name: string; srd_index?: string }[];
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

/** Scan every campaign folder, refreshing any file whose mtime changed. Returns id → template. */
function scan(): Map<string, CampaignTemplate> {
    const byId = new Map<string, CampaignTemplate>();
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
            byId.set(entry.template.id, entry.template);
        }
    }

    // Drop cache entries for deleted files.
    for (const path of fileCache.keys()) {
        if (!seen.has(path)) fileCache.delete(path);
    }

    return byId;
}

export function getCampaignTemplate(id: string): CampaignTemplate | undefined {
    return scan().get(id);
}

export function listCampaignTemplates(): CampaignTemplate[] {
    return [...scan().values()];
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
