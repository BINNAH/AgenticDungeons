/**
 * App-wide state: server status, the connection, the character you play,
 * portrait progress, and toasts. Portrait progress arrives over the WebSocket
 * for every client, so any screen showing a character can show it.
 */
import { create } from 'zustand';
import { api, ApiError } from '../lib/api';
import { getCharacterId, setCharacterId } from '../lib/identity';
import { socket, type ConnectionState } from '../lib/socket';
import type { CampaignListItem, CharacterView, PortraitInfo, ServerStatus } from '../lib/types';

export interface Toast {
    id: number;
    text: string;
    tone: 'error' | 'info' | 'success';
}

export interface PortraitProgress {
    done: number;
    total: number;
    variant: string;
    status?: string;
    step?: number;
    totalSteps?: number;
}

interface AppState {
    status: ServerStatus | null;
    statusError: string | null;
    connection: ConnectionState;
    /** The character you play (chosen on the first screen), in every campaign. */
    me: CharacterView | null;
    /** Still fetching `me` from the id this device remembers. */
    meLoading: boolean;
    /** Saved campaigns shared between the persistent sidebar and CampaignsPage. */
    campaigns: CampaignListItem[] | null;
    campaignsError: string | null;
    /** characterId → progress of a running portrait batch. */
    portraits: Record<string, PortraitProgress>;
    /** characterId → latest portrait variants pushed as each finishes. */
    characterPortraits: Record<string, PortraitInfo[]>;
    /** characterId → last portrait generation error (cleared when a new run starts or succeeds). */
    portraitErrors: Record<string, string>;
    /** Bumped when a character changes anywhere, so open screens can reload it. */
    characterVersion: Record<string, number>;
    /** Bumped when a campaign's party or live lobby changes, so open lobby views stay fresh. */
    lobbyVersion: Record<string, number>;
    toasts: Toast[];
    loadStatus(): Promise<void>;
    loadMe(): Promise<void>;
    loadCampaigns(): Promise<void>;
    /** Play as this character from now on (the next table you sit at). */
    chooseCharacter(c: CharacterView): void;
    /** Back to choosing (your character died, was deleted, or is taken here). */
    forgetCharacter(): void;
    setPortraitError(characterId: string, error: string): void;
    clearPortraitError(characterId: string): void;
    toast(text: string, tone?: Toast['tone']): void;
    dismissToast(id: number): void;
}

let toastId = 0;

export const useApp = create<AppState>((set, get) => {
    const bump = (id: string) => set(s => ({ characterVersion: { ...s.characterVersion, [id]: (s.characterVersion[id] ?? 0) + 1 } }));
    const bumpLobby = (id?: string) => set(s => ({
        lobbyVersion: {
            ...s.lobbyVersion,
            '*': (s.lobbyVersion['*'] ?? 0) + 1,
            ...(id ? { [id]: (s.lobbyVersion[id] ?? 0) + 1 } : {}),
        },
    }));

    socket.onStateChange(() => {
        const connection = socket.state;
        set({ connection });
        if (connection === 'open') {
            if (get().campaigns !== null) void get().loadCampaigns();
            for (const id of Object.keys(get().portraits)) bump(id);
        }
    });
    socket.subscribe(msg => {
        switch (msg.type) {
            case 'lobby_update': {
                set(s => ({
                    campaigns: s.campaigns
                        ? s.campaigns.map(c => (c.id === msg.campaignId ? { ...c, live: msg.live } : c))
                        : s.campaigns,
                }));
                bumpLobby(msg.campaignId);
                return;
            }
            case 'campaigns_updated': {
                bumpLobby(msg.campaignId);
                if (get().campaigns !== null) void get().loadCampaigns();
                return;
            }
            case 'portrait_progress':
                set(s => {
                    const { [msg.characterId]: _, ...restErrors } = s.portraitErrors;
                    return {
                        portraits: {
                            ...s.portraits,
                            [msg.characterId]: {
                                done: msg.done,
                                total: msg.total,
                                variant: msg.variant,
                                status: msg.status,
                                step: msg.step,
                                totalSteps: msg.totalSteps,
                            },
                        },
                        portraitErrors: restErrors,
                    };
                });
                return;
            case 'character_portraits':
                set(s => ({
                    characterPortraits: { ...s.characterPortraits, [msg.characterId]: msg.portraits },
                }));
                return;
            case 'portrait_done': {
                const { [msg.characterId]: _, ...rest } = get().portraits;
                const { [msg.characterId]: _err, ...restErrors } = get().portraitErrors;
                set({
                    portraits: rest,
                    portraitErrors: msg.error ? { ...restErrors, [msg.characterId]: msg.error } : restErrors,
                });
                bump(msg.characterId);
                if (msg.characterId === get().me?.id) void get().loadMe();
                if (msg.error) get().toast(`Portrait failed: ${msg.error}`, 'error');
                return;
            }
            case 'character_updated': {
                bump(msg.character.id);
                const me = get().me;
                if (me?.id !== msg.character.id) return;
                // HP and the like change often in play: keep them as sent. A new portrait needs its URL from the API.
                if (msg.character.portrait !== me.portrait) void get().loadMe();
                else set({ me: { ...me, ...msg.character } });
                return;
            }
        }
    });

    return {
        status: null,
        statusError: null,
        connection: socket.state,
        me: null,
        meLoading: !!getCharacterId(),
        campaigns: null,
        campaignsError: null,
        portraits: {},
        characterPortraits: {},
        portraitErrors: {},
        characterVersion: {},
        lobbyVersion: {},
        toasts: [],

        async loadStatus() {
            try {
                set({ status: await api.status(), statusError: null });
            } catch (err) {
                set({ statusError: (err as Error).message });
            }
        },

        async loadMe() {
            const id = getCharacterId();
            if (!id) return set({ me: null, meLoading: false });
            try {
                const { character } = await api.character(id);
                if (getCharacterId() === id) set({ me: character, meLoading: false });
            } catch (err) {
                if (getCharacterId() !== id) return; // chose someone else meanwhile
                // Deleted since: choose again. Anything else (a network blip) keeps who you are.
                if (err instanceof ApiError && err.status === 404) get().forgetCharacter();
                else set({ meLoading: false });
            }
        },

        async loadCampaigns() {
            try {
                const campaigns = await api.campaigns();
                set({ campaigns, campaignsError: null });
            } catch (err) {
                set(s => ({ campaigns: s.campaigns ?? [], campaignsError: (err as Error).message }));
            }
        },

        chooseCharacter(c) {
            setCharacterId(c.id);
            set({ me: c, meLoading: false });
        },

        forgetCharacter() {
            setCharacterId(null);
            set({ me: null, meLoading: false });
        },

        setPortraitError(characterId, error) {
            set(s => ({ portraitErrors: { ...s.portraitErrors, [characterId]: error } }));
        },

        clearPortraitError(characterId) {
            set(s => {
                if (!(characterId in s.portraitErrors)) return s;
                const { [characterId]: _, ...rest } = s.portraitErrors;
                return { portraitErrors: rest };
            });
        },

        toast(text, tone = 'info') {
            const id = ++toastId;
            set(s => ({ toasts: [...s.toasts, { id, text, tone }] }));
            setTimeout(() => get().dismissToast(id), tone === 'error' ? 7000 : 3500);
        },

        dismissToast(id) {
            set(s => ({ toasts: s.toasts.filter(t => t.id !== id) }));
        },
    };
});

/** Run an async action and toast its error, if any. Returns undefined on failure. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
        return await fn();
    } catch (err) {
        useApp.getState().toast((err as Error).message, 'error');
        return undefined;
    }
}
