/**
 * The session you're playing: transcript, players and claims, game state,
 * the party, and the live DM turn.
 *
 * Sync rules: history is loaded over REST, then we join the table over the
 * WebSocket and apply live events on top. If we joined while a DM turn was
 * already running (or reconnected after missing events), the transcript is
 * reloaded once that turn ends, so nobody ends up with half a turn.
 */
import { create } from 'zustand';
import { createBrowserPlayer, Narration } from '../audio/narration';
import { playSfx } from '../audio/sfx';
import { api } from '../lib/api';
import { socket } from '../lib/socket';
import type { GameState, PartyMember, PlayerInfo, SceneView, ServerMessage } from '../lib/types';
import { applyLive, fromTranscript, type Item } from '../play/transcript';
import { enqueueAnimation, resetAnimations } from './animation';
import { useSettings } from './settings';

export const browserPlayer = createBrowserPlayer();
export const narration = new Narration({ player: browserPlayer });
narration.enabled = useSettings.getState().voice;
useSettings.subscribe(s => {
    narration.enabled = s.voice;
    if (!s.voice) narration.reset();
});

interface PlayState {
    sessionId: string | null;
    campaignId: string | null;
    sessionTitle: string;
    campaignName: string;
    loading: boolean;
    loadError: string | null;
    items: Item[];
    players: PlayerInfo[];
    /** The table is working through player messages. */
    busy: boolean;
    /** The DM is replying right now (between dm_start and dm_done). */
    dmActive: boolean;
    seated: boolean;
    gameState: GameState | null;
    scene: SceneView | null;
    party: PartyMember[];
    ttsEnabled: boolean;
    context: { tokens: number | null; window: number } | null;
    /** The last problem with something this player sent. */
    notice: string | null;

    open(sessionId: string): Promise<void>;
    close(): void;
    say(text: string): void;
    claim(characterId: string): void;
    release(characterId: string): void;
    abort(): void;
    dismissNotice(): void;
    refreshParty(): Promise<void>;
}

const empty = {
    sessionId: null, campaignId: null, sessionTitle: '', campaignName: '', loading: false, loadError: null,
    items: [] as Item[], players: [] as PlayerInfo[], busy: false, dmActive: false, seated: false,
    gameState: null, scene: null, party: [] as PartyMember[], ttsEnabled: false, context: null, notice: null,
};

let tablesSeen = 0;
let resyncAfterTurn = false;

const claimsKey = (sessionId: string) => `agentic-dungeons.claims.${sessionId}`;
function savedClaims(sessionId: string): string[] {
    try { return JSON.parse(localStorage.getItem(claimsKey(sessionId)) ?? '[]'); } catch { return []; }
}
function saveClaims(sessionId: string, ids: string[]): void {
    try { localStorage.setItem(claimsKey(sessionId), JSON.stringify(ids)); } catch { /* ignore */ }
}

export function myCharacterIds(players: PlayerInfo[]): string[] {
    return players.find(p => p.id === socket.playerId)?.characterIds ?? [];
}

