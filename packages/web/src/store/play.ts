/**
 * The session you're playing: transcript, players (each sitting as their
 * character), game state, the party, and the live DM turn.
 *
 * Sync rules: history is loaded over REST, then we join the table over the
 * WebSocket and apply live events on top. If we joined while a DM turn was
 * already running (or reconnected after missing events), the transcript is
 * reloaded once that turn ends, so nobody ends up with half a turn.
 */
import { create } from 'zustand';
import { createBrowserPlayer, Narration, type NarrationState } from '../audio/narration';
import { TurnNarration, type PlayerPreface } from '../audio/turn-narration';
import { playSfx, unlockSfx } from '../audio/sfx';
import { dismissDice, presentDice, promptForTool, reducedDiceMotion, resetDice, useDiceTray } from '../dice/presentation';
import { eventRoll, freeRoll, saveRoll, skillRoll } from '../dice/rolls';
import { api } from '../lib/api';
import { socket } from '../lib/socket';
import type { ArenaBackground, CampaignPortrait, CombatPicture, Enemy, GameState, InitiativePrompt, PlayerRollPrompt, PublicVotePrompt, PartyMember, PlayerInfo, PlayerSpeech, RecordedThrow, ScenePicture, SceneView, ServerMessage, StartLocation, TurnCheckpointSummary } from '../lib/types';
import { withArenaBackgrounds } from '../play/arena-backgrounds';
import { withCombatPictures } from '../play/combat-pictures';
import { withScenePictures } from '../play/scene-pictures';
import { HeldUpdates } from '../play/held';
import { applyLive, fromTranscript, isHeldBack, segmentKey, type Item } from '../play/transcript';
import { enqueueAnimation, resetAnimations, useAnimations } from './animation';
import { useSettings } from './settings';
import type { PlayerPresence, PresenceState, TableChatMessage } from '../lib/table-chat-types';
import { chatDraft } from '../play/table-chat';
import type { AllyReveal, DmReveal } from '../play/dm-reveal';

/** Playback controls and the passage currently being read aloud. */
export const useNarration = create<NarrationState>(() => ({ key: null, playing: false, speech: null }));

export const browserPlayer = createBrowserPlayer();
let dictationActive = false;
let synthesisDone = false;
const synthesizedTools = new Set<string>();
function updateAllyReveal(synthesized: readonly string[] = []): void {
    const { allyReveal, items } = usePlay.getState();
    if (!allyReveal.length) return;
    const { key, speech } = narration.state;
    const through = speech ? items.findIndex(item => item.key === key) : -1;
    const next = allyReveal
        .map(ally => !ally.synthesized && synthesized.includes(ally.key) ? { ...ally, synthesized: true } : ally)
        .filter(ally => {
            const at = items.findIndex(item => item.key === ally.key);
            if (at < 0 || at <= through) return false;
            // Failed/empty speech becomes readable once earlier audio has finished.
            // A queued or buffering clip still counts; only onPlaying reveals it.
            return !ally.synthesized || narration.hasPending(queuedKey => {
                const index = items.findIndex(item => item.key === queuedKey);
                return index < 0 || index <= at;
            });
        });
    if (next.length !== allyReveal.length || next.some((ally, index) => ally !== allyReveal[index])) {
        usePlay.setState({ allyReveal: next });
    }
}

