/**
 * What the players can see of where they are: the location, its exits, and
 * who is there. Clients show it next to the chat.
 *
 * Derived from the campaign template and the game state. It deliberately
 * leaves out the DM-only parts of a template (notes, encounters, loot, NPC
 * dialogue), so it is safe to send to every player.
 */
import { getCampaignTemplate, type GameState } from '@agentic-dungeons/engine';

export interface SceneView {
    /** The adventure (campaign template) name. */
    adventure: string;
    location: { id: string; name: string; type: string };
    exits: { id: string; name: string; visited: boolean }[];
    npcs: { id: string; name: string; role: string }[];
    /** The NPC the party is talking to, if any. */
    talkingTo: string | null;
    /**
     * Pictures of the places the party has been (and is), by location name.
     * Never places ahead: those may already be painted, but they'd spoil the way.
     */
    pictures: Record<string, string>;
}

/** Where a location's picture is served from, or null when it has none (yet). */
export type PictureUrl = (templateId: string, locationId: string) => string | null;

/** The scene for a game state, or null when the campaign has no template location. */
export function describeScene(state: GameState, pictureUrl?: PictureUrl): SceneView | null {
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === state.currentLocationId);
    if (!template || !location) return null;

    const visited = new Set(state.visitedLocations ?? []);
    const npcs = (location.npcs ?? [])
        .map(id => template.npcs.find(n => n.id === id))
        .filter(n => n !== undefined)
        .map(n => ({ id: n.id, name: n.name, role: n.role }));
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
    };
}
