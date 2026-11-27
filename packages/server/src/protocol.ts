/**
 * The WebSocket protocol between game clients and the server.
 *
 * A client says hello (with a clientId it keeps in local storage, so a
 * reconnect is the same player), joins a session's table, claims the
 * character(s) it plays, and sends what its character says or does. Everyone
 * at the table receives the DM's streamed reply.
 */
import type { Character, CombatEvent, GameState } from '@agentic-dungeons/engine';
import type { SceneView } from './scene';

export type ClientMessage =
    | { type: 'hello'; clientId: string; name: string }
    | { type: 'join'; sessionId: string }
    | { type: 'leave' }
    | { type: 'claim'; characterId: string }
    | { type: 'release'; characterId: string }
    | { type: 'say'; text: string }
    | { type: 'abort' };

export interface PlayerInfo {
    id: string;
    name: string;
    online: boolean;
    characterIds: string[];
}

/** One voiced piece of DM narration, in playing order (`index`). */
export interface NarrationClip {
    index: number;
    text: string;
    url: string;
}

export type ServerMessage =
    | { type: 'welcome'; playerId: string }
    | { type: 'table'; sessionId: string; campaignId: string; players: PlayerInfo[]; busy: boolean; gameState: GameState; scene: SceneView | null }
    | { type: 'players'; players: PlayerInfo[] }
    | { type: 'busy'; busy: boolean }
    | {
        type: 'player_message';
        playerId: string;
        speaker: string;
        text: string;
        /** Portrait to show with the message (expression matched to what they said), if any. */
        portraitUrl: string | null;
        timestamp: number;
    }
    | { type: 'dm_start' }
    | { type: 'text_delta'; delta: string }
    | { type: 'thinking_delta'; delta: string }
    | { type: 'tool_start'; id: string; name: string; args: unknown }
    | { type: 'tool_end'; id: string; name: string; isError: boolean; result: string; events?: CombatEvent[] }
    | { type: 'dm_done'; contextTokens: number | null; contextWindow: number }
    | { type: 'dm_error'; error: string }
    | { type: 'game_state'; state: GameState; scene: SceneView | null }
    | { type: 'character_updated'; character: Character }
    | ({
        type: 'tts';
        /**
         * Which text segment of the DM's turn the clip voices: how many tool
         * calls came before it (each tool call ends a segment).
         */
        segment: number;
    } & NarrationClip)
    | { type: 'portrait_progress'; characterId: string; done: number; total: number; variant: string }
    | { type: 'portrait_done'; characterId: string; error?: string }
    | { type: 'error'; error: string };
