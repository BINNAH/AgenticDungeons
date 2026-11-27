/**
 * Standalone MCP server over stdio, for Claude Code, Claude Desktop, and any
 * other MCP client.
 *
 * Settings (environment, or a .env in the working directory):
 *   AGENTIC_DUNGEONS_DATA      data folder, shared with the web app (default ./data)
 *   AGENTIC_DUNGEONS_DB        database file (default <data>/game.db)
 *   AGENTIC_DUNGEONS_CAMPAIGN  campaign to open at startup (name or id)
 *   CAMPAIGN_DIRS         extra folders of adventure JSON files (; or , separated)
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { GameDB, addCampaignDir } from '@agentic-dungeons/engine';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createGameMcpServer } from './server';

// stdout carries the protocol. Anything that logs goes to stderr instead.
console.log = console.error;
console.info = console.error;
console.debug = console.error;

try {
    process.loadEnvFile();
} catch {
    // No .env: settings come from the environment.
}

const env = process.env;
const dataDir = resolve(env.AGENTIC_DUNGEONS_DATA || 'data');
const dbPath = env.AGENTIC_DUNGEONS_DB ? resolve(env.AGENTIC_DUNGEONS_DB) : join(dataDir, 'game.db');
mkdirSync(dirname(dbPath), { recursive: true });

for (const dir of (env.CAMPAIGN_DIRS ?? '').split(/[;,]/).map(d => d.trim()).filter(Boolean)) {
    addCampaignDir(dir);
}

const db = new GameDB(dbPath);
const server = createGameMcpServer({ db, campaign: env.AGENTIC_DUNGEONS_CAMPAIGN });

let closed = false;
async function shutdown(): Promise<void> {
    if (closed) return;
    closed = true;
    await server.close().catch(() => {});
    db.close();
    process.exit(0);
}
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await server.connect(new StdioServerTransport());
console.error(`[agentic-dungeons-mcp] ready. Database: ${dbPath}`);
