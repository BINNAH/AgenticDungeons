/**
 * What the players can see of where they are: the location, its exits, and
 * who is there. Clients show it next to the chat.
 *
 * Derived from the campaign template and the game state. It deliberately
 * leaves out the DM-only parts of a template (notes, encounters, loot, NPC
 * dialogue), so it is safe to send to every player.
 */
import {
    getCampaignTemplate, getNpcDisposition, npcsAtLocation, resolveCampaignAsset,
    type GameState, type NpcDisposition,
} from '@agentic-dungeons/engine';

export interface StartLocation {
    id: string;
    name: string;
    type: string;
    description: string;
}

export interface SceneNpcView {
    id: string;
    name: string;
    role: string;
    portraitUrl?: string | null;
    hostile?: boolean;
    disposition?: NpcDisposition;
    attitudeNotes?: string[];
}

export interface SceneMapLocation {
    id: string;
    name: string;
    visited: boolean;
    /** Only populated for visited locations; unvisited frontier exits never reveal room details. */
    type?: 'town' | 'wilderness' | 'dungeon' | 'building';
    description?: string;
    npcs?: SceneNpcView[];
    /** Living enemies currently known to be at this visited location. */
    enemyCount?: number;
    /** Active quest names with an incomplete objective pointing at this visible location. */
    questMarkers?: string[];
}

export interface SceneMapView {
    /** Visited locations plus their direct unvisited frontier exits. */
    locations: SceneMapLocation[];
    /** Undirected connections between visible locations where at least one endpoint is visited. */
    edges: [string, string][];
    /** Total number of locations in this adventure template. */
    totalLocations: number;
}

export interface SceneView {
    /** The adventure (campaign template) name. */
    adventure: string;
    location: { id: string; name: string; type: string; description?: string };
    exits: { id: string; name: string; visited: boolean }[];
    npcs: SceneNpcView[];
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
    /**
     * Fog-of-war adventure map: explored places plus direct unvisited frontier exits.
     */
    map?: SceneMapView;
    /**
     * Resolved URLs for tactical grid background images (keyed by template asset path).
     */
    gridBackgrounds?: Record<string, string>;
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
    const mapNpcsFor = (locationId: string): SceneNpcView[] =>
        npcsAtLocation(state, template, locationId)
            .filter(r => r.state.status === 'alive' && (locationId !== location.id || !fightingNpcIds.has(r.npc.id)))
            .map(({ npc: n, state: s }) => {
                const portraitUrl = resolvePortrait(n.portrait);
                const disposition = getNpcDisposition(s);
                const attitudeNotes = s.attitudeNotes?.length ? [...s.attitudeNotes] : undefined;
                return {
                    id: n.id,
                    name: n.name,
                    role: n.role,
                    ...(portraitUrl ? { portraitUrl } : {}),
                    ...(disposition === 'hostile' ? { hostile: true } : {}),
                    disposition,
                    ...(attitudeNotes ? { attitudeNotes } : {}),
                };
            });

    const npcs = mapNpcsFor(location.id);
    const explored = new Set<string>([...visited, location.id]);

    // Build fog-of-war adventure map: explored locations + their direct unvisited exits.
    const visibleIds = new Set<string>(explored);
    for (const place of template.locations) {
        if (!explored.has(place.id)) continue;
        for (const connId of place.connections) {
            if (template.locations.some(l => l.id === connId)) visibleIds.add(connId);
        }
    }

