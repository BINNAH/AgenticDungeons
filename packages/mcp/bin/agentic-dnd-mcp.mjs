#!/usr/bin/env node
// Launches the MCP server from its TypeScript source. tsx is resolved from
// this package, so this works from any working directory:
//   node /path/to/AgenticDnD/packages/mcp/bin/agentic-dnd-mcp.mjs
import { register } from 'tsx/esm/api';

register();
await import('../src/main.ts');