export const usePlay = create<PlayState>((set, get) => {
    async function load(sessionId: string): Promise<void> {
        const { session, transcript, busy } = await api.session(sessionId);
        const detail = session.campaign_id ? await api.campaign(session.campaign_id) : null;
        if (get().sessionId !== sessionId) return; // navigated away meanwhile
        set({
            campaignId: session.campaign_id,
            sessionTitle: session.title,
            campaignName: detail?.campaign.name ?? '',
            items: fromTranscript(transcript),
            busy,
            party: detail?.characters ?? [],
            gameState: detail?.gameState ?? null,
            scene: detail?.scene ?? null,
            ttsEnabled: detail?.tts.enabled ?? false,
        });
    }

    async function resync(): Promise<void> {
        const id = get().sessionId;
        resyncAfterTurn = false;
        resetAnimations();
        if (id) await load(id).catch(() => {});
    }

    function onMessage(msg: ServerMessage): void {
        const state = get();
        if (!state.sessionId) return;
        switch (msg.type) {
            case 'table': {
                if (msg.sessionId !== state.sessionId) return;
                tablesSeen++;
                set({ players: msg.players, busy: msg.busy, gameState: msg.gameState, scene: msg.scene, seated: true });
                // A reconnect may have missed events; a running turn is only partly visible.
                if (msg.busy) resyncAfterTurn = true;
                else if (tablesSeen > 1) void resync();
                // The server forgot our claims (it restarted): take back our characters if they're free.
                if (myCharacterIds(msg.players).length === 0) {
                    const taken = new Set(msg.players.filter(p => p.online).flatMap(p => p.characterIds));
                    const party = new Set(state.party.map(c => c.id));
                    for (const id of savedClaims(state.sessionId)) {
                        if (party.has(id) && !taken.has(id)) socket.send({ type: 'claim', characterId: id });
                    }
                }
                return;
            }
            case 'players':
                set({ players: msg.players });
                saveClaims(state.sessionId, myCharacterIds(msg.players));
                return;
            case 'busy':
                set({ busy: msg.busy });
                if (!msg.busy && resyncAfterTurn) void resync();
                return;
            case 'dm_start':
                narration.reset();
                set({ dmActive: true });
                return;
            case 'dm_done':
                set({ dmActive: false, items: applyLive(state.items, msg), context: { tokens: msg.contextTokens, window: msg.contextWindow } });
                return;
            case 'dm_error':
                set({ dmActive: false, items: applyLive(state.items, msg) });
                return;
            case 'tool_end':
                // Combat cards animate one at a time; later chat waits for them.
                if (msg.events?.some(e => e.type !== 'text') && useSettings.getState().dice !== 'off') enqueueAnimation(msg.id);
                set({ items: applyLive(state.items, msg) });
                return;
            case 'player_message':
            case 'text_delta':
            case 'thinking_delta':
            case 'tool_start':
                set({ items: applyLive(state.items, msg) });
                return;
            case 'game_state': {
                const wasCombat = !!state.gameState?.combat?.active;
                set({ gameState: msg.state, scene: msg.scene });
                const combat = msg.state.combat;
                const current = combat?.active ? combat.initiative[combat.currentTurn] : undefined;
                const prev = state.gameState?.combat?.active ? state.gameState.combat.initiative[state.gameState.combat.currentTurn] : undefined;
                // A chime when it becomes one of your characters' turn.
                if (wasCombat && current && current.id !== prev?.id && myCharacterIds(state.players).includes(current.id)) playSfx('turn');
                return;
            }
            case 'character_updated': {
                const at = state.party.findIndex(c => c.id === msg.character.id);
                if (at === -1) return;
                const old = state.party[at];
                const party = state.party.slice();
                party[at] = { ...old, ...msg.character };
                set({ party });
                if (msg.character.portrait !== old.portrait) void get().refreshParty();
                return;
            }
            case 'portrait_done':
                if (state.party.some(c => c.id === msg.characterId)) void get().refreshParty();
                return;
            case 'tts':
                narration.push(msg.index, msg.url);
                return;
            case 'error':
                set({ notice: msg.error });
                return;
        }
    }

    socket.subscribe(onMessage);

    return {
        ...empty,

        async open(sessionId) {
            if (get().sessionId === sessionId) return;
            narration.reset();
            resetAnimations();
            tablesSeen = 0;
            resyncAfterTurn = false;
            set({ ...empty, sessionId, loading: true });
            try {
                await load(sessionId);
                if (get().sessionId !== sessionId) return;
                set({ loading: false });
                socket.join(sessionId);
            } catch (err) {
                if (get().sessionId === sessionId) set({ loading: false, loadError: (err as Error).message });
            }
        },

        close() {
            socket.leave();
            narration.reset();
            resetAnimations();
            set({ ...empty });
        },

        say(text) {
            const trimmed = text.trim();
            if (trimmed) socket.send({ type: 'say', text: trimmed });
        },

        claim(characterId) {
            socket.send({ type: 'claim', characterId });
        },

        release(characterId) {
            socket.send({ type: 'release', characterId });
        },

        abort() {
            socket.send({ type: 'abort' });
            narration.reset();
        },

        dismissNotice() {
            set({ notice: null });
        },

        async refreshParty() {
            const id = get().campaignId;
            if (!id) return;
            const detail = await api.campaign(id).catch(() => null);
            if (detail && get().campaignId === id) set({ party: detail.characters, ttsEnabled: detail.tts.enabled });
        },
    };
});
