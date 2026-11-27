/**
 * What the MCP client's model reads: the server instructions, the `play`
 * prompt (the full DM brief), and the get_game_state report.
 *
 * The DM rules come from the engine, shared with the chat app. Only the
 * "Players" section differs: over MCP there are no tagged player messages.
 * Who the person at the keyboard plays is settled when a campaign opens (see
 * seat.ts).
 */
import {
    buildStateNote, buildSystemPrompt, dmRules, getCampaignTemplate,
    type Campaign, type GameDB,
} from '@agentic-dungeons/engine';
import { awayFor, describeSeat, type Seat } from './seat';

export const SERVER_INSTRUCTIONS = `AgenticDungeons: a 5e tabletop rules engine. You are the Dungeon Master; the engine is the source of truth for dice, HP, loot, movement, and enemy turns.
- Setup: list_campaigns then open_campaign, or list_adventures then new_campaign. Then create_character or add_to_party.
- To run a game, use the "play" prompt: it holds the DM rules, the adventure, and the party. get_game_state shows where things stand.
- Never invent dice results, damage, HP, or items: call the tool. Game tool results end with a <game-state> block; trust it over your memory.
- Opening a campaign settles which characters the person at this keyboard plays (the server may ask them directly). Tools act only for those characters; in combat the engine plays absent players' turns.`;

/** The DM rules' "Players" section for MCP clients. */
export const DM_PLAYERS_MCP = `## Players
You're running this game through an MCP client. The person at this keyboard may play one character or several; the "Players" line of get_game_state says which. Act only for those, and when it isn't clear which of them is acting, ask.
Other players' characters act only when their own player says so. In combat, the engine plays their turns while their player is away.
Game tool results end with a <game-state> block: the current truth about location, combat, and the party. Trust it over your memory. Players don't see it; never quote it.`;

/** Where things stand: the <game-state> note, the DM-only description of the current location, and who's playing. */
export function describeGame(db: GameDB, campaign: Campaign, seat: Seat | null): string {
    const state = db.loadGameState(campaign.id);
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const party = db.getCampaignCharacters(campaign.id).filter(c => c.is_active);
    const parts = [`Campaign: ${campaign.name} [${campaign.id}]`];

    if (template) {
        parts.push(`Adventure: ${template.name} (levels ${template.level_range.join('-')})`);
    } else {
        parts.push('Freeform campaign (no map): put enemies in the scene with spawn_enemies or load_encounter; start fights with start_combat or unit_action.');
    }

    parts.push(buildStateNote(db, campaign.id, seat ? awayFor(seat, party) : undefined));

    const location = template?.locations.find(l => l.id === state.currentLocationId);
    if (location) {
        const here = [`Here (DM only): ${location.description}`];
        if (location.dm_notes) here.push(`DM notes: ${location.dm_notes}`);
        parts.push(here.join('\n'));
    }

    if (party.length === 0) {
        parts.push('The party is empty. Before play, create characters with create_character, or add existing ones with add_to_party (list_characters shows them all).');
    }

    parts.push(describeSeat(seat, party));
    return parts.join('\n\n');
}

/** The `play` prompt: the full DM brief for the open campaign, or how to get started. */
export function playBrief(db: GameDB, campaign: Campaign | null, seat: Seat | null): string {
    const rules = dmRules(DM_PLAYERS_MCP);
    if (!campaign) {
        return `${rules}

## Getting started
No campaign is open. Ask the player whether to continue a campaign (list_campaigns, then open_campaign) or start a new one (list_adventures, then new_campaign). Make sure the party has characters (create_character or add_to_party), then set the scene.`;
    }
    const system = buildSystemPrompt(db, campaign, db.getCampaignCharacters(campaign.id), rules);
    return `${system}\n\n## Where things stand\n${describeGame(db, campaign, seat)}`;
}
