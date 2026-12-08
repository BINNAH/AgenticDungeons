/**
 * A Table is one live game session: the DM agent, the players sitting at it,
 * which characters they play, and the turn loop.
 *
 * Each player message becomes one DM turn, run one at a time. The speaker's
 * claimed characters become that turn's PlayerTurn, so the DM can only act
 * for the person who actually spoke. The identity comes from the server-side
 * connection, never from anything the client or the model asserts.
 *
 * A player sits down as their character (the web app has no other player
 * name), so that character's name is the seat's. Claims live here, by
 * connection. Who plays whom is also saved in the party data by player name,
 * so the MCP server knows whose characters are whose. A player
 * character nobody here is playing runs on autopilot in combat (the engine
 * plays their turns), so one absent player doesn't stall the fight.
 */
import { Agent, type AgentEvent, type AgentMessage } from '@mariozechner/pi-agent-core';
import type { AssistantMessage, Message } from '@mariozechner/pi-ai';
import {
    allyAddressedChatAllowed, allyProactiveChatAllowed, createPlayerTurn, dmActions, dmPromptsSpecificHuman, DM_SYSTEM_PROMPT,
    effectiveAllyChattiness, findAddressedAlly, formatGroundItem, getCampaignTemplate, getConditions, getEffectiveHp, getEffectiveHpMax,
    isProactiveCooldownReady, lootAt, npcsAtLocation, PartyMembershipError, pickProactiveAlly, samePlayer,
    type ActionContext, type AllyCharacterState, type AllyChatReply, type CampaignCharacter, type CombatEvent, type DiceAppearance, type GameDB, type GameState, type InitiativeRequest, type NpcBrain, type PlayerTurn, type PlayerRollRequest, type PublicVoteBallot, type PublicVoteRequest, type PublicVoteResult,
} from '@agentic-dungeons/engine';
import type { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { createCompactor } from './compaction';
import { classifyPlayerExpression, matchExpression } from './images/portraits';
import { expressionForDirection } from './portrait-expressions';
import type { CombatPictures, CombatSnapshot } from './images/combat';
import type { ArenaBackgrounds } from './images/arenas';
import {
    GENERATE_IMAGE_DESCRIPTION, GENERATE_IMAGE_RULES, GENERATE_IMAGE_TOOL_NAME,
    generateImageParameters, type ScenePictures,
} from './images/scene';
import { evaluateNonCombatMoment } from './images/moments';
import type { CampaignPortraitService } from './images/campaign-portraits';
import {
    collectImprovisedCharacters, fallbackImprovisedAppearance, writeImprovisedPortraitPrompt,
    type SpawnedEnemyHint,
} from './images/improvised-portraits';
import { assistantText, assistantThinking, type LlmBinding } from './llm';
import { buildStateNote, buildSystemPrompt, playerMessageForModel, toTranscript } from './prompt';
import type { CampaignLiveStatus, PlayerInfo, PlayerPresence, PresenceState, ScenePicture, ServerMessage, TableChatMessage } from './protocol';
import { describeScene, type CampaignAssetUrl, type PictureUrl, type SceneView } from './scene';
import type { CharacterSnapshot, PortraitVariant, SessionStore, TurnCheckpoint } from './store';
import { NarrationChunker, SentenceChunker, type AudioCache, type TtsProvider } from './tts';
import { createVoiceCaster } from './tts/voices';
import { InitiativeGate } from './initiative';
import { PlayerRollGate } from './player-roll';
import { PublicVoteGate } from './vote';
import { rollerAppearance, withDiceAppearance } from './dice-appearance';
import { withDiceThrow, type RecordedThrow } from './dice-throw';
import type { PlayerSpeech } from './tts/player-speech';
import { ThinkingSplitter } from './thinking';

export interface TableDeps {
    db: GameDB;
    store: SessionStore;
    llm: LlmBinding | null;
    npcBrain: NpcBrain | null;
    tts: TtsProvider | null;
    audio: AudioCache;
    audioUrl(file: string): string;
    portraitUrl(filePath: string, version: number): string;
    /** Pictures of the adventure's locations. Null when image generation is off. */
    locationPictures: LocationPictureSource | null;
    /** Bundled campaign artwork (NPC/monster portraits). */
    campaignAssetUrl?: CampaignAssetUrl;
    combatPictures?: CombatPictures | null;
    scenePictures?: ScenePictures | null;
    /** Automatically illustrate memorable non-combat moments in the background. Default true. */
    autoScenePictures?: boolean;
    /** Campaign narrator, template NPC, and AI-improvised character portrait service. */
    campaignPortraits?: CampaignPortraitService | null;
    /** Automatically generate portraits for AI-improvised characters on the spot. Default true. */
    autoImprovisedPortraits?: boolean;
    arenaBackgrounds?: ArenaBackgrounds | null;
    /** Send to every connected client (character sheets are shared across tables). */
    broadcastAll(msg: ServerMessage): void;
}

export interface LocationPictureSource {
    url: PictureUrl;
    /** Paint these locations if they have no picture yet, the first one first. */
    prefetch(templateId: string, locationIds: string[]): void;
}

interface Seat {
    id: string;
    name: string;
    sockets: Set<WebSocket>;
}

export class Table {
    readonly sessionId: string;
    readonly campaignId: string;

    private readonly seats = new Map<string, Seat>();
    private readonly presence = new Map<WebSocket, PlayerPresence & { timer: NodeJS.Timeout }>();
    /** characterId → playerId */
    private readonly claims = new Map<string, string>();
    private agent: Agent | null = null;
    private turn: PlayerTurn | undefined;
    private queue: Promise<void> = Promise.resolve();
    private pending = 0;
    private pictureBefore: CombatSnapshot | null = null;
    private illustratedThisTurn = false;
    private hadCombatThisTurn = false;
    private movedLocationThisTurn = false;
    private turnMomentNotes: string[] = [];
    private highPriorityMoment = false;
    /** Non-combat DM turns since the last scene illustration (manual or automatic). */
    private turnsSinceScenePicture = Number.POSITIVE_INFINITY;
    /** Incremented on checkpoint restore so in-flight background moment evaluations discard stale renders. */
    private rewindGeneration = 0;
    private initiative: InitiativeGate | null = null;
    private playerRoll: PlayerRollGate | null = null;
    private publicVote: PublicVoteGate | null = null;
    /** toolCallId → cosmetic throw recorded when a player rolled for that tool. */
    private readonly toolThrows = new Map<string, RecordedThrow>();
    private readonly resolvedPlayerRolls = new Map<string, PlayerRollGate>();
    private turnAbort: AbortController | null = null;
    private narrationTurnId: string | null = null;
    private inlineThinking: ThinkingSplitter | null = null;
    /** Completed human-initiated non-combat DM turns since the last proactive ally chime-in. */
    private turnsSinceProactiveChimeIn = Number.POSITIVE_INFINITY;
    /** Monotonic counter for fair rotation across multiple AI allies. */
    private allySpeakSeq = 0;
    private readonly allyLastSpokeAt = new Map<string, number>();
    /** Player-visible notable beats collected during the active DM turn. */
    private turnHighlights: string[] = [];
    /** Late background system errors (e.g. async image failure) to surface on the next DM turn. */
    private pendingSystemErrors: { toolCallId?: string; message: string }[] = [];
    /** Scene picture tool calls whose failure was already reported synchronously to the DM. */
    private readonly reportedSceneFailures = new Set<string>();
    /** Newly spawned enemies during the current DM turn (for improvised character portrait detection). */
    private enemiesBeforeSpawn: Set<string> | null = null;
    private readonly spawnEnemyArgs = new Map<string, { name?: string; display_name?: string }[]>();
    private turnSpawnedEnemies: SpawnedEnemyHint[] = [];
    /** Improvised portrait subjects whose LLM prompt call is currently in flight. */
    private readonly pendingImprovisedSubjects = new Set<string>();

    constructor(private readonly deps: TableDeps, sessionId: string, campaignId: string) {
        this.sessionId = sessionId;
        this.campaignId = campaignId;
    }

    get busy(): boolean {
        return this.pending > 0;
    }

    /** Players with at least one connected socket. */
    get onlineCount(): number {
        return [...this.seats.values()].filter(s => s.sockets.size > 0).length;
    }

    get isEmpty(): boolean {
        return [...this.seats.values()].every(s => s.sockets.size === 0);
    }

    /** Live presence summary for the open lobby, or null when nobody is seated. */
    liveStatus(): CampaignLiveStatus | null {
        const online = [...this.seats.values()]
            .filter(s => s.sockets.size > 0)
            .map(s => ({
                id: s.id,
                name: s.name,
                characterIds: this.characterIdsOf(s.id),
            }));
        if (online.length === 0) return null;
        return {
            campaignId: this.campaignId,
            sessionId: this.sessionId,
            onlineCount: online.length,
            players: online,
            busy: this.busy,
        };
    }

    private broadcastLobby(): void {
        this.deps.broadcastAll({
            type: 'lobby_update',
            campaignId: this.campaignId,
            live: this.liveStatus(),
        });
    }

    /** Record a late background scene-painting failure so the DM sees it on the next turn. */
    noteSceneFailure(picture: ScenePicture): void {
        if (picture.status !== 'failed' || picture.auto) return;
        if (this.reportedSceneFailures.has(picture.toolCallId)) return;
        const detail = picture.error ?? 'Image generation failed.';
        const message = `Background image "${picture.caption}" failed: ${detail}`;
        if (!this.pendingSystemErrors.some(e => e.toolCallId === picture.toolCallId)) {
            this.pendingSystemErrors.push({ toolCallId: picture.toolCallId, message });
            if (this.pendingSystemErrors.length > 3) this.pendingSystemErrors.shift();
        }
    }

    // ── Seating ──────────────────────────────────────────────────

    /**
     * A socket sat down, as `characterId` when given (see `playAs`). Returns
     * why they couldn't play that character, if they couldn't; they're seated
     * anyway, watching.
     */
    sit(playerId: string, name: string, ws: WebSocket, characterId?: string): string | null {
        const seat = this.seats.get(playerId) ?? { id: playerId, name, sockets: new Set<WebSocket>() };
        seat.sockets.add(ws);
        this.seats.set(playerId, seat);
        let error: string | null = null;
        if (characterId) {
            error = this.playAs(seat, characterId);
            if (error) seat.name = name;
        } else {
            const renamed = seat.name !== name;
            seat.name = name;
            this.restoreClaims(seat, renamed);
        }
        this.initiative?.refresh();
        this.playerRoll?.refresh();
        this.publicVote?.refresh();
        const gameState = this.deps.db.loadGameState(this.campaignId);
        this.send(ws, {
            type: 'table',
            sessionId: this.sessionId,
            campaignId: this.campaignId,
            players: this.players(),
            busy: this.busy,
            turnId: this.narrationTurnId,
            gameState,
            scene: this.scene(gameState),
            combatPictures: this.deps.combatPictures?.list(this.sessionId) ?? [],
            scenePictures: this.deps.scenePictures?.list(this.sessionId) ?? [],
            arenaBackgrounds: this.deps.arenaBackgrounds?.list(this.sessionId) ?? [],
            initiative: this.initiative?.snapshot() ?? null,
            playerRoll: this.playerRoll?.snapshot() ?? null,
            publicVote: this.publicVote?.snapshot() ?? null,
            checkpoints: this.deps.store.listCheckpoints(this.sessionId),
            tableChat: this.deps.store.listTableChat(this.sessionId),
            presence: [...this.seats.keys()].map(id => this.presenceFor(id)).filter(p => p.state !== 'idle'),
        });
        this.paintAhead(gameState);
        // A fight already in progress when this feature was enabled can acquire its backdrop too.
        if (gameState.combat?.active && this.deps.arenaBackgrounds) {
            const messages = this.deps.store.getSession(this.sessionId)?.messages ?? [];
            const opening = toTranscript(messages).reverse().find(entry => entry.kind === 'tool'
                && (entry.details as { events?: CombatEvent[] } | undefined)?.events?.some(e => e.type === 'combat_start' || e.type === 'combat_end'));
            if (opening?.kind === 'tool' && opening.toolCallId) {
                const events = (opening.details as { events: CombatEvent[] }).events;
                if (!events.some(e => e.type === 'combat_end')) this.deps.arenaBackgrounds.capture(this.sessionId, opening.toolCallId, gameState);
            }
        }
        this.broadcast({ type: 'players', players: this.players() });
        this.broadcastLobby();
        return error;
    }

    /**
     * This seat plays `characterId` and nobody else: any other character it
     * held is let go. The character joins the party if they aren't in it, and
     * stops being an AI ally (someone's playing them now). Returns why not,
     * when they can't be played here.
     */
    private playAs(seat: Seat, characterId: string): string | null {
        const { db } = this.deps;
        const character = db.getCharacter(characterId);
        if (!character) return 'That character no longer exists. Choose another character.';
        if (character.died_at != null) return `${character.name} has died. Choose another character (or make a new one).`;
        this.pruneClaims();
        const holder = this.claims.get(characterId);
        if (holder && holder !== seat.id && this.isOnline(holder)) {
            return `${character.name} is already being played at this table, on another device. Choose another character.`;
        }
        const member = db.getCampaignCharacters(this.campaignId).find(c => c.id === characterId);
        if (!member) {
            try { db.addCharacterToCampaign(this.campaignId, characterId); }
            catch (error) {
                if (error instanceof PartyMembershipError) return error.message;
                throw error;
            }
            this.deps.broadcastAll({ type: 'character_updated', character: db.getCharacter(characterId)! });
            this.deps.broadcastAll({ type: 'campaigns_updated', campaignId: this.campaignId });
        }
        db.setAutoCombat(this.campaignId, characterId, false);
        for (const id of this.characterIdsOf(seat.id)) {
            if (id === characterId) continue;
            this.claims.delete(id);
            db.setCharacterPlayer(this.campaignId, id, null);
        }
        seat.name = character.name;
        this.claims.set(characterId, seat.id);
        db.setCharacterPlayer(this.campaignId, characterId, character.name);
        return null;
    }

    /** A socket left. The seat (and its claims) stays, so a reconnect picks up where it was. */
    stand(playerId: string, ws: WebSocket): void {
        this.typing(playerId, ws, 'idle');
        this.seats.get(playerId)?.sockets.delete(ws);
        this.broadcast({ type: 'players', players: this.players() });
        this.broadcastLobby();
        this.initiative?.refresh();
        this.playerRoll?.refresh();
        this.publicVote?.refresh();
    }

    /**
     * Everyone at the table: the seats, plus players the party data names who
     * haven't sat down since the server started (offline, holding their characters).
     */
    players(): PlayerInfo[] {
        const seated: PlayerInfo[] = [...this.seats.values()].map(s => ({
            id: s.id,
            name: s.name,
            online: s.sockets.size > 0,
            characterIds: this.characterIdsOf(s.id),
        }));
        const absent = new Map<string, PlayerInfo>();
        for (const c of this.party()) {
            if (!c.player || this.claims.has(c.id) || seated.some(p => samePlayer(p.name, c.player!))) continue;
            const key = c.player.toLowerCase();
            const entry = absent.get(key) ?? { id: `saved:${key}`, name: c.player, online: false, characterIds: [] };
            entry.characterIds.push(c.id);
            absent.set(key, entry);
        }
        return [...seated, ...absent.values()];
    }

    private characterIdsOf(playerId: string): string[] {
        this.pruneClaims();
        return [...this.claims].filter(([, pid]) => pid === playerId).map(([cid]) => cid);
    }

    /** Party changes may arrive through REST or MCP while a table stays open. */
    private pruneClaims(): void {
        const members = new Map(this.party().map(c => [c.id, c]));
        for (const [characterId, playerId] of this.claims) {
            const member = members.get(characterId);
            const name = this.seats.get(playerId)?.name;
            if (!member?.player || !name || !samePlayer(member.player, name)) this.claims.delete(characterId);
        }
    }

    private party() {
        return this.deps.db.getCampaignCharacters(this.campaignId).filter(c => c.is_active);
    }

    private isOnline(playerId: string | undefined): boolean {
        return !!playerId && (this.seats.get(playerId)?.sockets.size ?? 0) > 0;
    }

    /**
     * A player sat down: give them back the characters the party data says
     * they play, unless someone here has taken them since. A renamed player's
     * characters are saved under the new name.
     */
    private restoreClaims(seat: Seat, renamed: boolean): void {
        for (const c of this.party()) {
            const holder = this.claims.get(c.id);
            if (holder === seat.id) {
                if (renamed) this.deps.db.setCharacterPlayer(this.campaignId, c.id, seat.name);
            } else if (c.player && samePlayer(c.player, seat.name) && !this.isOnline(holder)) {
                this.claims.set(c.id, seat.id);
            }
        }
    }

    /** Claim a character. Returns an error message, or null on success. */
    claim(playerId: string, characterId: string): string | null {
        const member = this.party().find(c => c.id === characterId);
        if (!member) return 'That character is not in this campaign.';
        const holder = this.claims.get(characterId);
        if (holder && holder !== playerId && this.isOnline(holder)) {
            return `${member.name} is already being played by ${this.seats.get(holder)?.name ?? 'someone else'}.`;
        }
        this.claims.set(characterId, playerId);
        this.deps.db.setAutoCombat(this.campaignId, characterId, false);
        const name = this.seats.get(playerId)?.name;
        if (name) this.deps.db.setCharacterPlayer(this.campaignId, characterId, name);
        this.broadcast({ type: 'players', players: this.players() });
        this.broadcastLobby();
        this.initiative?.refresh();
        this.playerRoll?.refresh();
        this.publicVote?.refresh();
        return null;
    }

    release(playerId: string, characterId: string): void {
        if (this.claims.get(characterId) === playerId) {
            this.claims.delete(characterId);
            this.deps.db.setCharacterPlayer(this.campaignId, characterId, null);
            this.broadcast({ type: 'players', players: this.players() });
            this.broadcastLobby();
            this.initiative?.refresh();
            this.playerRoll?.refresh();
            this.publicVote?.refresh();
        }
    }

    /**
     * A player character nobody here is playing: their player is offline, or
     * nobody has taken them. In combat the engine plays their turns (while
     * someone else is here to play; see autopilotIds in the engine).
     */
    private playerAway(characterId: string): boolean {
        return !this.isOnline(this.claims.get(characterId));
    }

    // ── Pictures ─────────────────────────────────────────────────

    private scene(state: GameState): SceneView | null {
        return describeScene(state, this.deps.locationPictures?.url, this.deps.campaignAssetUrl);
    }

    /**
     * Ask for pictures of where the party is and where they can go next.
     * Cheap when they're painted already, so it runs after every tool call.
     */
    private paintAhead(state: GameState): void {
        this.deps.arenaBackgrounds?.prefetch(state);
        const pictures = this.deps.locationPictures;
        if (!pictures || !state.templateId || !state.currentLocationId) return;
        const here = getCampaignTemplate(state.templateId)?.locations.find(l => l.id === state.currentLocationId);
        pictures.prefetch(state.templateId, [state.currentLocationId, ...(here?.connections ?? [])]);
    }

    /** A location picture is ready: show it if this party has been there. */
    locationPictureReady(templateId: string, locationId: string, url: string): void {
        const state = this.deps.db.loadGameState(this.campaignId);
        if (state.templateId !== templateId) return;
        if (state.currentLocationId !== locationId && !state.visitedLocations?.includes(locationId)) return;
        const location = getCampaignTemplate(templateId)?.locations.find(l => l.id === locationId);
        if (location) this.broadcast({ type: 'location_picture', location: location.name, url });
    }

    // ── Messaging ────────────────────────────────────────────────

    send(ws: WebSocket, msg: ServerMessage): void {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    }

    broadcast(msg: ServerMessage): void {
        const payload = JSON.stringify(msg);
        for (const seat of this.seats.values()) {
            for (const ws of seat.sockets) if (ws.readyState === ws.OPEN) ws.send(payload);
        }
    }

    abort(): void {
        this.turnAbort?.abort();
        this.agent?.abort();
        this.initiative?.cancel();
        this.playerRoll?.cancel();
        this.publicVote?.cancel();
    }

    rollInitiative(playerId: string, initiativeId: string, characterId: string): void {
        if (!this.initiative || this.initiative.id !== initiativeId) {
            throw new Error('That initiative roll has finished. Use the current Roll initiative button.');
        }
        this.initiative.roll(playerId, characterId);
    }

    roll(playerId: string, rollId: string, diceThrow?: unknown): void {
        if (!this.playerRoll || this.playerRoll.id !== rollId) {
            throw new Error('That roll has finished. Use the current Roll dice button.');
        }
        this.playerRoll.roll(playerId, diceThrow);
    }

    castVote(playerId: string, voteId: string, voterId: string, optionId: string | null): void {
        if (!this.publicVote || this.publicVote.id !== voteId) {
            throw new Error('That vote has already finished.');
        }
        this.publicVote.vote(playerId, voterId, optionId);
    }

    private async waitForPublicVote(toolCallId: string, request: PublicVoteRequest): Promise<PublicVoteBallot[]> {
        if (this.turnAbort?.signal.aborted) throw new Error('Turn stopped. Call a vote again when you are ready.');
        const ownerOf = (id: string) => this.playerAway(id) ? null : this.claims.get(id) ?? null;
        const decideAllyVote = this.deps.npcBrain?.decideAllyVote;
        const aiDecider = decideAllyVote
            ? async (voter: PublicVoteRequest['voters'][number], req: PublicVoteRequest) => {
                const { db } = this.deps;
                const state = db.loadGameState(this.campaignId);
                const party = db.getCampaignCharacters(this.campaignId);
                const ally = party.find(c => c.id === voter.voterId);
                if (!ally) return null;
                const sceneCtx = this.agent ? this.allySceneContext(this.agent, state, party, ally.id) : { recentTranscript: [] };
                return decideAllyVote({
                    character: ally,
                    ...sceneCtx,
                    question: req.question,
                    ...(req.context ? { context: req.context } : {}),
                    options: req.options,
                    allowAbstain: req.allowAbstain !== false,
                });
            }
            : undefined;
        const gate = new PublicVoteGate(
            toolCallId,
            request,
            ownerOf,
            prompt => this.broadcast({ type: 'public_vote', prompt }),
            aiDecider,
        );
        this.publicVote = gate;
        this.broadcast({ type: 'public_vote', prompt: gate.snapshot() });
        gate.start();
        try {
            return await gate.done;
        } finally {
            if (this.publicVote === gate) {
                this.publicVote = null;
                this.broadcast({ type: 'public_vote', prompt: null });
            }
        }
    }

    private async waitForPlayerRoll(toolCallId: string, request: PlayerRollRequest): Promise<void> {
        this.resolvedPlayerRolls.delete(toolCallId);
        if (this.turnAbort?.signal.aborted) throw new Error('Turn stopped. Ask for the action again when you are ready.');
        const ownerOf = (id: string) => this.playerAway(id) ? null : this.claims.get(id) ?? null;
        if (!ownerOf(request.characterId)) return;
        const gate = new PlayerRollGate(toolCallId, request, ownerOf, prompt => this.broadcast({ type: 'player_roll', prompt }));
        this.playerRoll = gate;
        this.broadcast({ type: 'player_roll', prompt: gate.snapshot() });
        try {
            await gate.done;
            this.resolvedPlayerRolls.set(toolCallId, gate);
            if (gate.recordedThrow) this.toolThrows.set(toolCallId, gate.recordedThrow);
        }
        finally {
            if (this.playerRoll === gate) {
                this.playerRoll = null;
                this.broadcast({ type: 'player_roll', prompt: null });
            }
        }
    }

    private async waitForInitiative(toolCallId: string, request: InitiativeRequest): Promise<void> {
        const ownerOf = (id: string) => this.playerAway(id) ? null : this.claims.get(id) ?? null;
        if (!request.participants.some(p => p.characterType === 'pc' && ownerOf(p.id))) return;
        const party = this.deps.db.getCampaignCharacters(this.campaignId);
        const gate = new InitiativeGate(toolCallId, request, ownerOf, prompt => this.broadcast({ type: 'initiative', prompt }),
            (id, name) => rollerAppearance(party, this.campaignId, name, id));
        this.initiative = gate;
        this.broadcast({ type: 'initiative', prompt: gate.snapshot() });
        try { await gate.done; }
        catch (error) {
            if (this.initiative === gate) {
                this.initiative = null;
                this.broadcast({ type: 'initiative', prompt: null });
            }
            throw error;
        }
        // Keep the landed dice visible until the tool delivers its combat events.
    }

    /** Human table talk bypasses every model, voice, and engine turn path. */
    tableChat(playerId: string, text: string): void {
        const { speaker, characterIds } = this.speakerFor(playerId);
        const message: TableChatMessage = {
            id: randomUUID(), playerId, speaker, text, timestamp: Date.now(),
            portraitUrl: this.portraitFor(characterIds[0], text),
        };
        this.deps.store.saveTableChat(this.sessionId, message);
        this.broadcast({ type: 'table_chat', ...message });
    }

    private presenceFor(playerId: string): PlayerPresence {
        const active = [...this.presence.values()].filter(p => p.playerId === playerId && p.expiresAt > Date.now());
        const speaking = active.filter(p => p.state === 'speaking');
        const candidates = speaking.length ? speaking : active;
        return {
            playerId, speaker: this.speakerFor(playerId).speaker,
            state: speaking.length ? 'speaking' : active.length ? 'typing' : 'idle',
            expiresAt: candidates.length ? Math.max(...candidates.map(p => p.expiresAt)) : Date.now(),
        };
    }

    /** Track each connection separately: closing one tab must not silence another. */
    typing(playerId: string, ws: WebSocket, state: PresenceState): void {
        if (!this.seats.get(playerId)?.sockets.has(ws)) return;
        const previous = this.presence.get(ws);
        if (previous) clearTimeout(previous.timer);
        this.presence.delete(ws);
        if (state !== 'idle') {
            const timer = setTimeout(() => this.typing(playerId, ws, 'idle'), 6000);
            timer.unref();
            this.presence.set(ws, {
                playerId, speaker: this.speakerFor(playerId).speaker, state, expiresAt: Date.now() + 6000, timer,
            });
        }
        if (previous || state !== 'idle') this.broadcast({ type: 'presence', ...this.presenceFor(playerId) });
    }

    dispose(): void {
        for (const p of this.presence.values()) clearTimeout(p.timer);
        this.presence.clear();
        this.abort();
    }

    /** Queue a player's message as a DM turn. Resolves when that turn is finished. */
    say(playerId: string, text: string): Promise<void> {
        this.pending++;
        if (this.pending === 1) this.broadcast({ type: 'busy', busy: true });
        const run = this.queue.then(() => this.runTurn(playerId, text));
        this.queue = run.catch(() => {}).finally(() => {
            this.pending--;
            if (this.pending === 0) this.broadcast({ type: 'busy', busy: false });
        });
        return run;
    }

    /** Undo the latest player turn and restore the player's text to their composer draft. */
    undoTurn(playerId: string): void {
        if (this.busy) throw new Error('Wait for the DM to finish (or click Stop) before undoing.');
        const cp = this.deps.store.getLatestCheckpoint(this.sessionId);
        if (!cp) throw new Error('There is no turn to undo yet.');
        this.restoreToCheckpoint(cp, { restoreDraft: { playerId, text: cp.playerText } });
    }

    /** Restore to the latest checkpoint and immediately re-run that turn for a fresh DM reply. */
    retryTurn(playerId: string): Promise<void> {
        if (this.busy) throw new Error('Wait for the DM to finish (or click Stop) before retrying.');
        const cp = this.deps.store.getLatestCheckpoint(this.sessionId);
        if (!cp) throw new Error('There is no turn to retry yet.');
        const speakerId = this.seatIdForSpeaker(cp.speaker) ?? playerId;
        this.restoreToCheckpoint(cp);
        return this.say(speakerId, cp.playerText);
    }

    /** Rewind the session to the state right before a specific earlier turn checkpoint. */
    rewind(checkpointId: string): void {
        if (this.busy) throw new Error('Wait for the DM to finish (or click Stop) before rewinding.');
        const cp = this.deps.store.getCheckpoint(this.sessionId, checkpointId);
        if (!cp) throw new Error('That checkpoint is no longer available.');
        this.restoreToCheckpoint(cp);
    }

    private seatIdForSpeaker(speaker: string): string | null {
        for (const seat of this.seats.values()) {
            if (seat.sockets.size > 0 && this.speakerFor(seat.id).speaker === speaker) return seat.id;
        }
        for (const seat of this.seats.values()) {
            if (this.speakerFor(seat.id).speaker === speaker) return seat.id;
        }
        return null;
    }

    private snapshotParty(): CharacterSnapshot[] {
        return this.deps.db.getCampaignCharacters(this.campaignId).map(c => ({
            id: c.id,
            level: c.level,
            xp: c.xp,
            hp_current: c.hp_current,
            hp_max: c.hp_max,
            ac: c.ac,
            stats: c.stats,
            inventory: c.inventory,
            spell_state: c.spell_state,
            died_at: c.died_at,
            fighting_style: c.fighting_style ?? null,
        }));
    }

    private restoreToCheckpoint(cp: TurnCheckpoint, opts?: { restoreDraft?: { playerId: string; text: string } }): void {
        if (this.busy) throw new Error('Wait for the DM to finish (or click Stop) before restoring a checkpoint.');
        if (this.initiative) {
            this.initiative.cancel();
            this.initiative = null;
            this.broadcast({ type: 'initiative', prompt: null });
        }
        if (this.playerRoll) {
            this.playerRoll.cancel();
            this.playerRoll = null;
            this.broadcast({ type: 'player_roll', prompt: null });
        }
        if (this.publicVote) {
            this.publicVote.cancel();
            this.publicVote = null;
            this.broadcast({ type: 'public_vote', prompt: null });
        }

        const { db, store } = this.deps;
        const session = store.getSession(this.sessionId);
        if (!session) throw new Error('This session no longer exists.');
        const truncatedMessages = session.messages.slice(0, cp.messageIndex);
        const remainingToolCallIds = collectToolCallIds(truncatedMessages);

        db.transaction(() => {
            db.saveGameState(this.campaignId, cp.gameState);
            const patchNullable = db.connection.prepare(
                'UPDATE characters SET hp_current = ?, hp_max = ?, ac = ?, stats = ?, inventory = ?, spell_state = ?, died_at = ?, fighting_style = ? WHERE id = ?',
            );
            for (const snap of cp.partySnapshot) {
                if (!db.getCharacter(snap.id)) continue;
                db.updateCharacter(snap.id, {
                    level: snap.level,
                    xp: snap.xp,
                    ...(snap.hp_max !== null ? { hp_max: snap.hp_max } : {}),
                    ...(snap.hp_current !== null ? { hp_current: snap.hp_current } : {}),
                    ...(snap.ac !== null ? { ac: snap.ac } : {}),
                    ...(snap.stats !== null ? { stats: snap.stats } : {}),
                    ...(snap.inventory !== null ? { inventory: snap.inventory } : {}),
                    ...(snap.spell_state !== null ? { spell_state: snap.spell_state } : {}),
                    ...(snap.fighting_style !== null ? { fighting_style: snap.fighting_style } : {}),
                });
                patchNullable.run(
                    snap.hp_current,
                    snap.hp_max,
                    snap.ac,
                    snap.stats ? JSON.stringify(snap.stats) : null,
                    snap.inventory ? JSON.stringify(snap.inventory) : null,
                    snap.spell_state ? JSON.stringify(snap.spell_state) : null,
                    snap.died_at,
                    snap.fighting_style,
                    snap.id,
                );
            }
            store.saveMessages(this.sessionId, truncatedMessages);
            if (cp.summary !== null) store.saveSummary(this.sessionId, cp.summary);
            else store.clearSummary(this.sessionId);
            store.deleteCheckpointsFrom(this.sessionId, cp.messageIndex);
            store.truncateSessionMedia(this.sessionId, remainingToolCallIds, truncatedMessages.length);
        });

        this.agent = null;
        this.narrationTurnId = null;
        this.turnsSinceProactiveChimeIn = Number.POSITIVE_INFINITY;
        this.pendingSystemErrors = [];
        this.reportedSceneFailures.clear();
        this.pictureBefore = null;
        this.illustratedThisTurn = false;
        this.hadCombatThisTurn = false;
        this.movedLocationThisTurn = false;
        this.turnMomentNotes = [];
        this.highPriorityMoment = false;
        this.turnsSinceScenePicture = Number.POSITIVE_INFINITY;
        this.rewindGeneration++;
        this.turnHighlights = [];

        const gameState = db.loadGameState(this.campaignId);
        const scene = this.scene(gameState);
        const transcript = toTranscript(truncatedMessages, store.listPlayerSpeech(this.sessionId));
        const checkpoints = store.listCheckpoints(this.sessionId);
        const combatPictures = this.deps.combatPictures?.list(this.sessionId) ?? [];
        const scenePictures = this.deps.scenePictures?.list(this.sessionId) ?? [];
        const arenaBackgrounds = this.deps.arenaBackgrounds?.list(this.sessionId) ?? [];
        this.broadcast({
            type: 'restored',
            transcript,
            gameState,
            scene,
            checkpoints,
            combatPictures,
            scenePictures,
            arenaBackgrounds,
            ...(opts?.restoreDraft ? { restoreDraft: opts.restoreDraft } : {}),
        });
        for (const snap of cp.partySnapshot) {
            const character = db.getCharacter(snap.id);
            if (character) this.deps.broadcastAll({ type: 'character_updated', character });
        }
    }

    // ── The DM turn ──────────────────────────────────────────────

    private ensureAgent(llm: LlmBinding): Agent {
        if (this.agent) return this.agent;
        const { db, store } = this.deps;
        const campaign = db.getCampaign(this.campaignId);
        if (!campaign) throw new Error('This campaign no longer exists.');
        const session = store.getSession(this.sessionId);
        if (!session) throw new Error('This session no longer exists.');

        const getContext = (toolCallId: string): ActionContext => ({
            db,
            campaignId: this.campaignId,
            turn: this.turn,
            npcBrain: this.deps.npcBrain ?? undefined,
            onCharacterUpdated: id => {
                const character = db.getCharacter(id);
                if (character) this.deps.broadcastAll({ type: 'character_updated', character });
            },
            playerAway: id => this.playerAway(id),
            onInitiative: request => this.waitForInitiative(toolCallId, request),
            onPlayerRoll: request => this.waitForPlayerRoll(toolCallId, request),
            onPublicVote: request => this.waitForPublicVote(toolCallId, request),
            onPlayerRollResult: (characterId, event) => {
                const gate = this.resolvedPlayerRolls.get(toolCallId);
                this.resolvedPlayerRolls.delete(toolCallId);
                if (!gate || gate.snapshot().characterId !== characterId) return;
                const prompt = gate.snapshot();
                event.playerRollId = prompt.id;
                event.diceAppearance = rollerAppearance(db.getCampaignCharacters(this.campaignId), this.campaignId, prompt.name, characterId);
                this.broadcast({ type: 'player_roll_result', prompt, event, diceThrow: gate.recordedThrow });
            },
        });

        const getApiKey = async (provider: string) => (await llm.getApiKey?.(provider)) ?? 'none';
        const scenePictures = this.deps.scenePictures ?? null;
        const tools = dmActions.map(action => ({
            name: action.name,
            label: action.label,
            description: action.description,
            parameters: action.parameters,
            execute: async (id: string, params: unknown) => {
                try {
                    const result = await action.execute(getContext(id), params);
                    const initiative = this.initiative?.toolCallId === id ? this.initiative.snapshot().entries : undefined;
                    const styled = withDiceAppearance(result, db.getCampaignCharacters(this.campaignId), this.campaignId, action.name, params, initiative);
                    return withDiceThrow(styled, action.name, this.toolThrows.get(id));
                } catch (err) {
                    if (this.turnAbort?.signal.aborted) throw err;
                    const message = err instanceof Error ? err.message : String(err);
                    throw new Error(`[SYSTEM ERROR] Tool ${action.name} crashed: ${message}`);
                } finally {
                    this.toolThrows.delete(id);
                    this.resolvedPlayerRolls.delete(id);
                }
            },
        }));
        if (scenePictures) {
            tools.push({
                name: GENERATE_IMAGE_TOOL_NAME,
                label: 'Generate Image',
                description: GENERATE_IMAGE_DESCRIPTION,
                parameters: generateImageParameters,
                execute: async (toolCallId: string, rawParams: unknown) => {
                    if (this.illustratedThisTurn) {
                        return {
                            content: [{ type: 'text' as const, text: "Can't paint another illustration this turn (limit: 1 per turn). Describe this moment in words instead." }],
                            details: { refused: true },
                        };
                    }
                    const p = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as Record<string, unknown>;
                    const characters = Array.isArray(p.characters)
                        ? p.characters.filter((c): c is string => typeof c === 'string')
                        : undefined;
                    const outcome = scenePictures.request(
                        this.sessionId,
                        toolCallId,
                        {
                            caption: typeof p.caption === 'string' ? p.caption : '',
                            description: typeof p.description === 'string' ? p.description : '',
                            characters,
                        },
                        {
                            state: db.loadGameState(this.campaignId),
                            party: db.getCampaignCharacters(this.campaignId),
                            campaignId: this.campaignId,
                        },
                    );
                    if (!outcome.queued) {
                        const text = outcome.systemError
                            ? `Can't paint illustration — [SYSTEM ERROR] ${outcome.reason}`
                            : `Can't paint illustration: ${outcome.reason}`;
                        return {
                            content: [{ type: 'text' as const, text }],
                            details: { refused: true, ...(outcome.systemError ? { systemError: true } : {}) },
                        };
                    }
                    this.illustratedThisTurn = true;
                    this.turnsSinceScenePicture = 0;
                    const quickError = await scenePictures.waitForQuickFailure(this.sessionId, toolCallId);
                    if (quickError) {
                        this.reportedSceneFailures.add(toolCallId);
                        this.pendingSystemErrors = this.pendingSystemErrors.filter(e => e.toolCallId !== toolCallId);
                        return {
                            content: [{ type: 'text' as const, text: `[SYSTEM ERROR] Couldn't paint "${outcome.caption}": ${quickError}` }],
                            details: { caption: outcome.caption, failed: true, systemError: true },
                        };
                    }
                    return {
                        content: [{ type: 'text' as const, text: `Painting "${outcome.caption}" for the players now (arrives in the background). Continue narrating.` }],
                        details: { caption: outcome.caption },
                    };
                },
            });
        }

        const rules = scenePictures ? `${DM_SYSTEM_PROMPT}\n\n${GENERATE_IMAGE_RULES}` : DM_SYSTEM_PROMPT;

        const compact = createCompactor({
            llm,
            getModel: () => this.agent?.state.model ?? llm.getModel(),
            loadSummary: () => store.loadSummary(this.sessionId),
            saveSummary: s => store.saveSummary(this.sessionId, s),
        });

        this.agent = new Agent({
            initialState: {
                systemPrompt: buildSystemPrompt(db, campaign, db.getCampaignCharacters(this.campaignId), rules),
                model: llm.getModel(),
                messages: session.messages,
                tools,
            },
            // Game actions read and write shared state: never run two at once.
            toolExecution: 'sequential',
            getApiKey,
            streamFn: llm.streamFn,
            transformContext: async messages => mergeConsecutiveUsers(await compact(messages)),
        });
        return this.agent;
    }

    private speakerFor(playerId: string): { speaker: string; characterIds: string[] } {
        const ids = this.characterIdsOf(playerId);
        const party = this.deps.db.getCampaignCharacters(this.campaignId);
        const names = ids.map(id => party.find(c => c.id === id)?.name).filter((n): n is string => !!n);
        return names.length
            ? { speaker: names.join(' & '), characterIds: ids }
            : { speaker: this.seats.get(playerId)?.name ?? 'Player', characterIds: [] };
    }

    /** Resolve a character's portrait plus metadata for optional async expression classification. */
    private resolvePortrait(
        characterId: string | undefined,
        text: string,
        hint?: { expression?: string; tone?: string },
    ): {
        url: string | null;
        matchedKey: string | null;
        forcedByHp: boolean;
        hasEmotionVariants: boolean;
        variants: PortraitVariant[];
    } {
        if (!characterId) return { url: null, matchedKey: null, forcedByHp: false, hasEmotionVariants: false, variants: [] };
        const character = this.deps.db.getCharacter(characterId);
        if (!character) return { url: null, matchedKey: null, forcedByHp: false, hasEmotionVariants: false, variants: [] };
        const variants = this.deps.store.listPortraits(characterId);
        const available = new Set(variants.map(v => v.variant_key));
        const hp = { current: character.hp_current ?? character.hp_max ?? 0, max: character.hp_max ?? 0 };
        const forcedByHp = available.has('hurt') && hp.max > 0 && hp.current / hp.max < 0.5;
        let key: string | null = null;
        if (forcedByHp) {
            key = 'hurt';
        } else if (hint?.expression && hint.expression !== 'neutral' && available.has(hint.expression)) {
            key = hint.expression;
        } else if (hint?.tone) {
            key = expressionForDirection(hint.tone, available) ?? matchExpression(text, available, hp);
        } else {
            key = matchExpression(text, available, hp);
        }
        const variant = variants.find(v => v.variant_key === key) ?? variants.find(v => v.variant_key === 'main');
        const url = variant
            ? this.deps.portraitUrl(variant.file_path, variant.created_at)
            : character.portrait ? this.deps.portraitUrl(character.portrait, character.updated_at) : null;
        const hasEmotionVariants = variants.some(v => v.variant_key !== 'main' && v.variant_key !== 'hurt');
        return { url, matchedKey: key, forcedByHp, hasEmotionVariants, variants };
    }

    /** The portrait to show with a player's or ally's message: the matching expression, else the main portrait. */
    private portraitFor(characterId: string | undefined, text: string, hint?: { expression?: string; tone?: string }): string | null {
        return this.resolvePortrait(characterId, text, hint).url;
    }

    /** Classify a player message in parallel with the DM turn and push a live portrait update if an emotion fits. */
    private async classifyPlayerPortrait(
        llm: LlmBinding,
        messageId: string,
        text: string,
        variants: PortraitVariant[],
        hasSavedSpeech: boolean,
    ): Promise<void> {
        const key = await classifyPlayerExpression(llm, text, new Set(variants.map(v => v.variant_key)));
        if (!key) return;
        const variant = variants.find(v => v.variant_key === key);
        if (!variant) return;
        const portraitUrl = this.deps.portraitUrl(variant.file_path, variant.created_at);
        try {
            if (hasSavedSpeech) {
                const saved = this.deps.store.getPlayerSpeech(messageId);
                if (!saved || saved.portraitUrl === portraitUrl) return;
                this.deps.store.savePlayerSpeech({ ...saved, portraitUrl });
            }
            this.broadcast({ type: 'player_portrait', messageId, portraitUrl });
        } catch {
            // Table/DB may have closed while the background classifier was in flight.
        }
    }

    /** Player-visible table context for AI allies (never DM secrets or dm_notes). */
    private allySceneContext(agent: Agent, state: GameState, party: readonly CampaignCharacter[], speakerAllyId?: string): {
        recentTranscript: string[];
        sessionSummary?: string;
        characterState: AllyCharacterState;
        locationName?: string;
        exits?: string[];
        npcsHere?: string[];
        lootHere?: string[];
        activeQuests?: string[];
        partyMembers: string[];
    } {
        const recentTranscript = toTranscript(agent.state.messages)
            .flatMap(e => {
                if (e.kind === 'player') return [`[${e.speaker}]: ${e.text}`];
                if (e.kind === 'dm' && e.text.trim()) return [`DM: ${e.text.trim()}`];
                return [];
            })
            .slice(-12);

        const sessionSummary = this.deps.store.loadSummary(this.sessionId)?.text;
        const characterState: AllyCharacterState = {
            raging: state.raging,
            conditions: state.conditions,
            concentration: state.concentration,
            activeEffects: state.activeEffects,
            featureUses: state.featureUses,
        };

        const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
        const location = template?.locations.find(l => l.id === state.currentLocationId);
        const exits = template && location
            ? location.connections.map(id => template.locations.find(l => l.id === id)?.name ?? id)
            : undefined;
        const npcsHere = template && location
            ? npcsAtLocation(state, template, location.id)
                .filter(r => r.state.status === 'alive')
                .map(r => r.npc.name)
            : undefined;

        const loot = lootAt(state, location);
        const lootHere = [...loot.placed.map(e => e.loot.description), ...loot.ground.map(formatGroundItem)];

        // Only accepted/tracked quests from the party's Quest Panel (never unaccepted template quests).
        const activeQuests = (state.quests ?? [])
            .filter(q => q.status === 'active')
            .map(q => {
                const open = q.objectives.filter(o => !o.done).map(o => o.description);
                return open.length ? `${q.name} (${open.join(', ')})` : q.name;
            });

        const partyMembers = party
            .filter(c => c.is_active)
            .map(c => {
                if (c.died_at != null) return `${c.name} (DEAD)`;
                const details: string[] = [];
                if (c.class) details.push(c.class);
                details.push(`${getEffectiveHp(c)}/${getEffectiveHpMax(c)} HP`);
                const dying = state.dyingPCs?.[c.id];
                if (dying) details.push(dying.stable ? 'unconscious, stable' : 'dying');
                const conds = getConditions(state, c.id).map(x => x.condition);
                if (conds.length) details.push(conds.join(', '));
                const rawLook = c.id !== speakerAllyId ? c.appearance?.replace(/\s+/g, ' ').trim() : '';
                const look = rawLook && rawLook.length > 180 ? `${rawLook.slice(0, 177).trimEnd()}...` : rawLook;
                const summary = `${c.name} (${details.join(', ')})`;
                return look ? `${summary} — looks like: ${look}` : summary;
            });

        return {
            recentTranscript,
            ...(sessionSummary ? { sessionSummary } : {}),
            characterState,
            locationName: location?.name,
            ...(exits?.length ? { exits } : {}),
            npcsHere,
            ...(lootHere.length ? { lootHere } : {}),
            ...(activeQuests.length ? { activeQuests } : {}),
            partyMembers,
        };
    }

    private async maybeRespondAsAddressedAlly(
        agent: Agent,
        speaker: string,
        text: string,
    ): Promise<{ ally: CampaignCharacter; reply: AllyChatReply } | null> {
        const respondAsAlly = this.deps.npcBrain?.respondAsAlly;
        if (!respondAsAlly) return null;
        const { db } = this.deps;
        const state = db.loadGameState(this.campaignId);
        if (!allyAddressedChatAllowed(effectiveAllyChattiness(state))) return null;
        // Combat turns are governed by initiative (combat table-talk runs in resolveAllyTurn).
        if (state.combat?.active) return null;
        const party = db.getCampaignCharacters(this.campaignId);
        const ally = findAddressedAlly(text, party);
        if (!ally) return null;

        const sceneCtx = this.allySceneContext(agent, state, party, ally.id);
        try {
            const reply = await respondAsAlly({
                character: ally,
                speaker,
                message: text,
                ...sceneCtx,
            });
            if (reply) this.allyLastSpokeAt.set(ally.id, ++this.allySpeakSeq);
            return reply ? { ally, reply } : null;
        } catch (err) {
            console.warn(`[npc] ally chat failed for ${ally.name}: ${(err as Error).message}`);
            return null;
        }
    }

    /**
     * Milestone 3: after a human-initiated DM turn finishes out of combat,
     * occasionally let one living `auto_combat` ally chime in like a tabletop
     * friend. Enforces chattiness, per-table cooldown, human spotlight checks,
     * least-recently-spoken rotation, and hard anti-loop guarantees (never
     * runs after an ally's own turn, and any `reply_and_act` follow-up cannot
     * trigger another chime-in).
     */
    private async maybeChimeInProactively(
        agent: Agent,
        afterTurnId: string,
        dmResult: { dmText: string; dmClips: number; highlights: string[] },
        signal: AbortSignal,
    ): Promise<void> {
        const { db, store } = this.deps;
        const state = db.loadGameState(this.campaignId);
        if (state.combat?.active) return;
        this.turnsSinceProactiveChimeIn++;

        const chattiness = effectiveAllyChattiness(state);
        if (chattiness !== 'balanced' && chattiness !== 'lively') return;
        if (!allyProactiveChatAllowed(chattiness)) return;
        if (!isProactiveCooldownReady(chattiness, this.turnsSinceProactiveChimeIn)) return;

        const respondProactively = this.deps.npcBrain?.respondProactivelyAsAlly;
        if (!respondProactively) return;
        if (!dmResult.dmText.trim()) return;

        const party = db.getCampaignCharacters(this.campaignId);
        if (dmPromptsSpecificHuman(dmResult.dmText, party)) return;

        const ally = pickProactiveAlly(party, this.allyLastSpokeAt);
        if (!ally) return;

        const sceneCtx = this.allySceneContext(agent, state, party, ally.id);
        let reply: AllyChatReply | null = null;
        try {
            reply = await respondProactively({
                character: ally,
                dmMessage: dmResult.dmText,
                chattiness,
                ...sceneCtx,
                ...(dmResult.highlights.length > 0 ? { recentHighlights: dmResult.highlights } : {}),
            });
        } catch (err) {
            console.warn(`[npc] proactive ally chime-in failed for ${ally.name}: ${(err as Error).message}`);
            return;
        }
        if (signal.aborted || !reply) return;

        this.turnsSinceProactiveChimeIn = 0;
        this.allyLastSpokeAt.set(ally.id, ++this.allySpeakSeq);

        const allyMessageId = randomUUID();
        const allyTimestamp = Date.now();
        const allyPortraitUrl = this.portraitFor(ally.id, reply.text, { expression: reply.expression, tone: reply.tone });
        this.broadcast({
            type: 'player_message',
            messageId: allyMessageId,
            playerId: `ally:${ally.id}`,
            speaker: ally.name,
            text: reply.text,
            portraitUrl: allyPortraitUrl,
            timestamp: allyTimestamp,
        });
        const allySpeech: PlayerSpeech = { id: allyMessageId, characterId: ally.id };
        store.savePlayerSpeech({
            ...allySpeech,
            sessionId: this.sessionId,
            messageIndex: agent.state.messages.length,
            text: reply.text,
            portraitUrl: allyPortraitUrl,
        });

        if (reply.mode === 'reply_to_party') {
            agent.state.messages = [
                ...agent.state.messages,
                { role: 'user', content: [{ type: 'text', text: `[${ally.name}]: ${reply.text}` }], timestamp: allyTimestamp },
            ];
            store.saveMessages(this.sessionId, agent.state.messages);
            this.broadcast({
                type: 'player_speech',
                speech: allySpeech,
                autoPlay: true,
                ...(dmResult.dmClips > 0 ? { afterTurnId, afterClips: dmResult.dmClips } : {}),
            });
            return;
        }

        // Rare proactive `reply_and_act`: allow ONE DM follow-up for this ally only
        // (cannot commit human PCs, and never triggers another proactive chime-in).
        this.broadcast({ type: 'player_speech', speech: allySpeech });
        this.narrationTurnId = allyMessageId;
        const followUp = await this.executeDmTurn(agent, {
            turnId: allyMessageId,
            promptSpeaker: ally.name,
            promptText: reply.text,
            playerTurn: createPlayerTurn(ally.name, [ally.id]),
        });
        if (followUp.ok && !signal.aborted) {
            this.maybeGenerateImprovisedPortraits(ally.name, reply.text, followUp);
        }
    }

    private warmAllyCombatSpeech(events: CombatEvent[] | undefined): void {
        const { tts, audio, db } = this.deps;
        if (!tts || !events?.length || !db.isTtsEnabled(this.campaignId)) return;
        const speeches = events.filter((e): e is Extract<CombatEvent, { type: 'ally_speech' }> => e.type === 'ally_speech');
        if (!speeches.length) return;
        const caster = createVoiceCaster(db, this.campaignId, tts, { store: this.deps.store });
        void (async () => {
            for (const s of speeches) {
                const lines: string[] = [];
                const chunker = new SentenceChunker(chunk => lines.push(chunk));
                chunker.push(s.text);
                chunker.flush();
                const resolved = await caster.resolve(s.name, s.tone, s.characterId);
                for (const line of lines) {
                    await audio.narrate(
                        tts,
                        line,
                        resolved.voice,
                        resolved.instructions ? { instructions: resolved.instructions } : undefined,
                    );
                }
            }
        })().catch(err => console.warn(`[tts] ally combat speech warm-up failed: ${(err as Error).message}`));
    }

    private async executeDmTurn(
        agent: Agent,
        opts: {
            turnId: string;
            promptSpeaker: string;
            promptText: string;
            playerTurn: PlayerTurn;
        },
    ): Promise<{
        ok: boolean;
        dmText: string;
        dmClips: number;
        highlights: string[];
        messageIndex?: number;
        illustrated: boolean;
        hadCombat: boolean;
        movedLocation: boolean;
        momentNotes: string[];
        highPriorityMoment: boolean;
        spawnedEnemies: SpawnedEnemyHint[];
    }> {
        const { db, store } = this.deps;
        const prevMsgCount = agent.state.messages.length;
        const narration = this.startNarration(opts.turnId);
        this.turn = opts.playerTurn;
        this.illustratedThisTurn = false;
        this.hadCombatThisTurn = Boolean(db.loadGameState(this.campaignId).combat?.active);
        this.movedLocationThisTurn = false;
        this.turnMomentNotes = [];
        this.highPriorityMoment = false;
        this.turnHighlights = [];
        this.turnSpawnedEnemies = [];
        this.enemiesBeforeSpawn = null;
        this.spawnEnemyArgs.clear();
        this.broadcast({ type: 'dm_start', turnId: opts.turnId, narration: !!narration });

        let threw = false;
        let highlights: string[] = [];
        let illustrated = false;
        let hadCombat = false;
        let movedLocation = false;
        let momentNotes: string[] = [];
        let highPriorityMoment = false;
        let spawnedEnemies: SpawnedEnemyHint[] = [];
        const unsubscribe = agent.subscribe(event => this.onAgentEvent(event, narration));
        try {
            const systemErrors = this.pendingSystemErrors.splice(0).map(e => e.message);
            const stateNote = buildStateNote(db, this.campaignId, id => this.playerAway(id), systemErrors);
            await agent.prompt(playerMessageForModel(opts.promptSpeaker, opts.promptText, stateNote));
        } catch (err) {
            threw = true;
            this.broadcast({ type: 'dm_error', error: (err as Error).message });
        } finally {
            unsubscribe();
            this.turn = undefined;
            illustrated = this.illustratedThisTurn;
            hadCombat = this.hadCombatThisTurn || Boolean(db.loadGameState(this.campaignId).combat?.active);
            movedLocation = this.movedLocationThisTurn;
            momentNotes = this.turnMomentNotes;
            highPriorityMoment = this.highPriorityMoment;
            spawnedEnemies = this.turnSpawnedEnemies;
            this.illustratedThisTurn = false;
            this.hadCombatThisTurn = false;
            this.movedLocationThisTurn = false;
            this.turnMomentNotes = [];
            this.highPriorityMoment = false;
            this.turnSpawnedEnemies = [];
            this.enemiesBeforeSpawn = null;
            this.spawnEnemyArgs.clear();
            highlights = this.turnHighlights;
            this.turnHighlights = [];
            narration?.flush();
            store.saveMessages(this.sessionId, agent.state.messages);
        }

        const addedAssistants: { msg: AssistantMessage; index: number }[] = [];
        for (let i = prevMsgCount; i < agent.state.messages.length; i++) {
            const m = agent.state.messages[i] as Message;
            if (m.role === 'assistant') addedAssistants.push({ msg: m, index: i });
        }
        const lastAssistantEntry = addedAssistants.at(-1);
        const lastAssistant = lastAssistantEntry?.msg
            ?? [...agent.state.messages].reverse().find((m): m is AssistantMessage => (m as Message).role === 'assistant');
        const lastVisibleDmIndex = [...addedAssistants].reverse()
            .find(({ msg }) => Boolean(assistantText(msg.content) || assistantThinking(msg.content)))?.index;
        if (lastAssistant?.stopReason === 'error') {
            this.broadcast({ type: 'dm_error', error: lastAssistant.errorMessage ?? 'The model returned an error.' });
        }
        // Full prompt size = fresh input + tokens served from the provider's cache.
        const usage = lastAssistant?.usage;
        this.broadcast({
            type: 'dm_done',
            contextTokens: usage ? usage.input + usage.cacheRead + usage.output : null,
            contextWindow: agent.state.model.contextWindow,
            ...(lastVisibleDmIndex !== undefined ? { messageIndex: lastVisibleDmIndex } : {}),
        });
        // Narration audio keeps arriving after dm_done; the next turn doesn't wait for it.

        const dmText = addedAssistants
            .map(({ msg }) => assistantText(msg.content))
            .filter(Boolean)
            .join('\n\n');
        const ok = !threw && lastAssistant?.stopReason !== 'error' && lastAssistant?.stopReason !== 'aborted';
        return {
            ok,
            dmText,
            dmClips: narration?.clipCount() ?? 0,
            highlights,
            messageIndex: lastVisibleDmIndex,
            illustrated,
            hadCombat,
            movedLocation,
            momentNotes,
            highPriorityMoment,
            spawnedEnemies,
        };
    }

    private async runTurn(playerId: string, text: string): Promise<void> {
        const { db, store, llm } = this.deps;
        const { speaker, characterIds } = this.speakerFor(playerId);
        const messageId = randomUUID();
        const timestamp = Date.now();
        const messageIndex = (this.agent?.state.messages ?? store.getSession(this.sessionId)?.messages ?? []).length;
        this.narrationTurnId = messageId;

        const initialPortrait = this.resolvePortrait(characterIds[0], text);
        this.broadcast({
            type: 'player_message',
            messageId,
            messageIndex,
            playerId,
            speaker,
            text,
            portraitUrl: initialPortrait.url,
            timestamp,
        });

        if (!llm) {
            this.broadcast({ type: 'dm_error', error: 'No model is configured, so there is no DM yet. Set LLM_PROVIDER and LLM_MODEL (see .env.example) and restart.' });
            return;
        }

        let agent: Agent;
        try {
            agent = this.ensureAgent(llm);
            agent.state.model = (await llm.ensureReady?.()) ?? llm.getModel();
        } catch (err) {
            this.broadcast({ type: 'dm_error', error: (err as Error).message });
            return;
        }

        const turnAbort = new AbortController();
        for (const id of db.startCampaign(this.campaignId)) {
            this.deps.broadcastAll({ type: 'character_updated', character: db.getCharacter(id)! });
        }
        store.saveCheckpoint({
            sessionId: this.sessionId,
            messageIndex: agent.state.messages.length,
            speaker,
            playerText: text,
            gameState: db.loadGameState(this.campaignId),
            partySnapshot: this.snapshotParty(),
            summary: store.loadSummary(this.sessionId),
        });
        this.broadcast({ type: 'checkpoints', checkpoints: store.listCheckpoints(this.sessionId) });
        this.turnAbort = turnAbort;
        try {
            // Multi-character seats don't guess a single character voice.
            const speech: PlayerSpeech | null = characterIds.length === 1
                ? { id: messageId, characterId: characterIds[0] }
                : null;
            if (speech) {
                store.savePlayerSpeech({ ...speech, sessionId: this.sessionId, messageIndex: agent.state.messages.length, text, portraitUrl: initialPortrait.url });
                this.broadcast({ type: 'player_speech', speech });
            }
            if (characterIds[0] && initialPortrait.hasEmotionVariants && !initialPortrait.forcedByHp && !initialPortrait.matchedKey) {
                void this.classifyPlayerPortrait(llm, messageId, text, initialPortrait.variants, Boolean(speech));
            }

            let promptSpeaker = speaker;
            let promptText = text;
            let activeTurnId = messageId;
            let fromAlly = false;

            const addressed = await this.maybeRespondAsAddressedAlly(agent, speaker, text);
            if (turnAbort.signal.aborted) return;
            if (addressed) {
                const { ally, reply } = addressed;
                // Persist the human's message in transcript history so reload & context keep both bubbles.
                agent.state.messages = [
                    ...agent.state.messages,
                    { role: 'user', content: [{ type: 'text', text: `[${speaker}]: ${text}` }], timestamp },
                ];
                const allyMessageId = randomUUID();
                const allyTimestamp = Date.now();
                const allyPortraitUrl = this.portraitFor(ally.id, reply.text, { expression: reply.expression, tone: reply.tone });
                this.broadcast({
                    type: 'player_message',
                    messageId: allyMessageId,
                    playerId: `ally:${ally.id}`,
                    speaker: ally.name,
                    text: reply.text,
                    portraitUrl: allyPortraitUrl,
                    timestamp: allyTimestamp,
                });
                const allySpeech: PlayerSpeech = { id: allyMessageId, characterId: ally.id };
                store.savePlayerSpeech({
                    ...allySpeech,
                    sessionId: this.sessionId,
                    messageIndex: agent.state.messages.length,
                    text: reply.text,
                    portraitUrl: allyPortraitUrl,
                });

                if (reply.mode === 'reply_to_party') {
                    agent.state.messages = [
                        ...agent.state.messages,
                        { role: 'user', content: [{ type: 'text', text: `[${ally.name}]: ${reply.text}` }], timestamp: allyTimestamp },
                    ];
                    store.saveMessages(this.sessionId, agent.state.messages);
                    this.narrationTurnId = allyMessageId;
                    this.broadcast({ type: 'player_speech', speech: allySpeech, autoPlay: true });
                    return;
                }

                // reply_and_act: ally also addressed the DM (or the player's message still needs the DM).
                // Marks fromAlly=true so Milestone 3 cannot pile a second ally follow-up on this human turn.
                this.broadcast({ type: 'player_speech', speech: allySpeech });
                promptSpeaker = ally.name;
                promptText = reply.text;
                activeTurnId = allyMessageId;
                this.narrationTurnId = allyMessageId;
                fromAlly = true;
            }

            const dmResult = await this.executeDmTurn(agent, {
                turnId: activeTurnId,
                promptSpeaker,
                promptText,
                playerTurn: createPlayerTurn(speaker, characterIds),
            });
            if (dmResult.ok && !turnAbort.signal.aborted) {
                this.maybeCaptureNonCombatMoment(promptSpeaker, promptText, dmResult);
                this.maybeGenerateImprovisedPortraits(promptSpeaker, promptText, dmResult);
            }
            if (!fromAlly && dmResult.ok && !turnAbort.signal.aborted) {
                await this.maybeChimeInProactively(agent, activeTurnId, dmResult, turnAbort.signal);
            }
        } finally {
            if (this.turnAbort === turnAbort) this.turnAbort = null;
        }
    }

    private onAgentEvent(event: AgentEvent, narration: TurnNarration | null): void {
        switch (event.type) {
            case 'message_start':
                if (event.message.role === 'assistant') this.inlineThinking = null;
                break;
            case 'message_end':
                if (event.message.role === 'assistant') {
                    this.inlineThinking?.finish();
                    this.inlineThinking = null;
                }
                break;
            case 'message_update': {
                const e = event.assistantMessageEvent;
                if (e.type === 'text_delta') {
                    this.inlineThinking ??= new ThinkingSplitter((kind, delta) => {
                        if (kind === 'text') narration?.push(delta);
                        this.broadcast({ type: kind === 'text' ? 'text_delta' : 'thinking_delta', delta });
                    });
                    this.inlineThinking.push(e.delta);
                } else if (e.type === 'thinking_delta') {
                    this.broadcast({ type: 'thinking_delta', delta: e.delta });
                }
                break;
            }
            case 'tool_execution_start':
                if (event.toolName === 'spawn_enemies') {
                    this.enemiesBeforeSpawn = new Set((this.deps.db.loadGameState(this.campaignId).enemies ?? []).map(e => e.id));
                    const rawEnemies = (event.args as { enemies?: unknown } | undefined)?.enemies;
                    if (Array.isArray(rawEnemies)) {
                        this.spawnEnemyArgs.set(
                            event.toolCallId,
                            rawEnemies.filter((e): e is { name?: string; display_name?: string } => Boolean(e && typeof e === 'object')),
                        );
                    }
                }
                if (this.deps.combatPictures) {
                    const args = event.args as { character_name?: unknown } | undefined;
                    this.pictureBefore = {
                        state: this.deps.db.loadGameState(this.campaignId),
                        party: this.deps.db.getCampaignCharacters(this.campaignId),
                        ...(typeof args?.character_name === 'string' && args.character_name.trim()
                            ? { instigator: args.character_name.trim() }
                            : {}),
                    };
                }
                narration?.toolCall(event.toolCallId);
                this.broadcast({ type: 'tool_start', id: event.toolCallId, name: event.toolName, args: event.args, narration: !!narration });
                break;
            case 'tool_execution_end': {
                if (this.initiative?.toolCallId === event.toolCallId) this.initiative = null;
                const result = event.result as { content?: { type: string; text?: string }[]; details?: { events?: CombatEvent[]; diceAppearance?: DiceAppearance; diceThrow?: RecordedThrow; voteResult?: PublicVoteResult } } | undefined;
                const text = (result?.content ?? []).map(c => c.text ?? '').join('\n');
                this.broadcast({
                    type: 'tool_end',
                    id: event.toolCallId,
                    name: event.toolName,
                    isError: event.isError,
                    result: text,
                    events: result?.details?.events,
                    diceAppearance: result?.details?.diceAppearance,
                    ...(result?.details?.diceThrow ? { diceThrow: result.details.diceThrow } : {}),
                    ...(result?.details?.voteResult ? { voteResult: result.details.voteResult } : {}),
                });
                const state = this.deps.db.loadGameState(this.campaignId);
                if (event.toolName === 'spawn_enemies') {
                    const beforeIds = this.enemiesBeforeSpawn;
                    const argEntries = this.spawnEnemyArgs.get(event.toolCallId);
                    this.enemiesBeforeSpawn = null;
                    this.spawnEnemyArgs.delete(event.toolCallId);
                    if (!event.isError && beforeIds) {
                        const customDisplayNames = new Set(
                            (argEntries ?? [])
                                .map(entry => (typeof entry.display_name === 'string' ? entry.display_name.trim().toLowerCase() : ''))
                                .filter(Boolean),
                        );
                        for (const enemy of state.enemies ?? []) {
                            if (beforeIds.has(enemy.id)) continue;
                            const baseLower = enemy.name.trim().replace(/\s+\d+$/, '').toLowerCase();
                            this.turnSpawnedEnemies.push({
                                name: enemy.name,
                                ...(enemy.srd_index ? { srdIndex: enemy.srd_index } : {}),
                                ...(customDisplayNames.has(baseLower) || customDisplayNames.has(enemy.name.trim().toLowerCase()) ? { customName: true } : {}),
                            });
                        }
                    }
                }
                if (!event.isError) {
                    this.recordTurnHighlights(event.toolName, text, result?.details?.events, state);
                    this.warmAllyCombatSpeech(result?.details?.events);
                }
                if (!event.isError && result?.details?.events?.some(e => e.type === 'combat_start')) {
                    try { this.deps.arenaBackgrounds?.capture(this.sessionId, event.toolCallId, state); }
                    catch (err) { console.warn(`[images] couldn't queue arena background: ${(err as Error).message}`); }
                }
                if (!event.isError && this.pictureBefore && result?.details?.events) {
                    try {
                        this.deps.combatPictures?.capture(this.sessionId, event.toolCallId, result.details.events, this.pictureBefore, state);
                    } catch (err) {
                        console.warn(`[images] couldn't queue combat art: ${(err as Error).message}`);
                    }
                }
                this.pictureBefore = null;
                this.broadcast({ type: 'game_state', state, scene: this.scene(state) });
                this.paintAhead(state);
                break;
            }
            case 'turn_end':
                // Checkpoint after each model step so a crash mid-turn loses little.
                if (this.agent) this.deps.store.saveMessages(this.sessionId, this.agent.state.messages);
                break;
        }
    }

    private recordTurnHighlights(toolName: string, text: string, events: CombatEvent[] | undefined, state: GameState): void {
        const push = (note: string) => {
            if (this.turnHighlights.length < 4 && !this.turnHighlights.includes(note)) {
                this.turnHighlights.push(note);
            }
        };
        const pushMomentNote = (note: string) => {
            const clean = note.replace(/\s+/g, ' ').trim();
            if (clean && this.turnMomentNotes.length < 4 && !this.turnMomentNotes.includes(clean)) {
                this.turnMomentNotes.push(clean);
            }
        };
        if (state.combat?.active || events?.some(e => e.type === 'combat_start' || e.type === 'combat_end' || e.type === 'attack')) {
            this.hadCombatThisTurn = true;
        }
        if (events?.length) {
            for (const e of events) {
                if (e.type === 'attack' && e.crit) push(`Critical hit: ${e.attacker} landed a natural 20 on ${e.target}!`);
                else if (e.type === 'attack' && e.fumble) push(`Fumble: ${e.attacker} rolled a natural 1 against ${e.target}!`);
                else if (e.type === 'dying_start') push(`Close call: ${e.name} dropped to 0 HP!`);
                else if (e.type === 'character_died') push(`${e.name} died.`);
                else if (e.type === 'combat_end' && e.reason === 'victory') push('The party won the fight!');
            }
        }
        if (toolName === 'move_to' && !text.startsWith("Can't")) {
            this.movedLocationThisTurn = true;
            const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
            const loc = template?.locations.find(l => l.id === state.currentLocationId);
            push(loc ? `Party arrived at ${loc.name}.` : 'Party arrived at a new location.');
        }
        if (!text.startsWith("Can't") && !text.startsWith('Cannot')) {
            if (toolName === 'skill_check' || toolName === 'saving_throw') {
                const summary = text.split('\n').slice(0, 4).join(' | ');
                pushMomentNote(summary);
                if (/\bNatural (?:1|20)\b/i.test(text)) this.highPriorityMoment = true;
            } else if (toolName === 'set_npc_disposition') {
                pushMomentNote(text.split('\n')[0] ?? text);
                if (/\b(hostile|unfriendly|allied)\b/i.test(text)) this.highPriorityMoment = true;
            } else if (toolName === 'scene_note' || toolName === 'update_quest' || toolName === 'drop_item' || toolName === 'take_item' || toolName === 'give_item') {
                pushMomentNote(text.split('\n')[0] ?? text);
            }
        }
    }

    /**
     * Evaluate a finished non-combat turn asynchronously and queue a storybook
     * illustration when something genuinely hilarious, chaotic, or dramatic happened.
     * Never delays `dm_done` or blocks the next player message.
     */
    private maybeCaptureNonCombatMoment(
        speaker: string,
        playerText: string,
        dmResult: {
            dmText: string;
            messageIndex?: number;
            illustrated: boolean;
            hadCombat: boolean;
            movedLocation: boolean;
            momentNotes: string[];
            highPriorityMoment: boolean;
        },
    ): void {
        const { scenePictures, llm, db, store } = this.deps;
        if (!scenePictures || !llm || this.deps.autoScenePictures === false) return;
        if (dmResult.hadCombat || dmResult.illustrated || dmResult.movedLocation) return;
        if (dmResult.messageIndex === undefined || !dmResult.dmText.trim()) return;

        // Track non-combat turns since last scene picture so automatic art stays a pleasant surprise.
        const AUTO_SCENE_COOLDOWN = 3;
        const AUTO_SCENE_PRIORITY_COOLDOWN = 1;
        this.turnsSinceScenePicture += 1;
        const requiredTurns = dmResult.highPriorityMoment ? AUTO_SCENE_PRIORITY_COOLDOWN : AUTO_SCENE_COOLDOWN;
        if (this.turnsSinceScenePicture < requiredTurns) return;

        const generation = this.rewindGeneration;
        const messageIndex = dmResult.messageIndex;
        const stateSnapshot = db.loadGameState(this.campaignId);
        const partySnapshot = db.getCampaignCharacters(this.campaignId);

        void (async () => {
            try {
                const decision = await evaluateNonCombatMoment(llm, {
                    speaker,
                    playerText,
                    dmText: dmResult.dmText,
                    toolNotes: dmResult.momentNotes,
                    state: stateSnapshot,
                    party: partySnapshot,
                });
                if (!decision) return;
                if (this.rewindGeneration !== generation || !store.getSession(this.sessionId)) return;
                const outcome = scenePictures.request(
                    this.sessionId,
                    `auto-scene:${messageIndex}`,
                    {
                        caption: decision.caption,
                        description: decision.description,
                        characters: decision.characters,
                    },
                    {
                        state: stateSnapshot,
                        party: partySnapshot,
                        campaignId: this.campaignId,
                    },
                    {
                        messageIndex,
                        auto: true,
                        includeLocation: decision.includeLocation,
                        prewrittenBrief: true,
                    },
                );
                if (outcome.queued) this.turnsSinceScenePicture = 0;
            } catch (err) {
                console.warn(`[images] non-combat moment director skipped: ${(err as Error).message}`);
            }
        })();
    }

    /**
     * Spot newly improvised speaking NPCs or custom-named enemies after a DM turn,
     * ask the LLM to invent a fitting portrait prompt on the spot, and paint it in
     * the background without delaying `dm_done` or blocking the next turn.
     */
    private maybeGenerateImprovisedPortraits(
        playerSpeaker: string,
        playerText: string,
        dmResult: { dmText: string; spawnedEnemies: SpawnedEnemyHint[] },
    ): void {
        const { campaignPortraits, llm, db, store } = this.deps;
        if (!campaignPortraits?.imagesEnabled || !llm || this.deps.autoImprovisedPortraits === false) return;
        if (!dmResult.dmText.trim() && dmResult.spawnedEnemies.length === 0) return;

        const stateSnapshot = db.loadGameState(this.campaignId);
        const partySnapshot = db.getCampaignCharacters(this.campaignId);
        const existingCustom = store.listCustomCampaignPortraits(this.campaignId);
        const candidates = collectImprovisedCharacters({
            dmText: dmResult.dmText,
            spawnedEnemies: dmResult.spawnedEnemies,
            state: stateSnapshot,
            party: partySnapshot,
            existingCustom,
        }).filter(c => !this.pendingImprovisedSubjects.has(c.subject));
        if (!candidates.length) return;

        const generation = this.rewindGeneration;
        const campaignSetting = db.getCampaign(this.campaignId)?.setting ?? null;
        const tts = this.deps.tts;
        const ttsActive = Boolean(tts && db.isTtsEnabled(this.campaignId));
        for (const candidate of candidates) {
            this.pendingImprovisedSubjects.add(candidate.subject);
            void (async () => {
                try {
                    let voiceHint: { gender?: string; accent?: string; description?: string } | null = null;
                    if (tts && ttsActive && candidate.lines.length > 0) {
                        try {
                            const caster = createVoiceCaster(db, this.campaignId, tts, { store });
                            const resolved = await caster.resolve(
                                candidate.name,
                                candidate.lines[0]?.direction,
                                undefined,
                                { contextText: dmResult.dmText },
                            );
                            if (resolved.voiceInfo) {
                                voiceHint = {
                                    gender: resolved.voiceInfo.gender,
                                    accent: resolved.voiceInfo.accent,
                                    description: resolved.voiceInfo.description,
                                };
                            }
                        } catch (err) {
                            console.warn(`[tts] couldn't pre-cast voice for "${candidate.name}": ${(err as Error).message}`);
                        }
                    }
                    let appearance: string;
                    try {
                        appearance = await writeImprovisedPortraitPrompt(llm, candidate, {
                            playerSpeaker,
                            playerText,
                            dmText: dmResult.dmText,
                            state: stateSnapshot,
                            campaignSetting,
                            voice: voiceHint,
                        });
                    } catch (err) {
                        console.warn(`[images] improvised portrait prompt fallback for "${candidate.name}": ${(err as Error).message}`);
                        appearance = fallbackImprovisedAppearance(candidate, voiceHint);
                    }
                    if (this.rewindGeneration !== generation || !store.getSession(this.sessionId)) return;
                    const created = campaignPortraits.registerAndPaintCustom(this.campaignId, candidate.name, appearance);
                    // Reconcile any auto-cast voice if the generated portrait revealed a conflicting gender.
                    if (created && tts) {
                        const existingVoice = db.loadGameState(this.campaignId).npcVoices?.[candidate.name.trim().toLowerCase()];
                        if (existingVoice) {
                            await createVoiceCaster(db, this.campaignId, tts, { store })
                                .resolve(candidate.name)
                                .catch(() => {});
                        }
                    }
                } catch (err) {
                    console.warn(`[images] couldn't generate improvised portrait for "${candidate.name}": ${(err as Error).message}`);
                } finally {
                    this.pendingImprovisedSubjects.delete(candidate.subject);
                }
            })();
        }
    }

    /** Speaker-aware TTS of the DM's narration and NPC dialogue, delivered in order. Null when voice is off. */
    private startNarration(turnId: string): TurnNarration | null {
        const { tts, audio, db, store } = this.deps;
        if (!tts || !db.isTtsEnabled(this.campaignId)) return null;

        const caster = createVoiceCaster(db, this.campaignId, tts, { store });
        let index = 0;
        let segment = 0;
        let streamedText = '';
        let chain: Promise<void> = Promise.resolve();
        const chunker = new NarrationChunker(({ text, speaker, direction }) => {
            const clip = { index: index++, segment };
            chain = chain.then(async () => {
                const resolved = await caster.resolve(
                    speaker,
                    direction,
                    undefined,
                    speaker ? { contextText: streamedText } : undefined,
                );
                const narrated = await audio.narrateStream(
                    tts,
                    text,
                    resolved.voice,
                    resolved.instructions ? { instructions: resolved.instructions } : undefined,
                );
                const url = narrated.kind === 'file'
                    ? this.deps.audioUrl(narrated.file)
                    : this.deps.audioUrl(`live/${narrated.hash}`);
                this.broadcast({
                    type: 'tts',
                    turnId,
                    ...clip,
                    text,
                    url,
                    ...(speaker ? { speaker } : {}),
                    ...(resolved.speed !== 1 ? { speed: resolved.speed } : {}),
                });
                if (narrated.kind === 'live') await narrated.done;
            }).catch(err => console.warn(`[tts] narration chunk failed: ${(err as Error).message}`));
        }, tts.synthesizeStream ? 'paragraph' : 'sentence');
        return {
            push: delta => {
                streamedText += delta;
                chunker.push(delta);
            },
            toolCall: toolCallId => {
                chunker.resetSegment(); // a tool call is a natural pause in the narration
                // The client waits for delivery AND playback before opening a roll prompt.
                // Capture this chain now: later narration may depend on the player rolling.
                void chain.then(() => this.broadcast({ type: 'tts_pause', turnId, toolCallId }));
                segment++;
            },
            flush: () => {
                chunker.flush();
                void chain.then(() => this.broadcast({ type: 'tts_done', turnId }));
            },
            clipCount: () => index,
        };
    }
}

/** Voicing one DM turn as it streams. */
interface TurnNarration {
    push(delta: string): void;
    /** Speak what's buffered; text after the tool call is the turn's next segment. */
    toolCall(toolCallId: string): void;
    /** End of the turn: speak what's left. */
    flush(): void;
    /** Total DM clips queued for this turn (exact once `flush()` has been called). */
    clipCount(): number;
}

function collectToolCallIds(messages: AgentMessage[]): Set<string> {
    const ids = new Set<string>();
    for (const raw of messages) {
        const m = raw as Message;
        if (m.role === 'assistant' && Array.isArray(m.content)) {
            for (const c of m.content) {
                if (c.type === 'toolCall' && typeof c.id === 'string') ids.add(c.id);
            }
        } else if (m.role === 'toolResult' && typeof m.toolCallId === 'string') {
            ids.add(m.toolCallId);
        }
    }
    return ids;
}

function userMessageText(m: Message): string {
    if (typeof m.content === 'string') return m.content;
    return m.content
        .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
        .map(c => c.text)
        .join('\n');
}

/** Merge adjacent user messages in the LLM context only (transcript keeps each speaker separate). */
export function mergeConsecutiveUsers(messages: AgentMessage[]): AgentMessage[] {
    const out: AgentMessage[] = [];
    for (const msg of messages) {
        const m = msg as Message;
        const prev = out.at(-1) as Message | undefined;
        if (m.role === 'user' && prev?.role === 'user') {
            out[out.length - 1] = {
                ...m,
                content: [{ type: 'text', text: `${userMessageText(prev)}\n\n${userMessageText(m)}` }],
            };
        } else {
            out.push(msg);
        }
    }
    return out;
}