    const templateQuests = [template.quest, ...(template.quests ?? [])].filter(Boolean);
    const questMarkersByLocation = new Map<string, string[]>();
    const addQuestMarker = (locId: string, questName: string) => {
        const list = questMarkersByLocation.get(locId) ?? [];
        if (!list.includes(questName)) list.push(questName);
        questMarkersByLocation.set(locId, list);
    };
    for (const quest of state.quests ?? []) {
        if (quest.status !== 'active') continue;
        const tpl = templateQuests.find(q => q.id === (quest.templateQuestId ?? quest.id));
        if (!tpl) continue;
        let hasIncompleteTrigger = false;
        for (const obj of quest.objectives) {
            if (obj.done) continue;
            const tplObj = tpl.objectives.find(o => o.id === obj.id);
            const target = tplObj?.trigger?.visitLocation ?? tplObj?.trigger?.clearLocation;
            if (target) {
                hasIncompleteTrigger = true;
                addQuestMarker(target, quest.name);
            }
        }
        // When remaining objectives are turn-in / talk steps, pin the quest giver's location if alive.
        const giverId = quest.giverNpcId ?? tpl.giver;
        const hasPendingTalk = quest.objectives.some(o => !o.done && tpl.objectives.find(t => t.id === o.id)?.type === 'talk');
        if (!hasIncompleteTrigger && hasPendingTalk && giverId && state.npcs?.[giverId]?.status !== 'dead') {
            const giverLoc = template.locations.find(l => l.npcs?.includes(giverId));
            if (giverLoc) addQuestMarker(giverLoc.id, quest.name);
        }
    }

    const mapLocations: SceneMapLocation[] = template.locations
        .filter(place => visibleIds.has(place.id))
        .map(place => {
            const isVisited = explored.has(place.id);
            const markers = questMarkersByLocation.get(place.id);
            if (!isVisited) {
                return {
                    id: place.id,
                    name: place.name,
                    visited: false,
                    ...(markers?.length ? { questMarkers: markers } : {}),
                };
            }
            const placeNpcs = place.id === location.id ? npcs : mapNpcsFor(place.id);
            const livingEnemies = place.id === location.id
                ? ((state.combat?.active ? state.combat.enemies : state.enemies) ?? []).filter(e => e.hp > 0).length
                : (state.enemiesByLocation?.[place.id] ?? []).filter(e => e.hp > 0).length;
            return {
                id: place.id,
                name: place.name,
                visited: true,
                type: place.type,
                description: place.description,
                ...(placeNpcs.length > 0 ? { npcs: placeNpcs } : {}),
                ...(livingEnemies > 0 ? { enemyCount: livingEnemies } : {}),
                ...(markers?.length ? { questMarkers: markers } : {}),
            };
        });

    const seenEdges = new Set<string>();
    const mapEdges: [string, string][] = [];
    for (const place of template.locations) {
        if (!visibleIds.has(place.id)) continue;
        for (const connId of place.connections) {
            if (!visibleIds.has(connId)) continue;
            if (!explored.has(place.id) && !explored.has(connId)) continue;
            const key = place.id < connId ? `${place.id}\0${connId}` : `${connId}\0${place.id}`;
            if (seenEdges.has(key)) continue;
            seenEdges.add(key);
            mapEdges.push([place.id, connId]);
        }
    }

    const map: SceneMapView = {
        locations: mapLocations,
        edges: mapEdges,
        totalLocations: template.locations.length,
    };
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

    const gridBackgrounds: Record<string, string> = {};
    if (assetUrl) {
        const registerGridBg = (rel?: string) => {
            if (!rel || rel in gridBackgrounds) return;
            const url = resolvePortrait(rel);
            if (url) gridBackgrounds[rel] = url;
        };
        for (const place of template.locations) {
            if (place.id !== location.id && !visited.has(place.id)) continue;
            registerGridBg(place.grid?.background);
        }
        registerGridBg(state.combat?.grid?.background);
    }

    return {
        adventure: template.name,
        location: { id: location.id, name: location.name, type: location.type, description: location.description },
        exits: location.connections.map(id => ({
            id,
            name: template.locations.find(l => l.id === id)?.name ?? id,
            visited: visited.has(id),
        })),
        npcs,
        pictures,
        ...(Object.keys(portraits).length > 0 ? { portraits } : {}),
        ...(Object.keys(gridBackgrounds).length > 0 ? { gridBackgrounds } : {}),
        map,
    };
}
