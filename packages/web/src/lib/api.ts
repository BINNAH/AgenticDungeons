/**
 * The REST API (everything except live play, which is the WebSocket).
 * Errors carry the server's message, which already says how to fix things.
 */
import type {
    CampaignDetail, CampaignListItem, CampaignTemplate, CharacterStats, CharacterView,
    PartyMember, PortraitInfo, ServerStatus, SessionSummary, SrdData, TranscriptEntry, TtsVoice,
} from './types';
import type { Campaign } from './types';

export class ApiError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
        res = await fetch(`/api${path}`, {
            method,
            headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new ApiError(0, "Can't reach the game server. Is it running (npm start)?");
    }
    const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : null;
    if (!res.ok) throw new ApiError(res.status, data?.error ?? `The server answered ${res.status}.`);
    return data as T;
}

export interface CharacterInput {
    name?: string;
    race?: string;
    class?: string;
    level?: number;
    backstory?: string;
    appearance?: string;
    stats?: CharacterStats;
    hp_max?: number;
    ac?: number;
}

export const api = {
    status: () => request<ServerStatus>('GET', '/status'),
    srd: () => request<SrdData>('GET', '/srd'),
    templates: () => request<{ templates: CampaignTemplate[] }>('GET', '/campaign-templates').then(r => r.templates),
    voices: () => request<{ voices: TtsVoice[]; enabled: boolean; defaultVoice?: string }>('GET', '/voices'),

    campaigns: () => request<{ campaigns: CampaignListItem[] }>('GET', '/campaigns').then(r => r.campaigns),
    campaign: (id: string) => request<CampaignDetail>('GET', `/campaigns/${id}`),
    createCampaign: (input: { name: string; setting?: string }) =>
        request<{ campaign: Campaign }>('POST', '/campaigns', input).then(r => r.campaign),
    createFromTemplate: (templateId: string) =>
        request<{ campaign: Campaign }>('POST', '/campaigns/from-template', { templateId }).then(r => r.campaign),
    updateCampaign: (id: string, input: { name?: string; setting?: string; dm_notes?: string }) =>
        request<{ campaign: Campaign }>('PUT', `/campaigns/${id}`, input).then(r => r.campaign),
    deleteCampaign: (id: string) => request<{ ok: true }>('DELETE', `/campaigns/${id}`),
    addToParty: (campaignId: string, characterId: string) =>
        request<{ characters: PartyMember[] }>('POST', `/campaigns/${campaignId}/characters`, { characterId }).then(r => r.characters),
    removeFromParty: (campaignId: string, characterId: string) =>
        request<{ characters: PartyMember[] }>('DELETE', `/campaigns/${campaignId}/characters/${characterId}`).then(r => r.characters),
    setAlly: (campaignId: string, characterId: string, enabled: boolean) =>
        request<{ characters: PartyMember[] }>('PUT', `/campaigns/${campaignId}/characters/${characterId}/ally`, { enabled }).then(r => r.characters),
    setCampaignTts: (id: string, input: { enabled?: boolean; dmVoice?: string | null }) =>
        request<{ enabled: boolean; dmVoice: string | null }>('PUT', `/campaigns/${id}/tts`, input),

    createSession: (campaignId: string, title?: string) =>
        request<{ session: SessionSummary }>('POST', `/campaigns/${campaignId}/sessions`, { title }).then(r => r.session),
    session: (id: string) =>
        request<{ session: SessionSummary; transcript: TranscriptEntry[]; busy: boolean }>('GET', `/sessions/${id}`),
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
    generatePortraits: (id: string, mode: 'preview' | 'full') =>
        request<{ started: true }>('POST', `/characters/${id}/portraits`, { mode }),
};
