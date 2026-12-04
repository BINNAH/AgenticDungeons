/**
 * The AgenticDungeons MCP server.
 *
 * The client's model is the Dungeon Master. It gets the engine's actions as
 * tools (the same ones the chat app's DM calls), plus setup tools for
 * campaigns and characters, and a `play` prompt with the full DM brief.
 *
 * One server instance is one table: it remembers the open campaign and who is
 * at the keyboard (see seat.ts) in memory. Game state lives in the database,
 * so it survives restarts and is shared with the web app when both use the
 * same file.
 */
import {
    CHARACTER_CREATION_CLASSES, CHARACTER_CREATION_NOTE, FIGHTING_STYLES, FIGHTING_STYLE_NOTE,
    getCreationClass, getFightingStyle, getFightingStyleDef, buildStateNote, dmActions, getCampaignTemplate,
    listCampaignTemplates, startCampaignFromTemplate, suggestStats,
    type ActionContext, type Campaign, type CampaignCharacter, type Character, type CharacterStats,
    type FightingStyle, type GameAction, type GameDB, type NpcBrain,
} from '@agentic-dungeons/engine';
import {
    CLIENT_CAPABILITIES_META_KEY, McpServer, fromJsonSchema, inputRequired, inputResponse,
    type CallToolResult, type ClientCapabilities, type InputRequiredResult, type ServerContext, type ToolAnnotations,
} from '@modelcontextprotocol/server';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import pkg from '../package.json' with { type: 'json' };
import { SERVER_INSTRUCTIONS, describeGame, playBrief } from './briefing';
import { errorResult, textResult, toToolResult } from './results';
import { SEAT_KEY, awayFor, partyPlayers, seatFromAnswer, seatQuestion, turnFor, type Seat } from './seat';

export interface GameMcpOptions {
    db: GameDB;
    /** Decides enemy and ally turns. Without one, NPCs use the engine's built-in fallback attack. */
    npcBrain?: NpcBrain;
    /** A campaign (id or name) to open at startup. */
    campaign?: string;
}

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

/** Engine actions whose results don't need the <game-state> note (they change nothing on the map). */
const NO_STATE_NOTE = new Set(['read_character', 'skill_check', 'roll_dice']);
const READ_ONLY_ACTIONS = new Set(['read_character', 'roll_dice']);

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
    const identity = [c.gender, c.race, c.class].filter(Boolean).join(' ');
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
    class: Type.String({ description: `Choose one of: ${CHARACTER_CREATION_CLASSES.join(', ')}. Other classes are not available yet.` }),
    gender: Type.Optional(Type.String({ description: 'e.g. Male, Female, Non-Binary' })),
    race: Type.Optional(Type.String({ description: 'e.g. Human, Elf, Dwarf, Halfling, Half-Orc, Tiefling' })),
    level: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: 'Default 1' })),
    stats: Type.Optional(Type.Object({
        str: Score('Strength'), dex: Score('Dexterity'), con: Score('Constitution'),
        int: Score('Intelligence'), wis: Score('Wisdom'), cha: Score('Charisma'),
    }, { description: 'Ability scores. Omit to use the standard array (15, 14, 13, 12, 10, 8) arranged for the class.' })),
    appearance: Type.Optional(Type.String({ description: 'What they look like' })),
    backstory: Type.Optional(Type.String({ description: 'Who they are' })),
    fighting_style: Type.Optional(Type.String({
        description: `Fighter only. Choose one of: ${FIGHTING_STYLES.map(s => `${s.id} (${s.name})`).join(', ')}. Defaults to dueling for Fighters.`,
    })),
    join_party: Type.Optional(Type.Boolean({ description: 'Add them to the open campaign\'s party (default true)' })),
});
const PartyAdd = Type.Object({
    character: Type.String({ description: 'Character name or id (from list_characters)' }),
    ai_ally: Type.Optional(Type.Boolean({ description: 'True: an AI-controlled ally whose combat turns run automatically. False: a player character.' })),
});
const PartyRemove = Type.Object({
    character: Type.String({ description: 'Name or id of a character in the party' }),
});
const PlayArgs = Type.Object({
    campaign: Type.Optional(Type.String({ description: 'Campaign to open (name or id). Omit to use the open one.' })),
});

/** A tool handler's answer: a result, or a question for the person (see settleSeat). */
type ToolReturn = CallToolResult | InputRequiredResult;

/** TypeBox schemas carry symbol keys; hand the SDK plain JSON Schema. */
function jsonSchema<S extends TSchema>(schema: S) {
    return fromJsonSchema<Static<S>>(JSON.parse(JSON.stringify(schema)));
}

// ── The server ───────────────────────────────────────────────────────

