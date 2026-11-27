#!/usr/bin/env node
// Launches the MCP server from its TypeScript source. tsx is resolved from
// this package, so this works from any working directory:
//   node /path/to/AgenticDungeons/packages/mcp/bin/agentic-dungeons-mcp.mjs
import { register } from 'tsx/esm/api';

register();
await import('../src/main.ts');
