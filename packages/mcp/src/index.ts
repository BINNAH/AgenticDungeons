/**
 * @agentic-dungeons/mcp — the rules engine as an MCP server.
 *
 * `createGameMcpServer({ db })` returns an McpServer; connect it to any
 * transport (stdio in main.ts, or HTTP in a host app).
 */
export { createGameMcpServer, type GameMcpOptions } from './server';
export { DM_PLAYERS_MCP, SERVER_INSTRUCTIONS, describeGame, playBrief } from './briefing';
export { readableText, toToolResult } from './results';