function updateDmReveal(): void {
    const { dmReveal, items } = usePlay.getState();
    if (!dmReveal) return;
    let reveal = dmReveal;
    if (!liveNarration.pending) {
        if (narration.idle && synthesisDone) {
            usePlay.setState({ dmReveal: null });
            return;
        }
        // An automatic roll can finish on the server before its introduction is
        // spoken. Its result audio may already be queued behind the dice, so wait
        // only for speech BEFORE this tool, not for the entire audio queue to empty.
        const reached = dmReveal.pendingTools?.filter(toolKey => {
            if (!synthesisDone && !synthesizedTools.has(toolKey)) return false;
            const at = items.findIndex(item => item.key === toolKey);
            return at >= 0 && !narration.hasPending(key => {
                const index = items.findIndex(item => item.key === key);
                return index < at; // Unknown clips also wait; never skip a possible introduction.
            });
        }) ?? [];
        if (reached.length) {
            const throughTool = [...items].reverse().find(item => item.key === dmReveal.throughTool || reached.includes(item.key))?.key;
            reveal = { ...dmReveal, key: null, speech: null, throughTool,
                pendingTools: dmReveal.pendingTools?.filter(key => !reached.includes(key)),
            };
        }
    }
    const { key, speech } = narration.state;
    if (speech && items.some((item, index) => index >= dmReveal.from && item.kind === 'dm' && item.key === key)) {
        reveal = { ...reveal, key, speech };
    }
    if (reveal !== dmReveal) usePlay.setState({ dmReveal: reveal });
}
const narration = new Narration({
    player: browserPlayer,
    onChange: state => {
        useNarration.setState(state);
        updateAllyReveal();
        updateDmReveal();
    },
    // Keep the result narration quiet through both the roll and its collapse into chat.
    // A settled tray stays in `last` until the handoff animation dismisses it.
    held: key => {
        const { queue, last } = useDiceTray.getState();
        return queue.length > 0 || last !== null
            || isHeldBack(usePlay.getState().items, useAnimations.getState().queue, key);
    },
});
const liveNarration = new TurnNarration(narration, playerKeys => {
    updateAllyReveal(playerKeys);
    updateDmReveal();
});

/** Dictation never changes the saved voice preference. */
export function setDictationActive(active: boolean): void {
    dictationActive = active;
    if (active) usePlay.setState({ dmReveal: null, allyReveal: [] });
    narration.setSuppressed(active);
}

useSettings.subscribe((s, prev) => {
    const isPlayer = (key: string | null) => usePlay.getState().items.some(item => item.kind === 'player' && item.key === key);
    if (prev.voice && !s.voice) {
        usePlay.setState({ dmReveal: null });
        liveNarration.muteDm();
        narration.discard(key => !isPlayer(key));
    }
    const latestPlayer = [...usePlay.getState().items].reverse().find(item => item.kind === 'player');
    const ownTurn = latestPlayer?.kind === 'player' && latestPlayer.playerId === socket.playerId;
    if ((prev.playerVoice && !s.playerVoice) || (prev.hearSelf && !s.hearSelf && ownTurn)) {
        usePlay.setState({ allyReveal: [] });
        liveNarration.cancelPlayer();
        narration.discard(isPlayer);
    }
});

/**
 * Table updates (HP, the fight, the scene) wait while a combat card rolls its
 * dice, like the chat does, so the side panel doesn't spoil them (see
 * `HeldUpdates`). The card's damage and healing steps lower and raise HP as
 * they land (`revealHp`).
 */
type TableUpdate = Extract<ServerMessage, { type: 'game_state' | 'character_updated' }>;
let runningTool: string | null = null;
const busyNow = () => [...useAnimations.getState().queue, ...(runningTool ? [runningTool] : [])];
const isBusy = (key: string) => key === runningTool || useAnimations.getState().queue.includes(key);

/**
 * The live turn's identity. Late audio from older turns must never play
 * over the current player or DM. Null allows joining a turn partway through.
 */
let liveTurnId: string | null = null;

interface PlayState {
    playerRoll: PlayerRollPrompt | null;
    roll(rollId: string, diceThrow?: RecordedThrow): void;
    initiative: InitiativePrompt | null;
    /** Live rolls already shown on the ready-up board; playback starts after those rolls. */
    revealedInitiatives: string[];
    rollInitiative(initiativeId: string, characterId: string): void;
    publicVote: PublicVotePrompt | null;
    castVote(voteId: string, voterId: string, optionId: string | null): void;
    sessionId: string | null;
    campaignId: string | null;
    sessionTitle: string;
    campaignName: string;
    openingPrompts: string[];
    loading: boolean;
    loadError: string | null;
    items: Item[];
    players: PlayerInfo[];
    tableChat: TableChatMessage[];
    presence: PlayerPresence[];
    /** The table is working through player messages. */
    busy: boolean;
    /** The DM is replying right now (between dm_start and dm_done). */
    dmActive: boolean;
    /** Latest audible chunk of the live response; null shows all text. */
    dmReveal: DmReveal | null;
    /** AI ally messages not yet reached by their live character voice. */
    allyReveal: AllyReveal[];
    seated: boolean;
    gameState: GameState | null;
    scene: SceneView | null;
    /** Where the party started this session, so its picture stays at the top of the chat. */
    startLocation: StartLocation | null;
    /**
     * Pictures of the places the party has been, by location name. Kept apart
     * from `scene` (which can be held back behind a combat card), and only
     * ever added to.
     */
    pictures: Record<string, string>;
    /**
     * Portraits of NPCs and monsters the party has encountered, by lowercase
     * name or srd_index. Only ever added to so earlier transcript cards keep them.
     */
    portraits: Record<string, string>;
    campaignPortraits: CampaignPortrait[];
    combatPictures: Record<string, CombatPicture>;
    arenaBackgrounds: Record<string, ArenaBackground>;
    scenePictures: Record<string, ScenePicture>;
    party: PartyMember[];
    ttsEnabled: boolean;
    context: { tokens: number | null; window: number } | null;
    /** Saved pre-turn checkpoints for Retry, Undo, and Rewind. */
    checkpoints: TurnCheckpointSummary[];
    /** Populated when Undo restores the sender's last message back into the composer. */
    restoredDraft: { seq: number; text: string } | null;
    /** The last problem with something this player sent. */
    notice: string | null;

