import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { GameDB, allActions, setRandomSource } from '@agentic-dnd/engine';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createDndMcpServer, type DndMcpOptions } from '../src';

const SETUP_TOOLS = [
    'list_adventures', 'list_campaigns', 'new_campaign', 'open_campaign', 'get_game_state',
    'list_characters', 'create_character', 'add_to_party', 'remove_from_party',
    'begin_player_turn', 'end_player_turn', 'roll_dice',
];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
});

/** An MCP client connected in memory to a server over a fresh database. */
async function connect(options: Partial<DndMcpOptions> = {}) {
    const db = options.db ?? new GameDB(':memory:');
    const server = createDndMcpServer({ ...options, db });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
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
async function goblinCave() {
    const t = await connect();
    await t.call('new_campaign', { adventure: 'goblin' });
    await t.call('create_character', { name: 'Aria', class: 'fighter', race: 'Human' });
    await t.call('create_character', { name: 'Bram', class: 'wizard', race: 'Elf' });
    return t;
}

describe('MCP server', () => {
    it('offers every engine action plus the setup tools, with plain JSON Schema inputs', async () => {
        const { client } = await connect();
        const { tools } = await client.listTools();
        const names = tools.map(t => t.name);
        expect(names).toEqual(expect.arrayContaining([...SETUP_TOOLS, ...allActions.map(a => a.name)]));
        expect(names).toHaveLength(SETUP_TOOLS.length + allActions.length);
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
        expect(bad.text).toContain('Classes: Barbarian');
    });

    it('moves the party and appends the game state to game tool results', async () => {
        const { call } = await goblinCave();
        const r = await call('move_to', { location: 'forest_trail' });
        expect(r.isError).toBe(false);
        expect(r.text).toMatch(/<game-state>\nLocation: Forest Trail/);
        expect(r.text).toContain('Party: Aria 12/12 HP, Bram 8/8 HP.');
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

    it('applies table rules for a player turn, and GM mode lifts them', async () => {
        const { call } = await goblinCave();
        const begun = await call('begin_player_turn', { characters: ['aria'], player: 'Sam' });
        expect(begun.text).toContain('Player turn: Sam, playing Aria');

        const other = await call('unit_action', { character_name: 'Bram', action_type: 'dodge' });
        expect(other.text).toContain("Can't act for Bram: this message is from Sam");

        expect((await call('move_to', { location: 'forest_trail' })).text).toContain('Location: Forest Trail');
        expect((await call('move_to', { location: 'cave_entrance' })).text).toContain('already moved once');
        expect((await call('get_game_state')).text).toContain('move used');

        await call('end_player_turn');
        expect((await call('move_to', { location: 'cave_entrance' })).text).toContain('Location: Cave Entrance');
    });

    it('names the party when a player turn names someone else', async () => {
        const { call } = await goblinCave();
        const r = await call('begin_player_turn', { characters: ['Nobody'] });
        expect(r.isError).toBe(true);
        expect(r.text).toContain('The party: Aria, Bram');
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

    it('notices when the open campaign was deleted elsewhere', async () => {
        const { call, db } = await goblinCave();
        db.deleteCampaign(db.listCampaigns()[0].id);
        const r = await call('get_game_state');
        expect(r.isError).toBe(true);
        expect(r.text).toContain('No campaign is open');
    });

    it('rolls free dice and explains bad notation', async () => {
        const { call } = await connect();
        expect((await call('roll_dice', { formula: '2d6+3' })).text).toMatch(/Total: \d+/);
        const bad = await call('roll_dice', { formula: 'banana' });
        expect(bad.isError).toBe(true);
        expect(bad.text).toContain('2d6+3');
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
        const dataDir = mkdtempSync(join(tmpdir(), 'agentic-dnd-mcp-'));
        const launcher = fileURLToPath(new URL('../bin/agentic-dnd-mcp.mjs', import.meta.url));
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [launcher],
            cwd: dataDir,
            env: { ...process.env, AGENTIC_DND_DATA: dataDir, AGENTIC_DND_DEBUG: '1' } as Record<string, string>,
            stderr: 'pipe',
        });
        const client = new Client({ name: 'stdio-test', version: '0' });
        const errors: Error[] = [];
        client.onerror = err => errors.push(err);
        try {
            await client.connect(transport);
            const { tools } = await client.listTools();
            expect(tools).toHaveLength(SETUP_TOOLS.length + allActions.length);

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