export function createGameMcpServer(options: GameMcpOptions): McpServer {
    const { db, npcBrain } = options;
    const server = new McpServer(
        { name: 'agentic-dungeons', title: 'AgenticDungeons', version: pkg.version },
        { instructions: SERVER_INSTRUCTIONS },
    );

    /** The table: which campaign is open, and who is at the keyboard (null until settled). */
    let campaignId: string | null = null;
    let seat: Seat | null = null;

    function openCampaign(): Campaign | null {
        if (!campaignId) return null;
        const campaign = db.getCampaign(campaignId);
        if (!campaign) {
            // Deleted elsewhere (e.g. in the web app).
            campaignId = null;
            seat = null;
        }
        return campaign;
    }

    function setCampaign(campaign: Campaign): void {
        campaignId = campaign.id;
        seat = null;
    }

    /** Can this client show the person a form? (Declared per request on the 2026 protocol, per connection before.) */
    function canAsk(ctx: ServerContext): boolean {
        const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
        const caps = (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined)
            ?? server.server.getClientCapabilities();
        const elicitation = caps?.elicitation;
        return !!elicitation && (!!elicitation.form || !elicitation.url);
    }

    /**
     * Settle who is at the keyboard for the open campaign. If the party names
     * its players, ask the person (an elicitation the client answers on a
     * retry of this same call). Returns null once settled, the question to
     * send, or why the call can't go ahead.
     */
    function settleSeat(campaign: Campaign, ctx: ServerContext): { ask: InputRequiredResult } | { stop: string } | null {
        if (seat) return null;
        const players = partyPlayers(party(campaign.id));
        if (players.length === 0) {
            seat = { kind: 'everyone' };
            return null;
        }
        const answer = inputResponse(ctx.mcpReq.inputResponses, SEAT_KEY);
        let retry: string | undefined;
        if (answer.kind === 'elicit') {
            if (answer.action !== 'accept') return { stop: 'Nobody said who is playing. The next game tool asks again.' };
            const read = seatFromAnswer(answer.content, players);
            if ('seat' in read) {
                seat = read.seat;
                return null;
            }
            retry = read.retry;
        } else if (!canAsk(ctx)) {
            seat = { kind: 'unasked' };
            return null;
        }
        return { ask: inputRequired({ inputRequests: { [SEAT_KEY]: inputRequired.elicit(seatQuestion(campaign.name, players, retry)) } }) };
    }

    /** Settle the seat before a game tool runs: null to go ahead, or what to return instead. */
    function seated(campaign: Campaign, ctx: ServerContext): ToolReturn | null {
        const settled = settleSeat(campaign, ctx);
        if (!settled) return null;
        return 'ask' in settled ? settled.ask : errorResult(settled.stop);
    }

    const findCampaign = (query: string) =>
        pick(db.listCampaigns(), query, 'campaign', 'list_campaigns shows them; new_campaign starts one.');

    const party = (id: string): CampaignCharacter[] => db.getCampaignCharacters(id).filter(c => c.is_active);

    const NO_CAMPAIGN = errorResult('No campaign is open. Call open_campaign (list_campaigns shows them) or new_campaign first.');

    function tool<S extends TSchema>(
        name: string,
        config: { title: string; description: string; input: S; annotations: ToolAnnotations },
        handler: (args: Static<S>, ctx: ServerContext) => ToolReturn | Promise<ToolReturn>,
    ): void {
        server.registerTool(name, {
            title: config.title,
            description: config.description,
            inputSchema: jsonSchema(config.input),
            annotations: config.annotations,
        }, async (args, ctx) => {
            try {
                return await handler(args, ctx);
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
            const members = c.characters.filter(m => m.is_active).map(m => (m.player ? `${m.name} (${m.player})` : m.name));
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
        seat = { kind: 'everyone' }; // nobody has a character in it yet
        return textResult(`Started "${campaign.name}" [${campaign.id}] and opened it.

${describeGame(db, campaign, seat)}

Next: create_character (or add_to_party for existing characters), then use the "play" prompt or set the scene.`);
    });

    tool('open_campaign', {
        title: 'Open campaign',
        description: 'Open a saved campaign for play. If its party names players, the person at this keyboard is asked who they are; opening again asks again. Returns where things stand.',
        input: CampaignRef,
        annotations: WRITE,
    }, ({ campaign: query }, ctx) => {
        const found = findCampaign(query);
        if (!found.item) return errorResult(found.error);
        setCampaign(found.item);
        const settled = settleSeat(found.item, ctx);
        if (settled && 'ask' in settled) return settled.ask;
        const note = settled ? `\n\n${settled.stop}` : '';
        return textResult(describeGame(db, found.item, seat) + note);
    });

    tool('get_game_state', {
        title: 'Game state',
        description: 'Where things stand in the open campaign: location and exits, NPCs, loot, combat and turn order, party HP, the DM-only description of the current location, and which characters the person at this keyboard plays.',
        input: Empty,
        annotations: READ,
    }, (_args, ctx) => {
        const campaign = openCampaign();
        if (!campaign) return NO_CAMPAIGN;
        const settled = settleSeat(campaign, ctx);
        if (settled && 'ask' in settled) return settled.ask;
        return textResult(describeGame(db, campaign, seat));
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
        const charClass = getCreationClass(args.class);
        if (!charClass) return errorResult(CHARACTER_CREATION_NOTE);
        let fightingStyle: FightingStyle | undefined;
        if (args.fighting_style !== undefined) {
            const parsed = getFightingStyle(args.fighting_style);
            if (!parsed) return errorResult(FIGHTING_STYLE_NOTE);
            fightingStyle = parsed;
        }
        const campaign = openCampaign();
        const join = args.join_party !== false && campaign !== null;
        if (join && party(campaign!.id).some(c => c.name.toLowerCase() === name.toLowerCase())) {
            return errorResult(`The party already has a ${name}. Pick another name, or set join_party to false.`);
        }

        const created = db.createCharacter({
            name,
            class: charClass,
            gender: args.gender?.trim() || undefined,
            race: args.race?.trim() || undefined,
            level: args.level ?? 1,
            stats: args.stats ?? suggestStats(charClass),
            appearance: args.appearance?.trim() || undefined,
            backstory: args.backstory?.trim() || undefined,
            fighting_style: fightingStyle,
        });
        if (join) db.addCharacterToCampaign(campaign!.id, created.id);
        // You made them, you play them.
        const player = join && seat?.kind === 'player' ? seat.name : null;
        if (player) db.setCharacterPlayer(campaign!.id, created.id, player);

        const joined = join
            ? `Joined the party of "${campaign!.name}"${player ? `, played by ${player}` : ''}.`
            : campaign ? 'Not added to a party (join_party was false).' : 'No campaign is open, so they\'re not in a party yet: use add_to_party after opening one.';
        const styleDef = getFightingStyleDef(created.fighting_style);
        const styleLine = styleDef ? `\nFighting Style: ${styleDef.name} — ${styleDef.summary}` : '';
        return textResult(`Created ${describeCharacter(created)} [${created.id}].\n${formatStats(created.stats)}${styleLine}\n${joined}`);
    });

    tool('add_to_party', {
        title: 'Add to party',
        description: 'Add a saved character to the open campaign\'s party, or switch a party member between player character and AI-controlled ally. Characters belong to one campaign at a time: open their current campaign and remove_from_party before moving them. First-time members recover fully during new campaign setup.',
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
            const player = seat?.kind === 'player' && ai_ally !== true ? seat.name : null;
            if (player) db.setCharacterPlayer(campaign.id, c.id, player);
            lines.push(`${c.name} joined the party of "${campaign.name}"${player ? `, played by ${player}` : ''}.`);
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
        description: 'Take a character out of the open campaign\'s party so they can join another campaign. The character itself is kept. Finish combat before leaving.',
        input: PartyRemove,
        annotations: WRITE,
    }, ({ character }) => {
        const campaign = openCampaign();
        if (!campaign) return NO_CAMPAIGN;
        const found = pick(party(campaign.id), character, 'party member', 'get_game_state lists the party.');
        if (!found.item) return errorResult(found.error);
        db.removeCharacterFromCampaign(campaign.id, found.item.id);
        return textResult(`${found.item.name} left the party of "${campaign.name}".`);
    });

    // ── The DM's tools: the engine's list, the same one the app's DM gets ──

    for (const action of dmActions as GameAction<TSchema>[]) {
        tool(action.name, {
            title: action.label,
            description: action.description,
            input: action.parameters,
            annotations: READ_ONLY_ACTIONS.has(action.name) ? READ : WRITE,
        }, async (params, mcpCtx) => {
            const campaign = openCampaign();
            if (!campaign) return NO_CAMPAIGN;
            const wait = seated(campaign, mcpCtx);
            if (wait) return wait;
            const members = party(campaign.id);
            const playerAway = awayFor(seat!, members);
            const ctx: ActionContext = { db, campaignId: campaign.id, turn: turnFor(seat!, members), npcBrain, playerAway };
            const result = await action.execute(ctx, params);
            return toToolResult(result, NO_STATE_NOTE.has(action.name) ? undefined : buildStateNote(db, campaign.id, playerAway));
        });
    }

    // ── The DM brief ─────────────────────────────────────────────────

    server.registerPrompt('play', {
        title: 'Play: be the Dungeon Master',
        description: 'The DM rules, the adventure, the party, and where things stand. Optionally opens a campaign first.',
        argsSchema: jsonSchema(PlayArgs),
    }, ({ campaign: query }, ctx) => {
        let note = '';
        if (query?.trim()) {
            const found = findCampaign(query);
            if (found.item) setCampaign(found.item);
            else note = `\n\n(Couldn't open "${query}": ${found.error})`;
        }
        const campaign = openCampaign();
        if (campaign) {
            const settled = settleSeat(campaign, ctx);
            if (settled && 'ask' in settled) return settled.ask;
            if (settled) note += `\n\n${settled.stop}`;
        }
        return {
            description: 'Dungeon Master brief',
            messages: [{ role: 'user', content: { type: 'text', text: playBrief(db, campaign, seat) + note } }],
        };
    });

    if (options.campaign) {
        const found = findCampaign(options.campaign);
        if (found.item) setCampaign(found.item);
        else console.error(`[agentic-dungeons-mcp] ${found.error}`);
    }

    return server;
}
