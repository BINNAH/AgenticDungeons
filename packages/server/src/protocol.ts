/**
 * The WebSocket protocol between game clients and the server.
 *
 * A client says hello (with a clientId it keeps in local storage, so a
 * reconnect is the same player), joins a session's table as the character it
 * plays, and sends what its character says or does. Everyone at the table
 * receives the DM's streamed reply.
 */
import type { Character, CombatEvent, DiceAppearance, GameState, InitiativeEntry, PlayerRollRequest, PublicVoteOption, PublicVoteResult } from '@agentic-dungeons/engine';
import type { RecordedThrow, RecordedThrowGesture } from './dice-throw';
import type { TranscriptEntry } from './prompt';
import type { SceneView } from './scene';
import type { PlayerSpeech } from './tts/player-speech';
import type { CampaignPortrait, PortraitInfo } from './images/campaign-portraits';

export type { RecordedThrow, RecordedThrowGesture };

export type ClientMessage =
    /** `name` only shows for a seat without a character: a player goes by their character's name. */
    | { type: 'hello'; clientId: string; name?: string }
    /**
     * Sit at a session's table. With `characterId`, as that character: they
     * join the party if they aren't in it yet, and they're the one character
     * this seat plays. Without it, the seat keeps what it had (or just watches).
     */
    | { type: 'join'; sessionId: string; characterId?: string }
    | { type: 'leave' }
    /** Take or let go of more characters (one person running several). The web app sits as one character instead. */
    | { type: 'claim'; characterId: string }
    | { type: 'release'; characterId: string }
    | { type: 'say'; text: string }
    /** Human-only conversation; never enters the DM's context or turn queue. */
    | { type: 'table_chat'; text: string }
    | { type: 'typing'; state: PresenceState }
    | { type: 'roll_initiative'; initiativeId: string; characterId: string }
    | { type: 'roll'; rollId: string; throw?: RecordedThrow }
    | { type: 'cast_vote'; voteId: string; voterId: string; optionId: string | null }
    | { type: 'abort' }
    | { type: 'retry_turn' }
    | { type: 'undo_turn' }
    | { type: 'rewind'; checkpointId: string };

export interface TurnCheckpointSummary {
    id: string;
    messageIndex: number;
    speaker: string;
    playerText: string;
    createdAt: number;
}

export interface PlayerInfo {
    id: string;
    name: string;
    online: boolean;
    characterIds: string[];
}

export interface LivePlayerSummary {
    id: string;
    name: string;
    characterIds: string[];
}

export interface CampaignLiveStatus {
    campaignId: string;
    sessionId: string;
    onlineCount: number;
    players: LivePlayerSummary[];
    busy: boolean;
}

export type PresenceState = 'idle' | 'typing' | 'speaking';

export interface PlayerPresence {
    playerId: string;
    speaker: string;
    state: PresenceState;
    /** Server time; active states expire unless refreshed. */
    expiresAt: number;
}

export interface TableChatMessage {
    id: string;
    playerId: string;
    speaker: string;
    portraitUrl: string | null;
    text: string;
    timestamp: number;
}

export interface PlayerRollPrompt extends PlayerRollRequest {
    id: string;
    toolCallId: string;
    playerId: string | null;
}

export interface InitiativePrompt {
    id: string;
    toolCallId: string;
    opening: CombatEvent[];
    entries: {
        characterId: string;
        name: string;
        modifier?: number;
        diceAppearance?: DiceAppearance;
        characterType: InitiativeEntry['characterType'];
        playerId: string | null;
        /** Absent until that participant actually rolls. */
        result?: InitiativeEntry;
    }[];
}

export interface PublicVotePrompt {
    id: string;
    toolCallId: string;
    question: string;
    context?: string;
    options: PublicVoteOption[];
    allowAbstain: boolean;
    entries: {
        voterId: string;
        name: string;
        kind: 'human' | 'ai';
        playerId: string | null;
        voted: boolean;
        optionId: string | null;
        reason?: string;
        thinking?: boolean;
        away?: boolean;
    }[];
}

/** One voiced piece of narration or player speech, in playing order (`index`). */
export interface NarrationClip {
    index: number;
    text: string;
    url: string;
    /** Character speaking this clip, when not the DM narrator. */
    speaker?: string;
    /** Playback speed multiplier for this clip (omitted when 1.0). */
    speed?: number;
}

/** Live generation progress for a pending illustration (transient; omitted once ready or failed). */
export interface PictureProgress {
    /** Human-readable status (e.g. "Painting party (1/2) · Step 2/4", "Encoding prompt…"). */
    status: string;
    /** 0-based active stage index (e.g. 0 on pass 1 of 2, 1 on pass 2 of 2). */
    stage?: number;
    /** Total render stages (2 for two-pass combat openings, 1 for single-pass renders). */
    totalStages?: number;
    /** Optional 1-based current diffusion step within the active stage. */
    step?: number;
    /** Optional total diffusion steps within the active stage. */
    totalSteps?: number;
    /** Overall 0–100 progress estimate for the progress bar. */
    percent?: number;
}

/** An illustration of one resolved moment; never part of the model's context. */
export interface CombatPicture {
    toolCallId: string;
    eventIndex: number;
    kind: 'opening' | 'critical' | 'finisher';
    caption: string;
    status: 'pending' | 'ready' | 'failed';
    url: string | null;
    progress?: PictureProgress;
}

