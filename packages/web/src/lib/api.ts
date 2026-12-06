/**
 * The REST API (everything except live play, which is the WebSocket).
 * Errors carry the server's message, which already says how to fix things.
 */
import type {
    AllyChattiness, ArenaBackground, CampaignDetail, CampaignListItem, CampaignTemplate, CharacterStats, CharacterView, CombatPicture, GameState,
    LevelUpSummary, NarrationClip, PartyMember, PortraitInfo, ScenePicture, ServerStatus, SessionSummary, SrdData, StartLocation, TranscriptEntry, TtsVoice, VoiceSettings,
} from './types';
import type { Campaign, CampaignPortrait } from './types';
import type { FightingStyle } from '@agentic-dungeons/engine';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';

export class ApiError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

async function send(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    let res: Response;
    try {
        res = await fetch(`/api${path}`, {
            method,
            headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
        });
    } catch (err) {
        if (signal?.aborted) throw err;
        throw new ApiError(0, "Can't reach the game server. Is it running (npm start)?");
    }
    if (!res.ok) {
        const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json().catch(() => null) : null;
        throw new ApiError(res.status, data?.error ?? `The server answered ${res.status}.`);
    }
    return res;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await send(method, path, body);
    return ((res.headers.get('content-type') ?? '').includes('json') ? await res.json() : null) as T;
}

/** Voice a DM message again. The server streams one JSON line per clip as each is ready. */
async function narrate(campaignId: string, text: string, onClip: (clip: NarrationClip) => void, signal?: AbortSignal): Promise<void> {
    return readNarration(campaignId, { text }, onClip, signal);
}

async function readNarration(campaignId: string, body: unknown, onClip: (clip: NarrationClip) => void, signal?: AbortSignal): Promise<void> {
    const res = await send('POST', `/campaigns/${campaignId}/narration`, body, signal);
    if (!res.body) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let nl: number;
        while ((nl = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) onClip(JSON.parse(line) as NarrationClip);
        }
    }
}

export interface CharacterInput {
    name?: string;
    gender?: string | null;
    race?: string;
    class?: string;
    level?: number;
    backstory?: string;
    appearance?: string;
    stats?: CharacterStats;
    hp_max?: number;
    ac?: number;
    fighting_style?: FightingStyle | null;
}

