import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { GameDB, dmActions, setRandomSource } from '@agentic-dungeons/engine';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createGameMcpServer, type GameMcpOptions } from '../src';

const SETUP_TOOLS = [
    'list_adventures', 'list_campaigns', 'new_campaign', 'open_campaign', 'get_game_state',
    'list_characters', 'create_character', 'add_to_party', 'remove_from_party',
];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
});

/** What the person answers when the server asks them something (an elicitation). */
interface Question {
    message: string;
    requestedSchema: { properties: Record<string, { enum?: string[] }> };
}
type Answer = { action: 'accept'; content: Record<string, string> } | { action: 'decline' | 'cancel' };

interface ConnectOptions extends Partial<GameMcpOptions> {
    /** Answers the server's questions; without it, the client can't be asked anything. */
    ask?: (question: Question) => Answer;
    /** 'auto' negotiates the 2026 protocol (questions ride on retried calls); default is the 2025 handshake. */
    protocol?: 'legacy' | 'auto';
}

/** An MCP client connected in memory to a server over a fresh database. */
async function connect(options: ConnectOptions = {}) {
    const { ask, protocol, ...serverOptions } = options;
    const db = serverOptions.db ?? new GameDB(':memory:');
    const server = createGameMcpServer({ ...serverOptions, db });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' }, {
        capabilities: ask ? { elicitation: {} } : {},
        versionNegotiation: { mode: protocol ?? 'legacy' },
    });
    if (ask) {
        client.setRequestHandler('elicitation/create', async request => ask(request.params as unknown as Question));
    }
    await client.connect(clientSide);
    cleanups.push(async () => {
        await client.close();
        await server.close();
        db.close();
    });

    async function call(name: string, args: Record<string, unknown> = {}) {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content as { type: string; text?: string }[]).map(c => c.text ?? '').join('\n');
        return { text, isError: result.isError === true };
    }
    return { db, client, call };
}

/** A goblin-cave campaign with Aria (fighter) and Bram (wizard) in the party. */
async function goblinCave(options: ConnectOptions = {}) {
    const t = await connect(options);
    await t.call('new_campaign', { adventure: 'goblin' });
    await t.call('create_character', { name: 'Aria', class: 'fighter', race: 'Human' });
    await t.call('create_character', { name: 'Bram', class: 'wizard', race: 'Elf' });
    return t;
}

/** The goblin cave as the web app left it: Alice plays Aria, Bob plays Bram. Not yet reopened. */
async function sharedCave(options: ConnectOptions = {}) {
    const t = await goblinCave(options);
    const campaignId = t.db.listCampaigns()[0].id;
    const [aria, bram] = t.db.getCampaignCharacters(campaignId);
    t.db.setCharacterPlayer(campaignId, aria.id, 'Alice');
    t.db.setCharacterPlayer(campaignId, bram.id, 'Bob');
    return { ...t, campaignId, aria, bram };
}

/** Answers every question with this choice (and name), counting the questions. */
function answering(player: string, name?: string) {
    const asked: Question[] = [];
    const ask = (q: Question): Answer => {
        asked.push(q);
        return { action: 'accept', content: name ? { player, name } : { player } };
    };
    return { asked, ask };
}

