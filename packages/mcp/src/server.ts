/**
 * The AgenticDnD MCP server.
 *
 * The client's model is the Dungeon Master. It gets the engine's actions as
 * tools (the same ones the chat app's DM calls), plus setup tools for
 * campaigns and characters, and a `play` prompt with the full DM brief.
 *
 * One server instance is one table: it remembers the open campaign and the
 * current player turn in memory. Game state lives in the database, so it
 * survives restarts and is shared with the web app when both use the same file.
 */
import {
    CLASS_ABILITY_PRIORITY, allActions, buildStateNote, createPlayerTurn, formatRoll, getCampaignTemplate,
    listCampaignTemplates, roll, startCampaignFromTemplate, suggestStats,
    type ActionContext, type Campaign, type CampaignCharacter, type Character, type CharacterStats,
    type GameAction, type GameDB, type NpcBrain, type PlayerTurn,
} from '@agentic-dnd/engine';
import { McpServer, fromJsonSchema, type CallToolResult, type ToolAnnotations } from '@modelcontextprotocol/server';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import pkg from '../package.json' with { type: 'json' };
import { SERVER_INSTRUCTIONS, describeGame, describeTurn, playBrief } from './briefing';
import { errorResult, textResult, toToolResult } from './results';

export interface DndMcpOptions {
    db: GameDB;
    /** Decides enemy and ally turns. Without one, NPCs use the engine's built-in fallback attack. */
    npcBrain?: NpcBrain;
    /** A campaign (id or name) to open at startup. */
    campaign?: string;
}

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

/** Engine actions whose results don't need the <game-state> note (they change nothing on the map). */
const NO_STATE_NOTE = new Set(['read_character', 'skill_check']);
const READ_ONLY_ACTIONS = new Set(['read_character']);

const CLASSES = Object.keys(CLASS_ABILITY_PRIORITY);
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

// ── Name lookups ─────────────────────────────────────────────────────

type Lookup<T> = { item: T; error?: undefined } | { item?: undefined; error: string };

/** Find by id, then exact name, then name prefix, then substring. Ambiguity is an error that lists the matches. */
function pick<T extends { id: string; name: string }>(items: T[], query: string, what: string, hint: string): Lookup<T> {
    const q = query.trim().toLowerCase();
    const tiers: ((t: T) => boolean)[] = [
        t => t.id.toLowerCase() === q,
        t => t.name.toLowerCase() === q,
        t => t.name.toLowerCase().startsWith(q),
        t => t.name.toLowerCase().includes(q),
    ];
    if (q) {
        for (const match of tiers) {
            const found = items.filter(match);
            if (found.length === 1) return { item: found[0] };
            if (found.length > 1) {
                return { error: `Several ${what}s match "${query}": ${found.map(f => `${f.name} [${f.id}]`).join(', ')}. Use the id.` };
            }
        }
    }
    return { error: `No ${what} matching "${query}". ${hint}` };
}

function formatStats(stats: CharacterStats | null): string {
    if (!stats) return '';
    return (Object.keys(stats) as (keyof CharacterStats)[])
        .map(k => {
            const mod = Math.floor((stats[k] - 10) / 2);
            return `${k.toUpperCase()} ${stats[k]} (${mod >= 0 ? '+' : ''}${mod})`;
        })
        .join(', ');
}

function describeCharacter(c: Character | CampaignCharacter): string {
    const identity = [c.race, c.class].filter(Boolean).join(' ');
    const status = c.died_at != null ? 'DEAD' : `HP ${c.hp_current ?? c.hp_max}/${c.hp_max}, AC ${c.ac}`;
    return `${c.name}: level ${c.level}${identity ? ` ${identity}` : ''}, ${status}`;
}

// ── Schemas for the MCP-only tools ───────────────────────────────────

