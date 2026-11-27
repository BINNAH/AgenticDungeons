/**
 * Engine results → MCP tool results.
 *
 * Engine actions already return MCP-shaped content. One thing changes: combat
 * results carry their events as JSON behind COMBAT_EVENTS_MARKER, for clients
 * that animate dice. An MCP client's model only needs the readable summary
 * that rides along in that payload, so that's what it gets.
 */
import { COMBAT_EVENTS_MARKER, decodeCombatEvents, type ActionResult } from '@agentic-dungeons/engine';
import type { CallToolResult } from '@modelcontextprotocol/server';

/** The readable part of an engine result's text: any prefix, plus the combat summary instead of the event JSON. */
export function readableText(text: string): string {
    const at = text.indexOf(COMBAT_EVENTS_MARKER);
    if (at === -1) return text;
    const prefix = text.slice(0, at).trim();
    const summary = decodeCombatEvents(text.slice(at))?.summary?.trim() ?? '';
    return [prefix, summary].filter(Boolean).join('\n\n');
}

/** An engine action's result for an MCP client, optionally followed by the <game-state> note. */
export function toToolResult(result: ActionResult, stateNote?: string): CallToolResult {
    const text = readableText(result.content.map(c => c.text).join('\n'));
    return textResult(stateNote ? `${text}\n\n${stateNote}` : text);
}

export function textResult(text: string): CallToolResult {
    return { content: [{ type: 'text', text }] };
}

/** A call that couldn't run at all (bad input, nothing selected). Says what to do instead. */
export function errorResult(text: string): CallToolResult {
    return { content: [{ type: 'text', text }], isError: true };
}
