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
}

/** The scene for a game state, or null when the campaign has no template location. */
export function describeScene(state: GameState): SceneView | null {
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
    };
}
