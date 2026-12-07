/**
 * Shapes the client works with. Game and protocol types come straight from
 * the engine and server packages (type-only imports, erased at build time),
 * so the client can't drift from what the server sends.
 */
import type {
    AllyChattiness, AoeShape, BattleGridState, Campaign, CampaignCharacter, Character, CharacterStats, CombatantEntry, CombatEvent, DyingState, Enemy, GameState, GridCoord, GridLandmark, GridTheme, GroundItem,
    LevelUpSummary, PublicVoteBallot, PublicVoteOption, PublicVoteResult, QuestEntry, QuestObjectiveState, QuestRewardSummary, QuestStatus, SceneNote, SrdArmor, SrdSpell, SrdWeapon,
} from '@agentic-dungeons/engine';
import type { ArenaBackground, ClientMessage, CombatPicture, InitiativePrompt, LanStatus, PictureProgress, PlayerRollPrompt, PublicVotePrompt, NarrationClip, PlayerInfo, RecordedThrow, RecordedThrowGesture, ScenePicture, SceneView, ServerMessage, StartLocation, TranscriptEntry, TtsVoice, TurnCheckpointSummary } from '@agentic-dungeons/server';
export type { PlayerSpeech } from '@agentic-dungeons/server';
import type { CampaignPortrait } from '@agentic-dungeons/server';
export type { CampaignPortrait };
import type { StartupStatus } from '@agentic-dungeons/server';
export type { StartupModel, StartupStatus } from '@agentic-dungeons/server';

export type SceneMapView = NonNullable<SceneView['map']>;
export type SceneMapLocation = SceneMapView['locations'][number];
export type SceneNpcView = SceneView['npcs'][number];

export type {
    AllyChattiness, AoeShape, ArenaBackground, BattleGridState,
    Campaign, CampaignCharacter, Character, CharacterStats, ClientMessage, CombatantEntry, CombatEvent, CombatPicture, DyingState, Enemy,
    GameState, GridCoord, GridLandmark, GridTheme, GroundItem, InitiativePrompt, LanStatus, PictureProgress, PlayerRollPrompt, PublicVoteBallot, PublicVoteOption, PublicVotePrompt, PublicVoteResult, LevelUpSummary, NarrationClip, PlayerInfo, QuestEntry, QuestObjectiveState, QuestRewardSummary, QuestStatus,
    RecordedThrow, RecordedThrowGesture, SceneNote, ScenePicture, SceneView, ServerMessage, SrdArmor, SrdSpell, SrdWeapon, StartLocation, TranscriptEntry, TtsVoice, TurnCheckpointSummary,
};

/** Characters as the REST API returns them: with a ready-to-use portrait URL. */
export type WithUrls<T> = T & { portraitUrl: string | null; portraitsGenerating: boolean };
export type CharacterView = WithUrls<Character>;
export type PartyMember = WithUrls<CampaignCharacter>;

export interface SessionSummary {
    id: string;
    campaign_id: string | null;
    title: string;
    created_at: number;
    updated_at: number;
    message_count: number;
    /** Players at this session's table right now. */
    online?: number;
}

export type CampaignLiveStatus = NonNullable<Extract<ServerMessage, { type: 'lobby_update' }>['live']>;
export type LivePlayerSummary = CampaignLiveStatus['players'][number];

export interface CampaignListItem extends Campaign {
    characters: PartyMember[];
    live?: CampaignLiveStatus | null;
}

export interface CampaignDetail {
    campaign: Campaign;
    characters: PartyMember[];
    sessions: SessionSummary[];
    conversation: SessionSummary | null;
    live?: CampaignLiveStatus | null;
    gameState: GameState;
    scene: SceneView | null;
    tts: { enabled: boolean; dmVoice: string | null };
    campaignPortraits?: CampaignPortrait[];
}

export interface CampaignTemplate {
    id: string;
    name: string;
    description: string;
    level_range: [number, number];
    recommended_players: number | null;
}

export interface ServerStatus {
    startup?: StartupStatus;
    stt?: { enabled: true; provider: string } | { enabled: false };
    dm: { ready: true; model: string } | { ready: false; hint: string };
    tts: { enabled: true; provider: string; defaultVoice: string } | { enabled: false };
    images: { enabled: true; provider: string } | { enabled: false; hint: string };
    lan?: LanStatus;
}

export interface VoiceSettings {
    key: string;
    speaker: string | null;
    voice: string;
    defaultVoice: string;
    speed: number;
    style: string;
    defaultStyle: string;
    isDm: boolean;
    supportsInstructions: boolean;
    characterId?: string;
}

export interface PortraitInfo {
    key: string;
    label: string;
    url: string;
}

export interface SrdData {
    weapons: SrdWeapon[];
    armor: SrdArmor[];
    spells: SrdSpell[];
}

export type ServerMsg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