export const api = {
    setDiceAppearance: (id: string, appearance: DiceAppearance) =>
        request<{ character: CharacterView }>('PUT', `/characters/${id}/dice-appearance`, appearance).then(r => r.character),
    status: async (signal?: AbortSignal): Promise<ServerStatus> => {
        const res = await send('GET', '/status', undefined, signal);
        return res.json();
    },
    srd: () => request<SrdData>('GET', '/srd'),
    templates: () => request<{ templates: CampaignTemplate[] }>('GET', '/campaign-templates').then(r => r.templates),
    voices: () => request<{ voices: TtsVoice[]; enabled: boolean; defaultVoice?: string }>('GET', '/voices'),

    campaigns: () => request<{ campaigns: CampaignListItem[] }>('GET', '/campaigns').then(r => r.campaigns),
    campaign: (id: string) => request<CampaignDetail>('GET', `/campaigns/${id}`),
    campaignPortraits: (id: string) => request<{ portraits: CampaignPortrait[] }>('GET', `/campaigns/${id}/portraits`).then(r => r.portraits),
    updateCampaignPortrait: (id: string, subject: string, input: { appearance?: string; enabled?: boolean }) =>
        request<{ portraits: CampaignPortrait[] }>('PUT', `/campaigns/${id}/portraits`, { subject, ...input }).then(r => r.portraits),
    generateCampaignPortraits: (id: string, subject: string, mode: 'preview' | 'full' | 'expressions') =>
        request<{ started: true }>('POST', `/campaigns/${id}/portraits`, { subject, mode }),
    createCampaign: (input: { name: string; setting?: string; characterId?: string; leaveCampaignId?: string }) =>
        request<{ campaign: Campaign }>('POST', '/campaigns', input).then(r => r.campaign),
    createFromTemplate: (templateId: string, characterId?: string, leaveCampaignId?: string) =>
        request<{ campaign: Campaign }>('POST', '/campaigns/from-template', { templateId, characterId, leaveCampaignId }).then(r => r.campaign),
    updateCampaign: (id: string, input: { name?: string; setting?: string; dm_notes?: string }) =>
        request<{ campaign: Campaign }>('PUT', `/campaigns/${id}`, input).then(r => r.campaign),
    deleteCampaign: (id: string) => request<{ ok: true }>('DELETE', `/campaigns/${id}`),
    addToParty: (campaignId: string, characterId: string) =>
        request<{ characters: PartyMember[] }>('POST', `/campaigns/${campaignId}/characters`, { characterId }).then(r => r.characters),
    removeFromParty: (campaignId: string, characterId: string) =>
        request<{ characters: PartyMember[] }>('DELETE', `/campaigns/${campaignId}/characters/${characterId}`).then(r => r.characters),
    setCampaignTts: (id: string, input: { enabled?: boolean; dmVoice?: string | null }) =>
        request<{ enabled: boolean; dmVoice: string | null }>('PUT', `/campaigns/${id}/tts`, input),
    setAllyChattiness: (id: string, chattiness: AllyChattiness) =>
        request<{ chattiness: AllyChattiness; gameState: GameState }>('PUT', `/campaigns/${id}/ally-chattiness`, { chattiness }),
    voiceSettings: (campaignId: string, speaker?: string | null) => {
        const qs = speaker?.trim() ? `?speaker=${encodeURIComponent(speaker.trim())}` : '';
        return request<VoiceSettings>('GET', `/campaigns/${campaignId}/voice-settings${qs}`);
    },
    updateVoiceSettings: (
        campaignId: string,
        input: { speaker?: string | null; voice?: string | null; speed?: number | null; style?: string | null },
    ) => request<VoiceSettings>('PUT', `/campaigns/${campaignId}/voice-settings`, input),
    previewVoice: (
        campaignId: string,
        input: { voice: string; style?: string; speed?: number; text?: string },
    ) => request<{ url: string; speed: number }>('POST', `/campaigns/${campaignId}/voice-preview`, input),
    narrate,
    narratePlayer: (campaignId: string, playerSpeechId: string, onClip: (clip: NarrationClip) => void, signal?: AbortSignal) =>
        readNarration(campaignId, { playerSpeechId }, onClip, signal),
    narrateCharacter: (
        campaignId: string,
        input: { characterId?: string; speaker: string; text: string; direction?: string },
        onClip: (clip: NarrationClip) => void,
        signal?: AbortSignal,
    ) => readNarration(campaignId, input, onClip, signal),

    openConversation: (campaignId: string, title?: string) =>
        request<{ session: SessionSummary }>('POST', `/campaigns/${campaignId}/sessions`, { title }).then(r => r.session),
    session: (id: string) =>
        request<{ session: SessionSummary; transcript: TranscriptEntry[]; busy: boolean; openingPrompts?: string[]; startLocation?: StartLocation | null; combatPictures?: CombatPicture[]; scenePictures?: ScenePicture[]; arenaBackgrounds?: ArenaBackground[] }>('GET', `/sessions/${id}`),
    renameSession: (id: string, title: string) => request<{ ok: true }>('PUT', `/sessions/${id}`, { title }),
    deleteSession: (id: string) => request<{ ok: boolean }>('DELETE', `/sessions/${id}`),

    characters: () => request<{ characters: CharacterView[] }>('GET', '/characters').then(r => r.characters),
    character: (id: string) => request<{ character: CharacterView; portraits: PortraitInfo[] }>('GET', `/characters/${id}`),
    createCharacter: (input: CharacterInput & { name: string }) =>
        request<{ character: CharacterView }>('POST', '/characters', input).then(r => r.character),
    updateCharacter: (id: string, input: CharacterInput) =>
        request<{ character: CharacterView }>('PUT', `/characters/${id}`, input).then(r => r.character),
    deleteCharacter: (id: string) => request<{ ok: true }>('DELETE', `/characters/${id}`),
    setVoice: (id: string, voice: string | null) =>
        request<{ character: CharacterView }>('PUT', `/characters/${id}/voice`, { voice }).then(r => r.character),
    levelUp: (id: string, input: {
        hp_method?: 'average' | 'roll';
        ability_increases?: Partial<Record<keyof CharacterStats, number>>;
        new_spells?: string[];
        new_cantrips?: string[];
        campaign_id?: string;
    } = {}) =>
        request<{ character: CharacterView; summary: LevelUpSummary; text: string }>('POST', `/characters/${id}/level-up`, input),
    generatePortraits: (id: string, mode: 'preview' | 'full' | 'expressions') =>
        request<{ started: true }>('POST', `/characters/${id}/portraits`, { mode }),
};
