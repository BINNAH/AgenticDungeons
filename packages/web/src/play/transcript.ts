/**
 * The chat transcript as the client shows it: player lines, DM text
 * segments, and tool cards, in the order they happened.
 *
 * History comes from GET /sessions/:id; a live DM turn arrives as WebSocket
 * events. One DM turn can be text → tool calls → more text, so each tool
 * call closes the current text segment and later text starts a new one.
 *
 * Pure functions only (no React, no DOM), so they are easy to test.
 */
import type { CombatEvent, PlayerSpeech, PublicVoteResult, RecordedThrow, ServerMessage, TranscriptEntry } from '../lib/types';
import type { TableChatMessage } from '../lib/table-chat-types';
import { isDiceAppearance, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { isPublicVoteResult } from '@agentic-dungeons/engine/public-vote';
import { parseRecordedThrow } from '../dice/gesture';

export type Item =
    | ({ kind: 'table_chat'; key: string } & TableChatMessage)
    | { kind: 'player'; key: string; speaker: string; text: string; portraitUrl: string | null; playerId: string | null; timestamp: number; speech?: PlayerSpeech; messageIndex?: number }
    | { kind: 'dm'; key: string; text: string; thinking: string; streaming: boolean; timestamp: number; messageIndex?: number }
    | {
        kind: 'tool';
        key: string;
        name: string;
        args: unknown;
        /** Null while the tool is still running. */
        result: string | null;
        isError: boolean;
        events: CombatEvent[];
        diceAppearance?: DiceAppearance;
        diceThrow?: RecordedThrow;
        voteResult?: PublicVoteResult;
        /** Arrived live (play the combat animation), not loaded from history. */
        live: boolean;
        timestamp: number;
    }
    | { kind: 'notice'; key: string; tone: 'error' | 'info'; text: string; timestamp: number };

let seq = 0;
const nextKey = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

function eventsFrom(details: unknown): CombatEvent[] {
    const events = (details as { events?: unknown } | undefined)?.events;
    return Array.isArray(events) ? (events as CombatEvent[]) : [];
}

function appearanceFrom(details: unknown): DiceAppearance | undefined {
    const appearance = (details as { diceAppearance?: unknown } | undefined)?.diceAppearance;
    return isDiceAppearance(appearance) ? appearance : undefined;
}

function throwFrom(details: unknown): RecordedThrow | undefined {
    return parseRecordedThrow((details as { diceThrow?: unknown } | undefined)?.diceThrow);
}

function voteResultFrom(details: unknown): PublicVoteResult | undefined {
    const raw = (details as { voteResult?: unknown } | undefined)?.voteResult;
    return isPublicVoteResult(raw) ? raw : undefined;
}

/** Items for a saved transcript. */
export function fromTranscript(entries: TranscriptEntry[]): Item[] {
    return entries.map((e, i): Item => {
        const key = `h${i}`;
        switch (e.kind) {
            case 'player':
                return {
                    kind: 'player', key: e.speech?.id ?? key, speaker: e.speaker, text: e.text, portraitUrl: e.portraitUrl ?? null, playerId: null, timestamp: e.timestamp,
                    ...(e.speech ? { speech: e.speech } : {}),
                    ...(e.messageIndex !== undefined ? { messageIndex: e.messageIndex } : {}),
                };
            case 'dm':
                return {
                    kind: 'dm', key, text: e.text, thinking: e.thinking ?? '', streaming: false, timestamp: e.timestamp,
                    ...(e.messageIndex !== undefined ? { messageIndex: e.messageIndex } : {}),
                };
            case 'tool': {
                const diceThrow = throwFrom(e.details);
                const voteResult = voteResultFrom(e.details);
                return {
                    kind: 'tool', key: e.toolCallId ?? key, name: e.name, args: e.args, result: e.result, isError: e.isError,
                    events: eventsFrom(e.details), diceAppearance: appearanceFrom(e.details),
                    ...(diceThrow ? { diceThrow } : {}),
                    ...(voteResult ? { voteResult } : {}),
                    live: false, timestamp: e.timestamp,
                };
            }
        }
    });
}

/** The DM text segment still receiving deltas, if the last item is one. */
function openSegment(items: Item[]): Extract<Item, { kind: 'dm' }> | null {
    const last = items.at(-1);
    return last?.kind === 'dm' && last.streaming ? last : null;
}

function appendToSegment(items: Item[], field: 'text' | 'thinking', delta: string): Item[] {
    const open = openSegment(items);
    if (open) return [...items.slice(0, -1), { ...open, [field]: open[field] + delta }];
    const fresh: Item = { kind: 'dm', key: nextKey('dm'), text: '', thinking: '', streaming: true, timestamp: Date.now() };
    return [...items, { ...fresh, [field]: delta }];
}

function closeSegments(items: Item[]): Item[] {
    if (!items.some(i => i.kind === 'dm' && i.streaming)) return items;
    return items
        .map(i => (i.kind === 'dm' && i.streaming ? { ...i, streaming: false } : i))
        // A segment that never got any text (e.g. the model went straight to a tool) is noise.
        .filter(i => i.kind !== 'dm' || i.text.trim() || i.thinking.trim());
}

/** Apply one live server message to the transcript. Messages that aren't transcript events return the same array. */
export function applyLive(items: Item[], msg: ServerMessage): Item[] {
    switch (msg.type) {
        case 'player_message':
            return [...closeSegments(items), {
                kind: 'player', key: msg.messageId ?? nextKey('p'), speaker: msg.speaker, text: msg.text,
                portraitUrl: msg.portraitUrl, playerId: msg.playerId, timestamp: msg.timestamp,
                ...(msg.messageIndex !== undefined ? { messageIndex: msg.messageIndex } : {}),
            }];
        case 'player_speech':
            return items.map(item => item.kind === 'player' && item.key === msg.speech.id ? { ...item, speech: msg.speech } : item);
        case 'player_portrait':
            return items.map(item => item.kind === 'player' && item.key === msg.messageId ? { ...item, portraitUrl: msg.portraitUrl } : item);
        case 'text_delta':
            return appendToSegment(items, 'text', msg.delta);
        case 'thinking_delta':
            return appendToSegment(items, 'thinking', msg.delta);
        case 'tool_start':
            return [...closeSegments(items), {
                kind: 'tool', key: msg.id, name: msg.name, args: msg.args, result: null, isError: false,
                events: [], live: true, timestamp: Date.now(),
            }];
        case 'tool_end': {
            const diceThrow = parseRecordedThrow(msg.diceThrow);
            const voteResult = isPublicVoteResult(msg.voteResult) ? msg.voteResult : undefined;
            const done = {
                result: msg.result, isError: msg.isError, events: msg.events ?? [], diceAppearance: msg.diceAppearance,
                ...(diceThrow ? { diceThrow } : {}),
                ...(voteResult ? { voteResult } : {}),
            };
            const at = items.findIndex(i => i.kind === 'tool' && i.key === msg.id);
            if (at === -1) {
                // Joined mid-turn and missed the start: show it anyway.
                return [...closeSegments(items), { kind: 'tool', key: msg.id, name: msg.name, args: undefined, live: true, timestamp: Date.now(), ...done }];
            }
            const next = items.slice();
            next[at] = { ...(items[at] as Extract<Item, { kind: 'tool' }>), ...done };
            return next;
        }
        case 'dm_done': {
            const closed = closeSegments(items);
            if (msg.messageIndex === undefined) return closed;
            // Stamp the assistant messageIndex onto the last DM segment of this turn so auto scene art anchors cleanly.
            for (let i = closed.length - 1; i >= 0; i--) {
                const it = closed[i];
                if (it.kind === 'player') break;
                if (it.kind === 'dm') {
                    const next = closed.slice();
                    next[i] = { ...it, messageIndex: msg.messageIndex };
                    return next;
                }
            }
            return closed;
        }
        case 'dm_error':
            return [...closeSegments(items), { kind: 'notice', key: nextKey('n'), tone: 'error', text: msg.error, timestamp: Date.now() }];
        default:
            return items;
    }
}

/**
 * The DM message a live narration clip voices. The server numbers the text
 * segments of a turn by how many tool calls came before them; the current
 * turn is everything after the last player message.
 */
export function segmentKey(items: Item[], segment: number, from?: number): string | null {
    let start = from ?? items.length;
    // A known turn boundary survives player/ally messages arriving before its audio finishes.
    if (from === undefined) while (start > 0 && items[start - 1].kind !== 'player') start--;
    let tools = 0;
    for (const item of items.slice(start)) {
        if (item.kind === 'tool') tools++;
        else if (item.kind === 'dm' && tools === segment) return item.key;
    }
    return null;
}

/**
 * Where the transcript stops for now: the first combat card still rolling
 * its dice (`animating` holds their keys). It shows; everything after it
 * waits, so the DM's narration doesn't spoil the dice. -1: nothing waits.
 */
export function holdIndex(items: Item[], animating: readonly string[]): number {
    return animating.length ? items.findIndex(i => animating.includes(i.key)) : -1;
}

/**
 * The message `key` is still hidden behind a rolling combat card, so its
 * narration should wait. A message that can't be placed waits too while
 * anything is rolling: better late than a spoiler.
 */
export function isHeldBack(items: Item[], animating: readonly string[], key: string | null): boolean {
    const hold = holdIndex(items, animating);
    if (hold === -1) return false;
    const at = key === null ? -1 : items.findIndex(i => i.key === key);
    // The tool's own outcome is hidden too until its animation finishes.
    return at === -1 || at >= hold;
}

/**
 * Split a model's visible text from reasoning it leaked inline as
 * <think>…</think> (some local models do this instead of a separate channel).
 */
export function splitThink(raw: string): { text: string; thinking: string } {
    const close = raw.lastIndexOf('</think>');
    if (close !== -1) {
        const before = raw.slice(0, close);
        const open = before.indexOf('<think>');
        const thinking = (open === -1 ? before : before.slice(open + '<think>'.length)).trim();
        const lead = open === -1 ? '' : before.slice(0, open);
        return { text: (lead + raw.slice(close + '</think>'.length)).trim(), thinking };
    }
    const open = raw.indexOf('<think>');
    if (open !== -1) return { text: raw.slice(0, open).trim(), thinking: raw.slice(open + '<think>'.length).trim() };
    return { text: raw, thinking: '' };
}