describe('MCP server', () => {
    it('offers the DM tools the app gets plus the setup tools, with plain JSON Schema inputs', async () => {
        const { client } = await connect();
        const { tools } = await client.listTools();
        const names = tools.map(t => t.name);
        expect(names).toEqual(expect.arrayContaining([...SETUP_TOOLS, ...dmActions.map(a => a.name)]));
        expect(names).toHaveLength(SETUP_TOOLS.length + dmActions.length);
        for (const tool of tools) expect(tool.inputSchema.type).toBe('object');
        expect(tools.find(t => t.name === 'read_character')?.annotations?.readOnlyHint).toBe(true);
        expect(client.getInstructions()).toContain('You are the Dungeon Master');
    });

    it('refuses game tools until a campaign is open, and says how to open one', async () => {
        const { call } = await connect();
        const r = await call('move_to', { location: 'forest_trail' });
        expect(r.isError).toBe(true);
        expect(r.text).toContain('open_campaign');
    });

    it('rejects arguments that do not match the action schema before the engine runs', async () => {
        const { call } = await goblinCave();
        const r = await call('spawn_enemies', { enemies: [{ monster: 'goblin' }] });
        expect(r.isError).toBe(true);
        expect(r.text).toMatch(/name/);
    });

    it('starts an adventure and creates characters with stats suggested for their class', async () => {
        const { call, db } = await connect();
        const started = await call('new_campaign', { adventure: 'goblin' });
        expect(started.text).toContain('Location: Millhaven');
        expect(started.text).toContain('The party is empty');

        const aria = await call('create_character', { name: 'Aria', class: 'fighter' });
        expect(aria.text).toContain('level 1 Fighter');
        expect(aria.text).toContain('STR 15 (+2)');
        expect(aria.text).toContain('Joined the party');

        const campaign = db.listCampaigns()[0];
        expect(db.getCampaignCharacters(campaign.id).map(c => c.name)).toEqual(['Aria']);
        expect((await call('list_characters')).text).toContain('In: The Goblin Cave (open)');

        const bad = await call('create_character', { name: 'Zed', class: 'witch' });
        expect(bad.isError).toBe(true);
        expect(bad.text).toContain('Fighter, Rogue, Wizard, Cleric, Barbarian');
    });

    it('offers only the focused creation roster and refuses other classes without changing the party', async () => {
        const { call, client, db } = await connect();
        await call('new_campaign', { adventure: 'goblin' });
        const campaign = db.listCampaigns()[0];
        const { tools } = await client.listTools();
        const creation = tools.find(t => t.name === 'create_character')!;
        expect(creation.inputSchema.required).toContain('class');
        expect(JSON.stringify(creation.inputSchema.properties?.class)).toContain('Fighter, Rogue, Wizard, Cleric, Barbarian');
        expect(JSON.stringify(creation.inputSchema.properties?.class)).not.toContain('Paladin');
        expect(JSON.stringify(creation.inputSchema.properties?.fighting_style)).toContain('dueling');

        for (const cls of ['Fighter', 'Rogue', 'Wizard', 'Cleric', 'Barbarian']) {
            const made = await call('create_character', { name: `Roster ${cls}`, class: ` ${cls.toUpperCase()} ` });
            expect(made.isError).toBe(false);
            expect(made.text).toContain(`level 1 ${cls}`);
        }
        const before = db.getCampaignCharacters(campaign.id);
        for (const cls of ['Bard', 'Druid', 'Monk', 'Paladin', 'Ranger', 'Sorcerer', 'Warlock', 'witch', '']) {
            const refused = await call('create_character', { name: 'Unavailable hero', class: cls });
            expect(refused.isError).toBe(true);
            expect(refused.text).toContain('Fighter, Rogue, Wizard, Cleric, Barbarian');
        }
        expect((await call('create_character', { name: 'Classless hero' })).isError).toBe(true);
        expect(db.listCharacters()).toHaveLength(5);
        expect(db.getCampaignCharacters(campaign.id)).toEqual(before);
    });

    it('accepts optional fighting_style in create_character and rejects invalid values', async () => {
        const { call, db } = await connect();
        await call('new_campaign', { adventure: 'goblin' });

        const defaulted = await call('create_character', { name: 'Aria', class: 'Fighter' });
        expect(defaulted.isError).toBe(false);
        expect(defaulted.text).toContain('Fighting Style: Dueling');
        expect(db.listCharacters().find(c => c.name === 'Aria')?.fighting_style).toBe('dueling');

        const defender = await call('create_character', { name: 'Bastion', class: 'Fighter', fighting_style: 'defense' });
        expect(defender.isError).toBe(false);
        expect(defender.text).toContain('Fighting Style: Defense');
        const bastion = db.listCharacters().find(c => c.name === 'Bastion')!;
        expect(bastion.fighting_style).toBe('defense');
        expect(bastion.ac).toBe(19);

        const barb = await call('create_character', { name: 'Grog', class: 'Barbarian' });
        expect(barb.isError).toBe(false);
        const grog = db.listCharacters().find(c => c.name === 'Grog')!;
        expect(grog.hp_max).toBe(14);
        expect(grog.ac).toBe(13);
        expect(grog.fighting_style).toBeNull();

        const bad = await call('create_character', { name: 'BadStyle', class: 'Fighter', fighting_style: 'bogus' });
        expect(bad.isError).toBe(true);
        expect(bad.text).toContain('Fighting Style');
        expect(db.listCharacters().find(c => c.name === 'BadStyle')).toBeUndefined();
    });

    it('moves the party and appends the game state to game tool results', async () => {
        const { call } = await goblinCave();
        const r = await call('move_to', { location: 'forest_trail' });
        expect(r.isError).toBe(false);
        expect(r.text).toMatch(/<game-state>\nLocation: Forest Trail/);
        expect(r.text).toContain('Party: Aria 12/12 HP, Bram 8/8 HP.');
    });

    it('requires an attack target over MCP without spending the action or requiring targets for dodge', async () => {
        const { db, call } = await goblinCave();
        const restore = setRandomSource(() => 0.6);
        cleanups.push(restore);
        await call('spawn_enemies', { enemies: [{ name: 'goblin' }] });
        const campaignId = db.listCampaigns()[0].id;
        const before = db.loadGameState(campaignId);
        for (const target of [undefined, '', ' \t ']) {
            const refused = await call('unit_action', {
                character_name: 'Aria', action_type: 'attack', ...(target === undefined ? {} : { target }),
            });
            expect(refused.isError).toBe(true);
            expect(db.loadGameState(campaignId)).toEqual(before);
        }
        const dodge = await call('unit_action', { character_name: 'Aria', action_type: 'dodge' });
        expect(dodge.isError).toBe(false);
        expect(dodge.text).toContain('Aria takes the Dodge action');
        const attack = await call('unit_action', { character_name: 'Aria', action_type: 'attack', target: 'Goblin' });
        expect(attack.isError).toBe(false);
        expect(attack.text).toContain('COMBAT BEGINS');
        // The goblin wins initiative; Aria chooses again after seeing its turn.
        const resolved = await call('unit_action', { character_name: 'Aria', action_type: 'attack', target: 'Goblin' });
        expect(resolved.isError).toBe(false);
        expect(resolved.text).toContain('Aria attacks Goblin');
    });

    it('returns readable combat summaries instead of the event JSON', async () => {
        const { call } = await goblinCave();
        const restore = setRandomSource(() => 0.6);
        cleanups.push(restore);
        await call('spawn_enemies', { enemies: [{ name: 'goblin' }] });
        const r = await call('unit_action', { character_name: 'Aria', action_type: 'attack', target: 'Goblin' });
        expect(r.text).not.toContain('<!--COMBAT_EVENTS-->');
        expect(r.text).toContain('COMBAT BEGINS');
        expect(r.text).toMatch(/COMBAT, round \d+\. Turn: /);
    });

    it('lets one person play everyone when the party names no players, without asking', async () => {
        const { asked, ask } = answering('Game master (every character)');
        const { call } = await goblinCave({ ask });
        expect((await call('get_game_state')).text).toContain('Players: the person at this keyboard plays every character.');
        expect((await call('unit_action', { character_name: 'Bram', action_type: 'dodge' })).text).toContain('Bram takes the Dodge action');
        // No per-message limits over MCP: the server can't see where messages end.
        await call('move_to', { location: 'forest_trail' });
        expect((await call('move_to', { location: 'cave_entrance' })).text).toContain('Location: Cave Entrance');
        expect(asked).toHaveLength(0);
    });

    for (const protocol of ['legacy', 'auto'] as const) {
        it(`asks who is playing when the party names players, and holds them to their own characters (${protocol} protocol)`, async () => {
            const { asked, ask } = answering('Alice (Aria)');
            const { call } = await sharedCave({ ask, protocol });

            const opened = await call('open_campaign', { campaign: 'goblin' });
            expect(asked).toHaveLength(1);
            expect(asked[0].message).toContain('Who\'s playing "The Goblin Cave" here?');
            expect(asked[0].requestedSchema.properties.player.enum).toEqual(['Alice (Aria)', 'Bob (Bram)', 'Someone new', 'Game master (every character)']);
            expect(opened.text).toContain('Players: Alice is at this keyboard, playing Aria. Bob plays Bram: tools won\'t act for them');

            const refused = await call('unit_action', { character_name: 'Bram', action_type: 'dodge' });
            expect(refused.text).toContain("Can't act for Bram: this message is from Alice");
            expect((await call('trade_with_npc', { character_name: 'Bram', npc: 'brin', action: 'buy', item: 'dagger' })).text).toContain("Can't act for Bram");
            expect((await call('unit_action', { character_name: 'Aria', action_type: 'dodge' })).text).toContain('Aria takes the Dodge action');
            expect(asked).toHaveLength(1); // settled until the campaign is opened again
        });
    }

    it('in combat, the engine plays the turns of players who are not here', async () => {
        const { ask } = answering('Alice (Aria)');
        const { call } = await sharedCave({ ask });
        await call('open_campaign', { campaign: 'goblin' });
        const restore = setRandomSource(() => 0); // every d20 rolls 1: initiative goes by DEX, goblin first
        cleanups.push(restore);
        await call('spawn_enemies', { enemies: [{ name: 'goblin' }] });
        await call('start_combat', { enemy_names: [] });
        expect((await call('get_game_state')).text).toContain('Turn: Aria. Order: Goblin → Aria → Bram (player away: autopilot).');

        const r = await call('unit_action', { character_name: 'Aria', action_type: 'dodge' });
        expect(r.text).toContain("Bram's player isn't here, so Bram fights on autopilot.");
        expect(r.text).toContain("Aria's turn. What do you do?");
    });

    it('lets a game master act for everyone', async () => {
        const { ask } = answering('Game master (every character)');
        const { call } = await sharedCave({ ask });
        expect((await call('open_campaign', { campaign: 'goblin' })).text).toContain('Players: the person at this keyboard is the game master');
        expect((await call('unit_action', { character_name: 'Bram', action_type: 'dodge' })).text).toContain('Bram takes the Dodge action');
    });

    it('seats someone new under their name: their new characters are theirs', async () => {
        const answers: Answer[] = [
            { action: 'accept', content: { player: 'Someone new' } }, // forgot the name
            { action: 'accept', content: { player: 'Someone new', name: 'Cara' } },
        ];
        const asked: Question[] = [];
        const { call, db, campaignId } = await sharedCave({ ask: q => { asked.push(q); return answers.shift()!; } });

        const opened = await call('open_campaign', { campaign: 'goblin' });
        expect(asked).toHaveLength(2);
        expect(asked[1].message).toMatch(/^Type your name to join as someone new\./);
        expect(opened.text).toContain('Players: Cara is at this keyboard, playing nobody yet');

        const made = await call('create_character', { name: 'Cora', class: 'cleric' });
        expect(made.text).toContain('played by Cara');
        expect(db.getCampaignCharacters(campaignId).find(c => c.name === 'Cora')?.player).toBe('Cara');
        expect((await call('unit_action', { character_name: 'Aria', action_type: 'dodge' })).text).toContain("Can't act for Aria");
    });

    it('does nothing when the person declines to say, and asks again on the next game tool', async () => {
        const answers: Answer[] = [{ action: 'decline' }, { action: 'accept', content: { player: 'Bob (Bram)' } }];
        const { call } = await sharedCave({ ask: () => answers.shift()! });

        const opened = await call('open_campaign', { campaign: 'goblin' });
        expect(opened.text).toContain('Nobody said who is playing. The next game tool asks again.');
        expect((await call('unit_action', { character_name: 'Bram', action_type: 'dodge' })).text).toContain('Bram takes the Dodge action');
        expect(answers).toHaveLength(0);
    });

    it('acts for everyone when the client cannot ask, and tells the DM whose characters are whose', async () => {
        const { call } = await sharedCave();
        const r = await call('open_campaign', { campaign: 'goblin' });
        expect(r.text).toContain("Players: this client can't ask who is playing, so tools act for every character. Alice plays Aria; Bob plays Bram");
        expect((await call('list_campaigns')).text).toContain('Party: Aria (Alice), Bram (Bob).');
    });

    it('adds library characters to the party and toggles AI allies', async () => {
        const { call, db } = await goblinCave();
        await call('create_character', { name: 'Cora', class: 'cleric', join_party: false });
        const campaignId = db.listCampaigns()[0].id;
        expect(db.getCampaignCharacters(campaignId).map(c => c.name)).not.toContain('Cora');

        const added = await call('add_to_party', { character: 'cora', ai_ally: true });
        expect(added.text).toContain('Cora joined the party');
        expect(added.text).toContain('AI-controlled ally');
        expect(db.getCampaignCharacters(campaignId).find(c => c.name === 'Cora')?.auto_combat).toBeTruthy();

        const removed = await call('remove_from_party', { character: 'Cora' });
        expect(removed.text).toContain('Cora left the party');
        expect(db.getCampaignCharacters(campaignId).map(c => c.name)).not.toContain('Cora');
    });

    it('asks for an id when a campaign name is ambiguous', async () => {
        const { call } = await connect();
        await call('new_campaign', { adventure: 'goblin_cave' });
        await call('new_campaign', { adventure: 'goblin_cave' });
        const r = await call('open_campaign', { campaign: 'goblin' });
        expect(r.isError).toBe(true);
        expect(r.text).toContain('Several campaigns match');
    });

    it('enforces one campaign and setup recovery through MCP party tools', async () => {
        const { call, db } = await goblinCave();
        const original = db.listCampaigns()[0];
        const bram = db.getCampaignCharacters(original.id).find(c => c.name === 'Bram')!;
        db.setHpCurrent(bram.id, 1);
        db.useSpellSlot(bram.id, 1);
        await call('new_campaign', { name: 'Next adventure' });
        const next = db.listCampaigns().find(c => c.id !== original.id)!;
        const refused = await call('add_to_party', { character: 'Bram', ai_ally: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/already in "The Goblin Cave".*Leave/);
        expect(db.getCampaignCharacters(next.id)).toEqual([]);
        expect(db.getHpCurrent(bram.id)).toBe(1);

        await call('open_campaign', { campaign: original.id });
        expect((await call('remove_from_party', { character: 'Bram' })).isError).toBe(false);
        await call('open_campaign', { campaign: next.id });
        expect((await call('add_to_party', { character: 'Bram' })).isError).toBe(false);
        expect(db.getHpCurrent(bram.id)).toBe(bram.hp_max);
        expect(db.getSpellState(bram.id)!.slots[1].used).toBe(0);
        db.setHpCurrent(bram.id, 1);
        await call('remove_from_party', { character: 'Bram' });
        await call('add_to_party', { character: 'Bram' });
        expect(db.getHpCurrent(bram.id)).toBe(1);

        await call('unit_action', { character_name: 'Bram', action_type: 'dodge' });
        const late = db.createCharacter({ name: 'Late wizard', class: 'Wizard' });
        db.setHpCurrent(late.id, 1);
        db.useSpellSlot(late.id, 1);
        expect((await call('add_to_party', { character: late.id })).isError).toBe(false);
        expect(db.getHpCurrent(late.id)).toBe(1);
        expect(db.getSpellState(late.id)!.slots[1].used).toBe(1);
    });

    it('notices when the open campaign was deleted elsewhere', async () => {
        const { call, db } = await goblinCave();
        db.deleteCampaign(db.listCampaigns()[0].id);
        const r = await call('get_game_state');
        expect(r.isError).toBe(true);
        expect(r.text).toContain('No campaign is open');
    });

    it('rolls free dice and explains bad notation', async () => {
        const { call } = await goblinCave();
        const rolled = await call('roll_dice', { formula: '2d6+3' });
        expect(rolled.text).toMatch(/Total: \d+/);
        expect(rolled.text).not.toContain('<game-state>');
        expect((await call('roll_dice', { formula: 'banana' })).text).toContain('2d6+3');
    });

    it('opens the startup campaign from options', async () => {
        const db = new GameDB(':memory:');
        db.createCampaign({ name: 'Night Market' });
        const { call } = await connect({ db, campaign: 'night' });
        const r = await call('get_game_state');
        expect(r.text).toContain('Campaign: Night Market');
        expect(r.text).toContain('Freeform campaign');
    });

    it('gives the play prompt with the MCP players section, the adventure, and the state', async () => {
        const { client } = await goblinCave();
        const prompt = await client.getPrompt({ name: 'play', arguments: {} });
        const text = (prompt.messages[0].content as { text: string }).text;
        expect(text).toMatch(/^You are the Dungeon Master/);
        expect(text).toContain("You're running this game through an MCP client");
        expect(text).not.toContain('Each player message starts with');
        expect(text).toContain('## Adventure: The Goblin Cave');
        expect(text).toContain('- Aria: level 1 Human Fighter');
        expect(text).toContain('<game-state>');
    });

    it('gives getting-started steps in the play prompt when no campaign is open', async () => {
        const { client } = await connect();
        const prompt = await client.getPrompt({ name: 'play', arguments: {} });
        const text = (prompt.messages[0].content as { text: string }).text;
        expect(text).toContain('No campaign is open');
    });
});

describe('stdio entry point', () => {
    it('runs from any working directory and keeps stdout for the protocol', async () => {
        const dataDir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-mcp-'));
        const launcher = fileURLToPath(new URL('../bin/agentic-dungeons-mcp.mjs', import.meta.url));
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [launcher],
            cwd: dataDir,
            env: { ...process.env, AGENTIC_DUNGEONS_DATA: dataDir, AGENTIC_DUNGEONS_DEBUG: '1' } as Record<string, string>,
            stderr: 'pipe',
        });
        const client = new Client({ name: 'stdio-test', version: '0' });
        const errors: Error[] = [];
        client.onerror = err => errors.push(err);
        try {
            await client.connect(transport);
            const { tools } = await client.listTools();
            expect(tools).toHaveLength(SETUP_TOOLS.length + dmActions.length);

            // Debug logging is on: engine logs must go to stderr, not into the protocol stream.
            await client.callTool({ name: 'new_campaign', arguments: { adventure: 'goblin' } });
            await client.callTool({ name: 'create_character', arguments: { name: 'Aria', class: 'fighter' } });
            const moved = await client.callTool({ name: 'move_to', arguments: { location: 'forest_trail' } });
            expect(JSON.stringify(moved.content)).toContain('Forest Trail');
            expect(errors).toEqual([]);
        } finally {
            await client.close();
            rmSync(dataDir, { recursive: true, force: true });
        }
    }, 30_000);
});