const Empty = Type.Object({});
const CampaignRef = Type.Object({
    campaign: Type.String({ description: 'Campaign name or id (from list_campaigns)' }),
});
const NewCampaign = Type.Object({
    adventure: Type.Optional(Type.String({ description: 'A ready-made adventure to play (id or name from list_adventures). Omit for a freeform campaign.' })),
    name: Type.Optional(Type.String({ description: 'Campaign name. Required for freeform campaigns; defaults to the adventure name.' })),
    setting: Type.Optional(Type.String({ description: 'Freeform campaigns only: the world and premise, for the DM.' })),
});
const Score = (ability: string) => Type.Integer({ minimum: 1, maximum: 30, description: ability });
const NewCharacter = Type.Object({
    name: Type.String({ minLength: 1, description: 'Character name' }),
    class: Type.Optional(Type.String({ description: `One of: ${CLASSES.map(titleCase).join(', ')}` })),
    race: Type.Optional(Type.String({ description: 'e.g. Human, Elf, Dwarf, Halfling, Half-Orc, Tiefling' })),
    level: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'Default 1' })),
    stats: Type.Optional(Type.Object({
        str: Score('Strength'), dex: Score('Dexterity'), con: Score('Constitution'),
        int: Score('Intelligence'), wis: Score('Wisdom'), cha: Score('Charisma'),
    }, { description: 'Ability scores. Omit to use the standard array (15, 14, 13, 12, 10, 8) arranged for the class.' })),
    appearance: Type.Optional(Type.String({ description: 'What they look like' })),
    backstory: Type.Optional(Type.String({ description: 'Who they are' })),
    join_party: Type.Optional(Type.Boolean({ description: 'Add them to the open campaign\'s party (default true)' })),
});
const PartyAdd = Type.Object({
    character: Type.String({ description: 'Character name or id (from list_characters)' }),
    ai_ally: Type.Optional(Type.Boolean({ description: 'True: an AI-controlled ally whose combat turns run automatically. False: a player character.' })),
});
const PartyRemove = Type.Object({
    character: Type.String({ description: 'Name or id of a character in the party' }),
});
const BeginTurn = Type.Object({
    characters: Type.Array(Type.String(), { minItems: 1, description: 'The character(s) the speaking player controls' }),
    player: Type.Optional(Type.String({ description: 'The player\'s name, for refusal messages. Defaults to the character names.' })),
});
const RollDice = Type.Object({
    formula: Type.String({ description: 'Dice notation, e.g. "1d20", "2d6+3", "4d6kh3" (keep highest 3)' }),
    reason: Type.Optional(Type.String({ description: 'What the roll is for' })),
});
const PlayArgs = Type.Object({
    campaign: Type.Optional(Type.String({ description: 'Campaign to open (name or id). Omit to use the open one.' })),
});

/** TypeBox schemas carry symbol keys; hand the SDK plain JSON Schema. */
function jsonSchema<S extends TSchema>(schema: S) {
    return fromJsonSchema<Static<S>>(JSON.parse(JSON.stringify(schema)));
}

// ── The server ───────────────────────────────────────────────────────

