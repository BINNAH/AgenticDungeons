/**
 * What the players can see of where they are: the location, its exits, and
 * who is there. Clients show it next to the chat.
 *
 * Derived from the campaign template and the game state. It deliberately
 * leaves out the DM-only parts of a template (notes, encounters, loot, NPC
 * dialogue), so it is safe to send to every player.
 */
import { getCampaignTemplate, npcsAtLocation, resolveCampaignAsset, type GameState } from '@agentic-dungeons/engine';

export interface StartLocation {
    id: string;
    name: string;
    type: string;
    description: string;
}

export interface SceneView {
    /** The adventure (campaign template) name. */
    adventure: string;
    location: { id: string; name: string; type: string };
    exits: { id: string; name: string; visited: boolean }[];
    npcs: { id: string; name: string; role: string; portraitUrl?: string | null; hostile?: boolean }[];
    /** The NPC the party is talking to, if any. */
    talkingTo: string | null;
    /**
     * Pictures of the places the party has been (and is), by location name.
     * Never places ahead: those may already be painted, but they'd spoil the way.
     */
    pictures: Record<string, string>;
    /**
     * Portraits of NPCs and monsters the party has encountered (at visited
     * locations or active in the scene), keyed by lowercase name or srd_index.
     * Never reveals unvisited locations ahead.
     */
    portraits?: Record<string, string>;
}

/** Where a location's picture is served from, or null when it has none (yet). */
export type PictureUrl = (templateId: string, locationId: string) => string | null;

/** Where a campaign-bundled asset (like an NPC or monster portrait) is served from. */
export type CampaignAssetUrl = (templateId: string, assetPath: string) => string;

/** Strip trailing duplicate numbering ("Goblin 2" -> "goblin"). */
function baseEnemyKey(name: string): string {
    return name.trim().replace(/\s+\d+$/, '').toLowerCase();
}

/** Describe a specific template location for the session's opening banner. */
export function describeStartLocation(state: GameState, locationId?: string | null): StartLocation | null {
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const targetId = locationId ?? state.visitedLocations?.[0] ?? state.currentLocationId;
    const loc = template?.locations.find(l => l.id === targetId);
    if (!loc) return null;
    return { id: loc.id, name: loc.name, type: loc.type, description: loc.description };
}

/** The scene for a game state, or null when the campaign has no template location. */
export function describeScene(state: GameState, pictureUrl?: PictureUrl, assetUrl?: CampaignAssetUrl): SceneView | null {
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === state.currentLocationId);
    if (!template || !location) return null;

    const visited = new Set(state.visitedLocations ?? []);
    const resolvePortrait = (rel?: string): string | null =>
        rel && assetUrl && resolveCampaignAsset(template.id, rel) ? assetUrl(template.id, rel) : null;

    const fightingNpcIds = new Set(
        state.combat?.active
            ? state.combat.enemies.filter(e => e.hp > 0 && e.npcId).map(e => e.npcId!)
            : [],
    );
    const npcs = npcsAtLocation(state, template, location.id)
        .filter(r => r.state.status === 'alive' && !fightingNpcIds.has(r.npc.id))
        .map(({ npc: n, state: s }) => {
            const portraitUrl = resolvePortrait(n.portrait);
            return {
                id: n.id,
                name: n.name,
                role: n.role,
                ...(portraitUrl ? { portraitUrl } : {}),
                ...(s.hostile ? { hostile: true } : {}),
            };
        });
    const talkingTo = state.engagedNpc
        ? template.npcs.find(n => n.id === state.engagedNpc!.npcId)?.name ?? null
        : null;
    const pictures: Record<string, string> = {};
    if (pictureUrl) {
        for (const place of template.locations) {
            if (place.id !== location.id && !visited.has(place.id)) continue;
            const url = pictureUrl(template.id, place.id);
            if (url) pictures[place.name] = url;
        }
    }

    const portraits: Record<string, string> = {};
    if (assetUrl) {
        // First, expose portraits for NPCs and encounter enemies at visited locations (including current).
        const fallbackBySrd = new Map<string, string>();
        for (const place of template.locations) {
            if (place.id !== location.id && !visited.has(place.id)) continue;
            for (const npcId of place.npcs ?? []) {
                const npc = template.npcs.find(n => n.id === npcId);
                const url = resolvePortrait(npc?.portrait);
                if (npc && url) {
                    portraits[npc.name.toLowerCase()] = url;
                    portraits[npc.id.toLowerCase()] = url;
                }
            }
            for (const enemy of place.encounter?.enemies ?? []) {
                const url = resolvePortrait(enemy.portrait);
                if (!url) continue;
                const nameKey = enemy.name.toLowerCase();
                portraits[nameKey] = url;
                if (enemy.srd_index) {
                    const srdKey = enemy.srd_index.toLowerCase();
                    if (nameKey === srdKey || !fallbackBySrd.has(srdKey)) fallbackBySrd.set(srdKey, url);
                }
            }
        }
        for (const [srdKey, url] of fallbackBySrd) {
            if (!(srdKey in portraits)) portraits[srdKey] = url;
        }

        // Also match any currently active enemies (e.g. spawned via spawn_enemies/load_encounter
        // before visiting their room) against the template's encounter portraits.
        const activeEnemies = [...(state.enemies ?? []), ...(state.combat?.enemies ?? [])];
        if (activeEnemies.length > 0) {
            const templateEnemies = template.locations.flatMap(l => l.encounter?.enemies ?? []);
            for (const active of activeEnemies) {
                const base = baseEnemyKey(active.name);
                const srd = active.srd_index?.toLowerCase();
                const match = templateEnemies.find(e => e.portrait && e.name.toLowerCase() === active.name.toLowerCase())
                    ?? templateEnemies.find(e => e.portrait && e.name.toLowerCase() === base)
                    ?? (srd ? templateEnemies.find(e => e.portrait && e.srd_index?.toLowerCase() === srd && e.name.toLowerCase() === srd)
                        ?? templateEnemies.find(e => e.portrait && e.srd_index?.toLowerCase() === srd) : undefined);
                const url = resolvePortrait(match?.portrait);
                if (!url) continue;
                portraits[active.name.toLowerCase()] = url;
                if (!(base in portraits)) portraits[base] = url;
                if (srd && !(srd in portraits)) portraits[srd] = url;
            }
        }
    }

    return {
        adventure: template.name,
        location: { id: location.id, name: location.name, type: location.type },
        exits: location.connections.map(id => ({
            id,
            name: template.locations.find(l => l.id === id)?.name ?? id,
            visited: visited.has(id),
        })),
        npcs,
        talkingTo,
        pictures,
        ...(Object.keys(portraits).length > 0 ? { portraits } : {}),
    };
}
