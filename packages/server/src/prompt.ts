/**
 * The DM model's player messages and the transcript clients see.
 *
 * The DM rules, system prompt, and <game-state> note live in the engine
 * (shared with the MCP server) and are re-exported here.
 */
import type { Message } from '@mariozechner/pi-ai';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import { assistantText, assistantThinking } from './llm';
import type { PlayerSpeech, SavedPlayerSpeech } from './tts/player-speech';

export { DM_SYSTEM_PROMPT, buildStateNote, buildSystemPrompt } from '@agentic-dungeons/engine';

/** The text the model receives for a player message. */
export function playerMessageForModel(speaker: string, text: string, stateNote: string): string {
    return `[${speaker}]: ${text}\n\n${stateNote}`;
}

// ── Transcript for clients ───────────────────────────────────────────

export type TranscriptEntry =
    | { kind: 'player'; speaker: string; text: string; timestamp: number; speech?: PlayerSpeech; messageIndex?: number; portraitUrl?: string | null }
    | { kind: 'dm'; text: string; thinking?: string; timestamp: number; messageIndex?: number }
    | { kind: 'tool'; toolCallId?: string; name: string; args: unknown; result: string; isError: boolean; details?: unknown; timestamp: number };

const PLAYER_LINE = /^\[([^\]]+)\]: ([\s\S]*)$/;

/** Turn stored agent messages into what players see: no state blocks, tool calls paired with results. */
export function toTranscript(messages: AgentMessage[], speech: SavedPlayerSpeech[] = []): TranscriptEntry[] {
    const out: TranscriptEntry[] = [];
    const pendingCalls = new Map<string, { name: string; args: unknown }>();

    const speechByIndex = new Map(speech.map(s => [s.messageIndex, s]));
    for (const [messageIndex, m] of (messages as Message[]).entries()) {
        if (m.role === 'user') {
            const raw = typeof m.content === 'string' ? m.content : m.content.map(c => (c.type === 'text' ? c.text : '')).join('');
            const body = raw.replace(/\n*<game-state>[\s\S]*?<\/game-state>\s*$/, '');
            const match = body.match(PLAYER_LINE);
            const saved = speechByIndex.get(messageIndex);
            const metadata = saved && saved.text === (match?.[2] ?? body)
                ? { id: saved.id, characterId: saved.characterId } : undefined;
            out.push({ kind: 'player', speaker: match?.[1] ?? 'Player', text: match?.[2] ?? body, timestamp: m.timestamp, messageIndex,
                ...(metadata ? { speech: metadata, ...(saved?.portraitUrl !== undefined ? { portraitUrl: saved.portraitUrl } : {}) } : {}) });
        } else if (m.role === 'assistant') {
            const text = assistantText(m.content);
            const thinking = assistantThinking(m.content);
            if (text || thinking) out.push({ kind: 'dm', text, ...(thinking ? { thinking } : {}), timestamp: m.timestamp, messageIndex });
            for (const c of m.content) if (c.type === 'toolCall') pendingCalls.set(c.id, { name: c.name, args: c.arguments });
        } else if (m.role === 'toolResult') {
            const call = pendingCalls.get(m.toolCallId);
            out.push({
                kind: 'tool',
                toolCallId: m.toolCallId,
                name: m.toolName,
                args: call?.args,
                result: m.content.map(c => (c.type === 'text' ? c.text : '')).join(''),
                isError: m.isError,
                details: m.details,
                timestamp: m.timestamp,
            });
        }
    }
    return out;
}