export function createDndMcpServer(options: DndMcpOptions): McpServer {
    const { db, npcBrain } = options;
    const server = new McpServer(
        { name: 'agentic-dnd', title: 'AgenticDnD', version: pkg.version },
        { instructions: SERVER_INSTRUCTIONS },
    );

    /** The table: which campaign is open, and the current player message's allowance. */
    let campaignId: string | null = null;
    let turn: PlayerTurn | null = null;

    function openCampaign(): Campaign | null {
        if (!campaignId) return null;
        const campaign = db.getCampaign(campaignId);
        if (!campaign) {
            // Deleted elsewhere (e.g. in the web app).
            campaignId = null;
            turn = null;
        }
        return campaign;
    }

    function setCampaign(campaign: Campaign): void {
        campaignId = campaign.id;
        turn = null;
    }

    const findCampaign = (query: string) =>
        pick(db.listCampaigns(), query, 'campaign', 'list_campaigns shows them; new_campaign starts one.');

    const party = (id: string): CampaignCharacter[] => db.getCampaignCharacters(id).filter(c => c.is_active);

    const NO_CAMPAIGN = errorResult('No campaign is open. Call open_campaign (list_campaigns shows them) or new_campaign first.');

    function tool<S extends TSchema>(
        name: string,
        config: { title: string; description: string; input: S; annotations: ToolAnnotations },
        handler: (args: Static<S>) => CallToolResult | Promise<CallToolResult>,
    ): void {
        server.registerTool(name, {
            title: config.title,
            description: config.description,
            inputSchema: jsonSchema(config.input),
            annotations: config.annotations,
        }, async args => {
            try {
                return await handler(args);
            } catch (err) {
                return errorResult(`${name} failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        });
    }

    // ── Campaigns ────────────────────────────────────────────────────

    tool('list_adventures', {
        title: 'List adventures',
        description: 'Ready-made adventures (maps, NPCs, encounters, loot) that new_campaign can start.',
        input: Empty,
        annotations: READ,
    }, () => {
        const templates = listCampaignTemplates();
        if (templates.length === 0) return textResult('No adventures installed. new_campaign without an adventure starts a freeform campaign.');
        const lines = templates.map(t => {
            const players = t.recommended_players ? `, ${t.recommended_players} players` : '';
            return `- ${t.name} [${t.id}]: levels ${t.level_range.join('-')}${players}. ${t.description}`;
        });
        return textResult(`Adventures (start one with new_campaign):\n${lines.join('\n')}`);
    });

    tool('list_campaigns', {
        title: 'List campaigns',
        description: 'Saved campaigns with their adventure, location, and party.',
        input: Empty,
        annotations: READ,
    }, () => {
        const campaigns = db.listCampaignsWithCharacters();
        if (campaigns.length === 0) {
            return textResult(`No campaigns yet (database: ${db.connection.name}). Start one with new_campaign; list_adventures shows ready-made adventures.`);
        }
        const lines = campaigns.map(c => {
            const state = db.loadGameState(c.id);
            const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
            const where = template
                ? `${template.name}, at ${template.locations.find(l => l.id === state.currentLocationId)?.name ?? 'the start'}`
                : 'freeform';
            const members = c.characters.filter(m => m.is_active).map(m => m.name);
            const combat = state.combat?.active ? ', IN COMBAT' : '';
            const open = c.id === campaignId ? ' (open)' : '';
            return `- ${c.name} [${c.id}]${open}: ${where}${combat}. Party: ${members.join(', ') || 'none'}.`;
        });
        return textResult(`Campaigns (open one with open_campaign):\n${lines.join('\n')}`);
    });

    tool('new_campaign', {
        title: 'New campaign',
        description: 'Start a campaign and open it. Give an adventure to play a ready-made one (list_adventures), or a name (and setting) for a freeform campaign.',
        input: NewCampaign,
        annotations: WRITE,
    }, ({ adventure, name, setting }) => {
        let campaign: Campaign;
        if (adventure) {
            const found = pick(listCampaignTemplates(), adventure, 'adventure', 'list_adventures shows them.');
            if (!found.item) return errorResult(found.error);
            campaign = startCampaignFromTemplate(db, found.item.id, name)!;
        } else {
            if (!name?.trim()) return errorResult('A freeform campaign needs a name. Or pass adventure to play a ready-made one (list_adventures).');
            campaign = db.createCampaign({ name: name.trim(), setting: setting?.trim() || undefined });
        }
        setCampaign(campaign);
        return textResult(`Started "${campaign.name}" [${campaign.id}] and opened it.

${describeGame(db, campaign, turn)}

Next: create_character (or add_to_party for existing characters), then use the "play" prompt or set the scene.`);
    });

    tool('open_campaign', {
        title: 'Open campaign',
        description: 'Open a saved campaign for play. Returns where things stand.',
        input: CampaignRef,
        annotations: WRITE,
    }, ({ campaign: query }) => {
        const found = findCampaign(query);
        if (!found.item) return errorResult(found.error);
        setCampaign(found.item);
        return textResult(describeGame(db, found.item, turn));
    });

    tool('get_game_state', {
        title: 'Game state',
        description: 'Where things stand in the open campaign: location and exits, NPCs, loot, combat and turn order, party HP, the DM-only description of the current location, and the player turn.',
        input: Empty,
        annotations: READ,
    }, () => {
        const campaign = openCampaign();
        if (!campaign) return NO_CAMPAIGN;
        return textResult(describeGame(db, campaign, turn));
    });

    // ── Characters and the party ─────────────────────────────────────

    tool('list_characters', {
        title: 'List characters',
        description: 'Every saved character, with the campaigns they belong to.',
        input: Empty,
        annotations: READ,
    }, () => {
        const characters = db.listCharacters();
        if (characters.length === 0) return textResult('No characters yet. create_character makes one.');
        const memberOf = new Map<string, string[]>();
        for (const c of db.listCampaignsWithCharacters()) {
            for (const m of c.characters.filter(m => m.is_active)) {
                memberOf.set(m.id, [...(memberOf.get(m.id) ?? []), c.id === campaignId ? `${c.name} (open)` : c.name]);
            }
        }
        const lines = characters.map(c => {
            const campaigns = memberOf.get(c.id);
            return `- ${describeCharacter(c)} [${c.id}]${campaigns ? `. In: ${campaigns.join(', ')}` : ''}`;
        });
        return textResult(`Characters:\n${lines.join('\n')}`);
    });

    tool('create_character', {
        title: 'Create character',
        description: 'Create a character. HP, AC, starting gear, and spells follow from class, level, and stats. Joins the open campaign\'s party unless join_party is false.',
        input: NewCharacter,
        annotations: WRITE,
    }, args => {
        const name = args.name.trim();
        const charClass = args.class?.trim().toLowerCase();
        if (charClass && !CLASS_ABILITY_PRIORITY[charClass]) {
            return errorResult(`Unknown class "${args.class}". Classes: ${CLASSES.map(titleCase).join(', ')}.`);
        }
        const campaign = openCampaign();
        const join = args.join_party !== false && campaign !== null;
        if (join && party(campaign!.id).some(c => c.name.toLowerCase() === name.toLowerCase())) {
            return errorResult(`The party already has a ${name}. Pick another name, or set join_party to false.`);
        }

        const created = db.createCharacter({
            name,
            class: charClass ? titleCase(charClass) : undefined,
            race: args.race?.trim() || undefined,
            level: args.level ?? 1,
            stats: args.stats ?? suggestStats(charClass),
            appearance: args.appearance?.trim() || undefined,
            backstory: args.backstory?.trim() || undefined,
        });
        if (join) db.addCharacterToCampaign(campaign!.id, created.id);

        const joined = join
            ? `Joined the party of "${campaign!.name}".`
            : campaign ? 'Not added to a party (join_party was false).' : 'No campaign is open, so they\'re not in a party yet: use add_to_party after opening one.';
        return textResult(`Created ${describeCharacter(created)} [${created.id}].\n${formatStats(created.stats)}\n${joined}`);
    });

    tool('add_to_party', {
        title: 'Add to party',
        description: 'Add a saved character to the open campaign\'s party, or switch a party member between player character and AI-controlled ally.',
        input: PartyAdd,
        annotations: WRITE,
    }, ({ character, ai_ally }) => {
        const campaign = openCampaign();
        if (!campaign) return NO_CAMPAIGN;
        const members = party(campaign.id);
        const inParty = pick(members, character, 'party member', '');
        const found = inParty.item ? inParty : pick(db.listCharacters(), character, 'character', 'list_characters shows them; create_character makes one.');
        if (!found.item) return errorResult(found.error);
        const c = found.item;

        const lines: string[] = [];
        if (!members.some(m => m.id === c.id)) {
            if (members.some(m => m.name.toLowerCase() === c.name.toLowerCase())) {
                return errorResult(`The party already has a character named ${c.name}. Two would make every tool call ambiguous.`);
            }
            db.addCharacterToCampaign(campaign.id, c.id);
            lines.push(`${c.name} joined the party of "${campaign.name}".`);
        } else if (ai_ally === undefined) {
            lines.push(`${c.name} is already in the party.`);
        }
        if (ai_ally !== undefined) {
            db.setAutoCombat(campaign.id, c.id, ai_ally);
            lines.push(ai_ally
                ? `${c.name} is an AI-controlled ally: their combat turns run automatically.`
                : `${c.name} is a player character: they act when their player says so.`);
        }
        return textResult(lines.join('\n'));
    });

    tool('remove_from_party', {
        title: 'Remove from party',
        description: 'Take a character out of the open campaign\'s party. The character itself is kept.',
        input: PartyRemove,
        annotations: WRITE,
    }, ({ character }) => {
        const campaign = openCampaign();
        if (!campaign) return NO_CAMPAIGN;
        const found = pick(party(campaign.id), character, 'party member', 'get_game_state lists the party.');
        if (!found.item) return errorResult(found.error);
        db.removeCharacterFromCampaign(campaign.id, found.item.id);
        if (turn) turn.characterIds = turn.characterIds.filter(id => id !== found.item.id);
        return textResult(`${found.item.name} left the party of "${campaign.name}".`);
    });

    // ── Player turns ─────────────────────────────────────────────────

    tool('begin_player_turn', {
        title: 'Begin player turn',
        description: 'Apply the multiplayer table rules to one player message, the way the chat app does: tools act only for this player\'s characters, allow one combat action (on that character\'s initiative turn) and one move. Call it again for each new message; end_player_turn returns to GM mode.',
        input: BeginTurn,
        annotations: WRITE,
    }, ({ characters, player }) => {
        const campaign = openCampaign();
        if (!campaign) return NO_CAMPAIGN;
        const members = party(campaign.id);
        const ids: string[] = [];
        for (const query of characters) {
            const found = pick(members, query, 'party member', `The party: ${members.map(m => m.name).join(', ') || 'nobody yet'}.`);
            if (!found.item) return errorResult(found.error);
            if (!ids.includes(found.item.id)) ids.push(found.item.id);
        }
        const names = ids.map(id => members.find(m => m.id === id)!.name);
        turn = createPlayerTurn(player?.trim() || names.join(' & '), ids);

        const state = db.loadGameState(campaign.id);
        const current = state.combat?.active ? state.combat.initiative[state.combat.currentTurn] : undefined;
        const combat = current ? `\nIn combat, it's ${current.name}'s turn.` : '';
        return textResult(`${describeTurn(db, turn)}${combat}`);
    });

    tool('end_player_turn', {
        title: 'End player turn',
        description: 'Back to GM mode: tools can act for any character, with no per-message limits.',
        input: Empty,
        annotations: WRITE,
    }, () => {
        turn = null;
        return textResult(describeTurn(db, null));
    });

    // ── Dice ─────────────────────────────────────────────────────────

    tool('roll_dice', {
        title: 'Roll dice',
        description: 'Roll dice for anything no other tool covers (random tables, a wandering monster check). Attacks, spells, saves, and skill checks have their own tools.',
        input: RollDice,
        annotations: { ...WRITE, readOnlyHint: true },
    }, ({ formula, reason }) => {
        try {
            return textResult(formatRoll(roll(formula, reason)));
        } catch (err) {
            const why = err instanceof Error ? `${err.message}. ` : '';
            return errorResult(`${why}Use dice notation like 1d20, 2d6+3, or 4d6kh3 (keep the highest 3).`);
        }
    });

    // ── The engine's actions ─────────────────────────────────────────

    for (const action of allActions as GameAction<TSchema>[]) {
        tool(action.name, {
            title: action.label,
            description: action.description,
            input: action.parameters,
            annotations: READ_ONLY_ACTIONS.has(action.name) ? READ : WRITE,
        }, async params => {
            const campaign = openCampaign();
            if (!campaign) return NO_CAMPAIGN;
            const ctx: ActionContext = { db, campaignId: campaign.id, turn: turn ?? undefined, npcBrain };
            const result = await action.execute(ctx, params);
            return toToolResult(result, NO_STATE_NOTE.has(action.name) ? undefined : buildStateNote(db, campaign.id));
        });
    }

    // ── The DM brief ─────────────────────────────────────────────────

    server.registerPrompt('play', {
        title: 'Play: be the Dungeon Master',
        description: 'The DM rules, the adventure, the party, and where things stand. Optionally opens a campaign first.',
        argsSchema: jsonSchema(PlayArgs),
    }, ({ campaign: query }) => {
        let note = '';
        if (query?.trim()) {
            const found = findCampaign(query);
            if (found.item) setCampaign(found.item);
            else note = `\n\n(Couldn't open "${query}": ${found.error})`;
        }
        return {
            description: 'Dungeon Master brief',
            messages: [{ role: 'user', content: { type: 'text', text: playBrief(db, openCampaign(), turn) + note } }],
        };
    });

    if (options.campaign) {
        const found = findCampaign(options.campaign);
        if (found.item) setCampaign(found.item);
        else console.error(`[agentic-dnd-mcp] ${found.error}`);
    }

    return server;
}