/** A DM-requested or automatically captured scene illustration; never part of the model's context. */
export interface ScenePicture {
    toolCallId: string;
    caption: string;
    status: 'pending' | 'ready' | 'failed';
    url: string | null;
    error?: string;
    progress?: PictureProgress;
    /** Assistant message index this picture attaches to when captured automatically (without a tool call). */
    messageIndex?: number;
    /** True when captured automatically by the non-combat moment director rather than an explicit `generate_image` call. */
    auto?: boolean;
}

/** An empty environment pinned to the tool call that opened an encounter. */
export interface ArenaBackground {
    toolCallId: string;
    location: string;
    status: 'pending' | 'ready' | 'failed';
    url: string | null;
}

export type ServerMessage =
    | { type: 'welcome'; playerId: string }
    | { type: 'lobby_update'; campaignId: string; live: CampaignLiveStatus | null }
    | { type: 'campaigns_updated'; campaignId?: string }
    | { type: 'table'; sessionId: string; campaignId: string; players: PlayerInfo[]; busy: boolean; gameState: GameState; scene: SceneView | null; combatPictures?: CombatPicture[]; scenePictures?: ScenePicture[]; arenaBackgrounds?: ArenaBackground[]; initiative?: InitiativePrompt | null; playerRoll?: PlayerRollPrompt | null; publicVote?: PublicVotePrompt | null; turnId?: string | null; checkpoints?: TurnCheckpointSummary[]; tableChat?: TableChatMessage[]; presence?: PlayerPresence[] }
    | ({ type: 'table_chat' } & TableChatMessage)
    | ({ type: 'presence' } & PlayerPresence)
    | { type: 'checkpoints'; checkpoints: TurnCheckpointSummary[] }
    | {
        type: 'restored';
        transcript: TranscriptEntry[];
        gameState: GameState;
        scene: SceneView | null;
        checkpoints: TurnCheckpointSummary[];
        combatPictures: CombatPicture[];
        scenePictures: ScenePicture[];
        arenaBackgrounds: ArenaBackground[];
        restoreDraft?: { playerId: string; text: string };
    }
    | { type: 'initiative'; prompt: InitiativePrompt | null }
    | { type: 'player_roll'; prompt: PlayerRollPrompt | null }
    | { type: 'player_roll_result'; prompt: PlayerRollPrompt; event: CombatEvent; diceThrow?: RecordedThrow }
    | { type: 'public_vote'; prompt: PublicVotePrompt | null }
    | { type: 'players'; players: PlayerInfo[] }
    | { type: 'busy'; busy: boolean }
    | {
        type: 'player_message';
        messageId?: string;
        messageIndex?: number;
        playerId: string;
        speaker: string;
        text: string;
        /** Portrait to show with the message (expression matched to what they said), if any. */
        portraitUrl: string | null;
        timestamp: number;
    }
    | { type: 'player_portrait'; messageId: string; portraitUrl: string }
    | {
        type: 'player_speech';
        speech: PlayerSpeech;
        /** Play immediately without waiting for dm_start (e.g. ally table-talk). */
        autoPlay?: boolean;
        /** When set with `autoPlay`, queue right after that DM turn's `afterClips` audio clips finish. */
        afterTurnId?: string;
        afterClips?: number;
    }
    | { type: 'dm_start'; turnId?: string; narration?: boolean }
    /** All voice clips for this turn have been delivered, including synthesis failures. */
    | { type: 'tts_done'; turnId: string }
    /** All narration before this tool has been delivered, including synthesis failures. */
    | { type: 'tts_pause'; turnId: string; toolCallId: string }
    | { type: 'text_delta'; delta: string }
    | { type: 'thinking_delta'; delta: string }
    | { type: 'tool_start'; id: string; name: string; args: unknown; narration?: boolean }
    | { type: 'tool_end'; id: string; name: string; isError: boolean; result: string; events?: CombatEvent[]; diceAppearance?: DiceAppearance; diceThrow?: RecordedThrow; voteResult?: PublicVoteResult }
    | { type: 'dm_done'; contextTokens: number | null; contextWindow: number; messageIndex?: number }
    | { type: 'dm_error'; error: string }
    | { type: 'game_state'; state: GameState; scene: SceneView | null }
    /** A picture of a place the party has been finished painting (it joins `scene.pictures`). */
    | { type: 'location_picture'; location: string; url: string }
    | { type: 'combat_picture'; sessionId: string; picture: CombatPicture }
    | { type: 'arena_background'; sessionId: string; background: ArenaBackground }
    | { type: 'scene_picture'; sessionId: string; picture: ScenePicture }
    | { type: 'character_updated'; character: Character }
    | ({
        type: 'tts';
        turnId?: string;
        /**
         * Which text segment of the DM's turn the clip voices: how many tool
         * calls came before it (each tool call ends a segment).
         */
        segment: number;
    } & NarrationClip)
    | { type: 'portrait_progress'; characterId: string; done: number; total: number; variant: string; status?: string; step?: number; totalSteps?: number }
    | { type: 'portrait_done'; characterId: string; error?: string }
    | { type: 'character_portraits'; characterId: string; portraits: PortraitInfo[] }
    | { type: 'campaign_portraits'; campaignId: string; portraits: CampaignPortrait[] }
    | { type: 'error'; error: string };