    open(sessionId: string): Promise<void>;
    close(): void;
    say(text: string): void;
    tableSay(text: string): void;
    typing(state: PresenceState): void;
    abort(): void;
    retryTurn(): void;
    undoTurn(): void;
    rewind(checkpointId: string): void;
    /** Read a DM message aloud (again), stopping whatever was playing. */
    narrate(key: string, text: string): void;
    narratePlayer(key: string, speech: PlayerSpeech): void;
    /** Stop reading aloud. */
    stopNarration(): void;
    /** A rolling combat card just showed `name` at `hp`: show it in the panel too, ahead of the held-back state. */
    revealHp(name: string, hp: number): void;
    dismissNotice(): void;
    refreshParty(): Promise<void>;
}

const empty = {
    playerRoll: null as PlayerRollPrompt | null,
    initiative: null as InitiativePrompt | null, revealedInitiatives: [] as string[],
    publicVote: null as PublicVotePrompt | null,
    sessionId: null, campaignId: null, sessionTitle: '', campaignName: '', loading: false, loadError: null,
    openingPrompts: [] as string[],
    items: [] as Item[], players: [] as PlayerInfo[], busy: false, dmActive: false, seated: false,
    dmReveal: null as DmReveal | null,
    allyReveal: [] as AllyReveal[],
    tableChat: [] as TableChatMessage[], presence: [] as PlayerPresence[],
    gameState: null, scene: null, startLocation: null as StartLocation | null,
    pictures: {} as Record<string, string>, portraits: {} as Record<string, string>,
    campaignPortraits: [] as CampaignPortrait[],
    party: [] as PartyMember[], ttsEnabled: false, context: null, notice: null,
    checkpoints: [] as TurnCheckpointSummary[],
    restoredDraft: null as { seq: number; text: string } | null,
    combatPictures: {} as Record<string, CombatPicture>,
    arenaBackgrounds: {} as Record<string, ArenaBackground>,
    scenePictures: {} as Record<string, ScenePicture>,
};

/** `pictures` plus any new ones from a scene (the same object when nothing is new). */
export function withPictures(pictures: Record<string, string>, scene: SceneView | null | undefined): Record<string, string> {
    const add = Object.entries(scene?.pictures ?? {}).filter(([name, url]) => pictures[name] !== url);
    return add.length ? { ...pictures, ...Object.fromEntries(add) } : pictures;
}

/** `portraits` plus any new NPC/monster portraits from a scene (the same object when nothing is new). */
export function withPortraits(portraits: Record<string, string>, scene: SceneView | null | undefined): Record<string, string> {
    const add = Object.entries(scene?.portraits ?? {}).filter(([key, url]) => portraits[key] !== url);
    return add.length ? { ...portraits, ...Object.fromEntries(add) } : portraits;
}

let tablesSeen = 0;
let resyncAfterTurn = false;
let restoredDraftSeq = 0;

/** Someone sat down as a character who wasn't in the party yet (sitting down adds them). */
function newcomers(players: PlayerInfo[], party: PartyMember[]): boolean {
    const known = new Set(party.map(c => c.id));
    return players.some(p => p.characterIds.some(id => !known.has(id)));
}

export function myCharacterIds(players: readonly PlayerInfo[]): string[] {
    return players.find(p => p.id === socket.playerId)?.characterIds ?? [];
}

