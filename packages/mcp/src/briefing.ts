/**
 * What the MCP client's model reads: the server instructions, the `play`
 * prompt (the full DM brief), and the get_game_state report.
 *
 * The DM rules come from the engine, shared with the chat app. Only the
 * "Players" section differs: over MCP there are no tagged player messages,
 * and table rules are opt-in with begin_player_turn.
 */
import {
    buildStateNote, buildSystemPrompt, dmRules, getCampaignTemplate,
    type Campaign, type GameDB, type PlayerTurn,
} from '@agentic-dnd/engine';

export const SERVER_INSTRUCTIONS = `AgenticDnD: a 5e tabletop rules engine. You are the Dungeon Master; the engine is the source of truth for dice, HP, loot, movement, and enemy turns.
- Setup: list_campaigns then open_campaign, or list_adventures then new_campaign. Then create_character or add_to_party.
- To run a game, use the "play" prompt: it holds the DM rules, the adventure, and the party. get_game_state shows where things stand.
- Never invent dice results, damage, HP, or items: call the tool. Game tool results end with a <game-state> block; trust it over your memory.
- begin_player_turn applies the multiplayer table rules to one player message (only their characters act, one combat action, one move). end_player_turn returns to GM mode.`;

/** The DM rules' "Players" section for MCP clients. */
export const DM_PLAYERS_MCP = `## Players
You're running this game through an MCP client. The person you're talking with may play one character, the whole party, or relay several players at a table. When it isn't clear which character is acting, ask.
For table rules, call begin_player_turn with the acting character(s) before resolving each player message. Tools then act only for those characters, allow one combat action (on that character's initiative turn) and one move per message. Without it you're in GM mode and tools can act for anyone.
Game tool results end with a <game-state> block: the current truth about location, combat, and the party. Trust it over your memory. Players don't see it; never quote it.`;

/** The player turn in plain words, for the DM. */
export function describeTurn(db: GameDB, turn: PlayerTurn | null): string {
    if (!turn) return 'Player turn: none (GM mode). Tools can act for any character. Call begin_player_turn to apply table rules to a player message.';
    const names = turn.characterIds.map(id => db.getCharacter(id)?.name ?? id).join(', ');
    return `Player turn: ${turn.speaker}, playing ${names}. Combat action ${turn.actionUsed ? 'used' : 'available'}; move ${turn.moved ? 'used' : 'available'}.`;
}

/** Where things stand: the <game-state> note, plus the DM-only description of the current location. */
export function describeGame(db: GameDB, campaign: Campaign, turn: PlayerTurn | null): string {
    const state = db.loadGameState(campaign.id);
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const parts = [`Campaign: ${campaign.name} [${campaign.id}]`];

    if (template) {
        parts.push(`Adventure: ${template.name} (levels ${template.level_range.join('-')})`);
    } else {
        parts.push('Freeform campaign (no map): put enemies in the scene with spawn_enemies or load_encounter; start fights with start_combat or unit_action.');
    }

    parts.push(buildStateNote(db, campaign.id));

    const location = template?.locations.find(l => l.id === state.currentLocationId);
    if (location) {
        const here = [`Here (DM only): ${location.description}`];
        if (location.dm_notes) here.push(`DM notes: ${location.dm_notes}`);
        parts.push(here.join('\n'));
    }

    const party = db.getCampaignCharacters(campaign.id).filter(c => c.is_active);
    if (party.length === 0) {
        parts.push('The party is empty. Before play, create characters with create_character, or add existing ones with add_to_party (list_characters shows them all).');
    }

    parts.push(describeTurn(db, turn));
    return parts.join('\n\n');
}

/** The `play` prompt: the full DM brief for the open campaign, or how to get started. */
export function playBrief(db: GameDB, campaign: Campaign | null, turn: PlayerTurn | null): string {
    const rules = dmRules(DM_PLAYERS_MCP);
    if (!campaign) {
        return `${rules}

## Getting started
No campaign is open. Ask the player whether to continue a campaign (list_campaigns, then open_campaign) or start a new one (list_adventures, then new_campaign). Make sure the party has characters (create_character or add_to_party), then set the scene.`;
    }
    const system = buildSystemPrompt(db, campaign, db.getCampaignCharacters(campaign.id), rules);
    return `${system}\n\n## Where things stand\n${describeGame(db, campaign, turn)}`;
}