/** Whether `name` is one of the characters currently controlled by this player. */
export function isMyCharacterName(name: string, party: readonly PartyMember[], players: readonly PlayerInfo[]): boolean {
    const ids = myCharacterIds(players);
    if (!ids.length) return false;
    const match = party.find(c => c.name.toLowerCase() === name.toLowerCase());
    return !!match && ids.includes(match.id);
}

export const usePlay = create<PlayState>((set, get) => {
    // Live speech announced since the last voice turn. An addressed ally can
    // follow a human message before dm_start (or reply without a DM turn at all).
    const pendingSpeech = new Map<string, PlayerSpeech>();
    function takePlayerPrefaces(turnId: string): PlayerPreface[] {
        const speeches = pendingSpeech.has(turnId) ? [...pendingSpeech.values()] : [];
        pendingSpeech.clear();
        const { items, ttsEnabled, campaignId } = get();
        const settings = useSettings.getState();
        if (!ttsEnabled || !campaignId || !settings.playerVoice) return [];
        return speeches.flatMap(speech => {
            const item = items.find(item => item.kind === 'player' && item.key === speech.id);
            if (!settings.hearSelf && item?.kind === 'player' && item.playerId === socket.playerId) return [];
            const speechId = speech.id;
            return [{ key: speechId, read: (onClip, signal) => api.narratePlayer(campaignId, speechId, onClip, signal) }];
        });
    }

    const presenceTimers = new Map<string, ReturnType<typeof setTimeout>>();
    function clearPresence(): void {
        for (const timer of presenceTimers.values()) clearTimeout(timer);
        presenceTimers.clear();
        set({ presence: [] });
    }
    function receivePresence(p: PlayerPresence): void {
        clearTimeout(presenceTimers.get(p.playerId));
        presenceTimers.delete(p.playerId);
        const remaining = get().presence.filter(entry => entry.playerId !== p.playerId);
        if (p.state === 'idle') { set({ presence: remaining }); return; }
        set({ presence: [...remaining, p] });
        // A local fallback TTL also works when a player's clock differs from the server.
        presenceTimers.set(p.playerId, setTimeout(() => {
            presenceTimers.delete(p.playerId);
            set({ presence: get().presence.filter(entry => entry.playerId !== p.playerId) });
        }, 6000));
    }

    async function load(sessionId: string): Promise<void> {
        const { session, transcript, busy, openingPrompts, startLocation, combatPictures, scenePictures, arenaBackgrounds } = await api.session(sessionId);
        const detail = session.campaign_id ? await api.campaign(session.campaign_id) : null;
        if (get().sessionId !== sessionId) return; // navigated away meanwhile
        set({
            campaignId: session.campaign_id,
            sessionTitle: session.title,
            campaignName: detail?.campaign.name ?? '',
            openingPrompts: openingPrompts ?? [],
            items: fromTranscript(transcript),
            busy,
            party: detail?.characters ?? [],
            gameState: detail?.gameState ?? null,
            scene: detail?.scene ?? null,
            startLocation: startLocation ?? null,
            pictures: withPictures(get().pictures, detail?.scene),
            portraits: withPortraits(get().portraits, detail?.scene),
            campaignPortraits: detail?.campaignPortraits ?? [],
            combatPictures: withCombatPictures(get().combatPictures, combatPictures ?? []),
            arenaBackgrounds: withArenaBackgrounds(get().arenaBackgrounds, arenaBackgrounds ?? []),
            scenePictures: withScenePictures(get().scenePictures, scenePictures ?? []),
            ttsEnabled: detail?.tts.enabled ?? false,
        });
    }

    async function resync(): Promise<void> {
        const id = get().sessionId;
        set({ dmReveal: null, allyReveal: [] });
        resyncAfterTurn = false;
        dropHeld();
        resetAnimations();
        if (id) await load(id).catch(() => {});
    }

    const held = new HeldUpdates<TableUpdate>(applyTableUpdate);
    const releaseHeld = () => held.release(isBusy);

    function dropHeld(): void {
        held.clear();
        runningTool = null;
    }

    function applyTableUpdate(msg: TableUpdate, afterCard: boolean): void {
        const state = get();
        if (msg.type === 'game_state') {
            const wasCombat = !!state.gameState?.combat?.active;
            set({
                gameState: msg.state,
                scene: msg.scene,
                pictures: withPictures(state.pictures, msg.scene),
                portraits: withPortraits(state.portraits, msg.scene),
            });
            const combat = msg.state.combat;
            const current = combat?.active ? combat.initiative[combat.currentTurn] : undefined;
            const prev = state.gameState?.combat?.active ? state.gameState.combat.initiative[state.gameState.combat.currentTurn] : undefined;
            // A chime when it becomes one of your characters' turn (a combat card chimes its own "Your turn").
            if (!afterCard && wasCombat && current && current.id !== prev?.id && myCharacterIds(state.players).includes(current.id)) playSfx('turn');
            return;
        }
        const at = state.party.findIndex(c => c.id === msg.character.id);
        if (at === -1) return;
        const old = state.party[at];
        const party = state.party.slice();
        party[at] = { ...old, ...msg.character };
        set({ party });
        if (msg.character.portrait !== old.portrait) void get().refreshParty();
    }

    useAnimations.subscribe((s, prev) => {
        if (s.queue === prev.queue) return;
        releaseHeld();
        narration.resume();
        if (!s.queue.length && !get().busy && resyncAfterTurn) void resync();
    });
    useDiceTray.subscribe((s, prev) => {
        if (s.queue !== prev.queue || s.last !== prev.last) narration.resume();
    });

    function onMessage(msg: ServerMessage): void {
        const state = get();
        if (!state.sessionId) return;
        switch (msg.type) {
            case 'table': {
                if (msg.sessionId !== state.sessionId) return;
                pendingSpeech.clear();
                set({ dmReveal: null, allyReveal: [] });
                clearPresence();
                for (const p of msg.presence ?? []) receivePresence(p);
                tablesSeen++;
                if (tablesSeen > 1) narration.stop();
                liveNarration.reset();
                liveTurnId = msg.turnId ?? null;
                if (msg.initiative) runningTool = msg.initiative.toolCallId;
                if (msg.playerRoll) runningTool = msg.playerRoll.toolCallId;
                if (msg.publicVote) runningTool = msg.publicVote.toolCallId;
                set({
                    playerRoll: msg.playerRoll ?? null,
                    initiative: msg.initiative ?? null,
                    publicVote: msg.publicVote ?? null,
                    revealedInitiatives: msg.initiative ? [...new Set([...state.revealedInitiatives, msg.initiative.toolCallId])] : state.revealedInitiatives,
                    players: msg.players, busy: msg.busy, gameState: msg.gameState, scene: msg.scene,
                    pictures: withPictures(state.pictures, msg.scene),
                    portraits: withPortraits(state.portraits, msg.scene),
                    seated: true,
                    tableChat: msg.tableChat ?? [],
                    combatPictures: withCombatPictures(state.combatPictures, msg.combatPictures ?? []),
                    arenaBackgrounds: withArenaBackgrounds(state.arenaBackgrounds, msg.arenaBackgrounds ?? []),
                    scenePictures: withScenePictures(state.scenePictures, msg.scenePictures ?? []),
                    checkpoints: msg.checkpoints ?? [],
                });
                // A reconnect may have missed events; a running turn is only partly visible.
                if (msg.busy) resyncAfterTurn = true;
                else if (tablesSeen > 1) void resync();
                if (newcomers(msg.players, state.party)) void get().refreshParty();
                return;
            }
            case 'table_chat':
                if (!state.tableChat.some(entry => entry.id === msg.id)) set({ tableChat: [...state.tableChat, msg].slice(-200) });
                return;
            case 'presence':
                receivePresence(msg);
                return;
            case 'checkpoints':
                set({ checkpoints: msg.checkpoints });
                return;
            case 'restored': {
                pendingSpeech.clear();
                resyncAfterTurn = false;
                set({ dmReveal: null, allyReveal: [] });
                narration.stop();
                liveTurnId = null;
                liveNarration.reset();
                dropHeld();
                resetAnimations();
                resetDice();
                const restoredDraft = msg.restoreDraft && msg.restoreDraft.playerId === socket.playerId
                    ? { seq: ++restoredDraftSeq, text: msg.restoreDraft.text }
                    : state.restoredDraft;
                set({
                    items: fromTranscript(msg.transcript),
                    gameState: msg.gameState,
                    scene: msg.scene,
                    pictures: withPictures(state.pictures, msg.scene),
                    portraits: withPortraits(state.portraits, msg.scene),
                    checkpoints: msg.checkpoints,
                    combatPictures: withCombatPictures({}, msg.combatPictures),
                    scenePictures: withScenePictures({}, msg.scenePictures),
                    arenaBackgrounds: withArenaBackgrounds({}, msg.arenaBackgrounds),
                    dmActive: false,
                    initiative: null,
                    revealedInitiatives: [],
                    playerRoll: null,
                    publicVote: null,
                    notice: null,
                    restoredDraft,
                });
                return;
            }
            case 'player_roll_result': {
                const { prompt, event, diceThrow } = msg;
                if (prompt.playerId !== socket.playerId || useSettings.getState().dice === 'off' || reducedDiceMotion()) return;
                const roll = eventRoll(event);
                if (!roll || useDiceTray.getState().revealedRolls.includes(prompt.id)) return;
                useDiceTray.setState(s => ({ revealedRolls: [...s.revealedRolls, prompt.id] }));
                const remembered = promptForTool(prompt.toolCallId);
                presentDice(roll, diceThrow?.gesture, {
                    source: 'player', toolCallId: prompt.toolCallId, characterId: prompt.characterId, throw: diceThrow,
                    prompt: { ...prompt, eyebrow: '', minimized: remembered?.minimized ?? false },
                });
                return;
            }
            case 'player_roll':
                if (msg.prompt) {
                    runningTool = msg.prompt.toolCallId;
                    if (msg.prompt.playerId === socket.playerId) {
                        const last = useDiceTray.getState().last;
                        if (last) dismissDice(last.id);
                    }
                }
                set({ playerRoll: msg.prompt });
                return;
            case 'initiative':
                if (msg.prompt) {
                    runningTool = msg.prompt.toolCallId;
                    if (msg.prompt.entries.some(e => !e.result && !!e.playerId && e.playerId === socket.playerId)) {
                        const last = useDiceTray.getState().last;
                        if (last) dismissDice(last.id);
                    }
                }
                set({ initiative: msg.prompt,
                    revealedInitiatives: msg.prompt ? [...new Set([...state.revealedInitiatives, msg.prompt.toolCallId])] : state.revealedInitiatives });
                return;
            case 'public_vote':
                if (msg.prompt) runningTool = msg.prompt.toolCallId;
                set({ publicVote: msg.prompt });
                return;
            case 'players':
                set({ players: msg.players });
                for (const p of state.presence) {
                    if (!msg.players.some(player => player.id === p.playerId && player.online)) receivePresence({ ...p, state: 'idle' });
                }
                if (newcomers(msg.players, state.party)) void get().refreshParty();
                return;
            case 'busy':
                if (!msg.busy) pendingSpeech.clear();
                set({ busy: msg.busy });
                // Rejoining during initiative must not let the history refresh skip
                // the first attack or reveal its HP/narration before impact.
                if (!msg.busy && resyncAfterTurn && !useAnimations.getState().queue.length) void resync();
                return;
            case 'dm_start':
                set({ dmReveal: null });
                synthesisDone = false;
                synthesizedTools.clear();
                liveTurnId = msg.turnId ?? 'legacy';
                liveNarration.start(liveTurnId, takePlayerPrefaces(liveTurnId));
                // Older servers don't send tts_done, so only pace explicitly announced narration.
                set({ dmActive: true, dmReveal: msg.narration === true && useSettings.getState().voice && !dictationActive
                    ? { from: state.items.length, key: null, speech: null } : null });
                return;
            case 'dm_done':
                set({ dmActive: false, items: applyLive(state.items, msg), context: { tokens: msg.contextTokens, window: msg.contextWindow } });
                runningTool = null;
                releaseHeld();
                return;
            case 'dm_error':
                pendingSpeech.clear();
                set({ dmActive: false, dmReveal: null, allyReveal: [], initiative: null, playerRoll: null, publicVote: null, items: applyLive(state.items, msg) });
                runningTool = null;
                releaseHeld();
                return;
            case 'tool_start':
                runningTool = msg.id;
                set({
                    items: applyLive(state.items, msg),
                    dmReveal: state.dmReveal && msg.narration ? {
                        ...state.dmReveal, pendingTools: [...(state.dmReveal.pendingTools ?? []), msg.id],
                    } : state.dmReveal,
                });
                return;
            case 'tool_end': {
                // Character checks and DM rolls share the reveal queue, so narration
                // cannot spoil their inline dice animation.
                const diceActive = useSettings.getState().dice !== 'off' && !reducedDiceMotion();
                const hasCombat = !!msg.events?.some(e => e.type !== 'text');
                const inCombat = !!state.gameState?.combat?.active;
                let shouldAnimate = false;
                if (!msg.isError && diceActive) {
                    if (msg.name === 'roll_dice') {
                        shouldAnimate = !!freeRoll(msg.result);
                    } else if (msg.name === 'skill_check' && !hasCombat) {
                        const roll = skillRoll(msg.result);
                        shouldAnimate = !!roll;
                    } else if (msg.name === 'saving_throw' && !inCombat) {
                        const roll = saveRoll(msg.events ?? []);
                        shouldAnimate = !!roll;
                    } else {
                        shouldAnimate = hasCombat;
                    }
                }
                if (shouldAnimate) enqueueAnimation(msg.id);
                runningTool = null;
                set({
                    items: applyLive(get().items, msg),
                    initiative: state.initiative?.toolCallId === msg.id ? null : state.initiative,
                    publicVote: state.publicVote?.toolCallId === msg.id ? null : state.publicVote,
                });
                releaseHeld();
                return;
            }
            case 'player_speech': {
                set({ items: applyLive(state.items, msg) });
                pendingSpeech.set(msg.speech.id, msg.speech);
                if (!msg.autoPlay) return;
                const prefixes = takePlayerPrefaces(msg.speech.id);
                if (prefixes.length) {
                    if (
                        msg.afterTurnId
                        && msg.afterClips
                        && msg.afterClips > 0
                        && useSettings.getState().voice
                        && liveTurnId === msg.afterTurnId
                        && liveNarration.turnId === msg.afterTurnId
                    ) {
                        // Post-DM chime-ins have only the ally left to read.
                        liveNarration.append(msg.afterTurnId, msg.afterClips, prefixes[prefixes.length - 1]);
                    } else {
                        set({ dmReveal: null });
                        liveTurnId = msg.speech.id;
                        liveNarration.start(msg.speech.id, prefixes);
                    }
                }
                return;
            }
            case 'player_message': {
                const hideAlly = msg.messageId && msg.playerId.startsWith('ally:')
                    && state.campaignId && state.ttsEnabled && useSettings.getState().playerVoice && !dictationActive;
                set({ items: applyLive(state.items, msg), allyReveal: hideAlly
                    ? [...state.allyReveal, { key: msg.messageId!, synthesized: false }]
                    : state.allyReveal });
                return;
            }
            case 'player_portrait':
            case 'text_delta':
            case 'thinking_delta':
                set({ items: applyLive(state.items, msg) });
                return;
            case 'game_state':
            case 'character_updated':
                held.add(msg, busyNow());
                return;
            case 'location_picture':
                set({ pictures: { ...state.pictures, [msg.location]: msg.url } });
                return;
            case 'combat_picture':
                if (msg.sessionId === state.sessionId) set({ combatPictures: withCombatPictures(state.combatPictures, [msg.picture]) });
                return;
            case 'arena_background':
                if (msg.sessionId === state.sessionId) set({ arenaBackgrounds: withArenaBackgrounds(state.arenaBackgrounds, [msg.background]) });
                return;
            case 'scene_picture':
                if (msg.sessionId === state.sessionId) set({ scenePictures: withScenePictures(state.scenePictures, [msg.picture]) });
                return;
            case 'portrait_done':
                if (state.party.some(c => c.id === msg.characterId)) void get().refreshParty();
                return;
            case 'campaign_portraits':
                if (msg.campaignId === state.campaignId) set({ campaignPortraits: msg.portraits });
                return;
            case 'tts':
                if (msg.turnId && liveTurnId && msg.turnId !== liveTurnId) return;
                if (liveTurnId === null) liveTurnId = msg.turnId ?? 'legacy';
                if (liveNarration.turnId !== liveTurnId) {
                    liveNarration.start(liveTurnId, undefined, msg.index);
                }
                liveNarration.accept(liveTurnId, {
                    index: msg.index, url: useSettings.getState().voice ? msg.url : null,
                    key: segmentKey(state.items, msg.segment, state.dmReveal?.from), speed: msg.speed,
                    text: msg.text, speaker: msg.speaker,
                });
                return;
            case 'tts_pause':
                if (msg.turnId !== liveTurnId) return;
                synthesizedTools.add(msg.toolCallId);
                updateDmReveal();
                return;
            case 'tts_done':
                if (msg.turnId !== liveTurnId) return;
                synthesisDone = true;
                updateDmReveal();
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
            pendingSpeech.clear();
            clearPresence();
            resyncAfterTurn = false;
            narration.stop();
            liveTurnId = null;
            liveNarration.reset();
            dropHeld();
            resetAnimations();
            tablesSeen = 0;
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
            pendingSpeech.clear();
            clearPresence();
            resyncAfterTurn = false;
            socket.leave();
            narration.stop();
            liveTurnId = null;
            liveNarration.reset();
            dropHeld();
            resetAnimations();
            set({ ...empty });
        },

        say(text) {
            const message = chatDraft(text, 'dm');
            if (!message.text) return;
            if (message.type === 'say') { get().stopNarration(); browserPlayer.unlock(); unlockSfx(); }
            socket.send(message);
        },

        tableSay(text) {
            const trimmed = text.trim();
            if (trimmed) socket.send({ type: 'table_chat', text: trimmed });
        },

        typing(state) {
            if (get().seated && socket.state === 'open') socket.send({ type: 'typing', state });
        },

        rollInitiative(initiativeId, characterId) {
            browserPlayer.unlock();
            unlockSfx();
            socket.send({ type: 'roll_initiative', initiativeId, characterId });
        },
        roll(rollId, diceThrow) {
            browserPlayer.unlock();
            unlockSfx();
            socket.send({ type: 'roll', rollId, ...(diceThrow ? { throw: diceThrow } : {}) });
        },
        castVote(voteId, voterId, optionId) {
            browserPlayer.unlock();
            unlockSfx();
            socket.send({ type: 'cast_vote', voteId, voterId, optionId });
        },

        abort() {
            socket.send({ type: 'abort' });
            get().stopNarration();
            resetDice();
        },

        retryTurn() {
            browserPlayer.unlock();
            unlockSfx();
            socket.send({ type: 'retry_turn' });
        },

        undoTurn() {
            socket.send({ type: 'undo_turn' });
        },

        rewind(checkpointId) {
            socket.send({ type: 'rewind', checkpointId });
        },

        narrate(key, text) {
            const campaignId = get().campaignId;
            if (!campaignId) return;
            set({ dmReveal: null, allyReveal: [] });
            const request = new AbortController();
            const ticket = narration.start({ key, onCancel: () => request.abort() });
            api.narrate(campaignId, text, clip => narration.push(ticket, clip.index, clip.url, key, clip.speed, clip), request.signal)
                .catch(err => { if (!request.signal.aborted) set({ notice: (err as Error).message }); })
                .finally(() => narration.end(ticket));
        },

        narratePlayer(key, speech) {
            const campaignId = get().campaignId;
            if (!campaignId) return;
            set({ dmReveal: null, allyReveal: [] });
            browserPlayer.unlock();
            const request = new AbortController();
            const ticket = narration.start({ key, onCancel: () => request.abort() });
            api.narratePlayer(campaignId, speech.id, clip => narration.push(ticket, clip.index, clip.url, key, clip.speed, clip), request.signal)
                .catch(err => { if (!request.signal.aborted) set({ notice: (err as Error).message }); })
                .finally(() => narration.end(ticket));
        },

        stopNarration() {
            set({ dmReveal: null, allyReveal: [] });
            narration.stop();
        },

        revealHp(name, hp) {
            const { party, gameState } = get();
            const patch = (enemies: Enemy[]) => (enemies.some(e => e.name === name) ? enemies.map(e => (e.name === name ? { ...e, hp } : e)) : enemies);
            set({
                party: party.some(c => c.name === name) ? party.map(c => (c.name === name ? { ...c, hp_current: hp } : c)) : party,
                gameState: gameState && {
                    ...gameState,
                    enemies: patch(gameState.enemies),
                    combat: gameState.combat && { ...gameState.combat, enemies: patch(gameState.combat.enemies) },
                },
            });
        },

        dismissNotice() {
            set({ notice: null });
        },

        async refreshParty() {
            const id = get().campaignId;
            if (!id) return;
            const detail = await api.campaign(id).catch(() => null);
            if (detail && get().campaignId === id) {
                if (!detail.tts.enabled) get().stopNarration();
                set({ party: detail.characters, ttsEnabled: detail.tts.enabled, campaignName: detail.campaign.name, campaignPortraits: detail.campaignPortraits ?? [] });
            }
        },
    };
});
