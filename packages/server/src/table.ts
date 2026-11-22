/**
 * A Table is one live game session: the DM agent, the players sitting at it,
 * which characters they play, and the turn loop.
 *
 * Each player message becomes one DM turn, run one at a time. The speaker's
 * claimed characters become that turn's PlayerTurn, so the DM can only act
 * for the person who actually spoke. The identity comes from the server-side
 * connection, never from anything the client or the model asserts.
 */
import { Agent, type AgentEvent } from '@mariozechner/pi-agent-core';
import type { AssistantMessage, Message } from '@mariozechner/pi-ai';
import {
    createPlayerTurn, dmActions,
    type ActionContext, type CombatEvent, type GameDB, type NpcBrain, type PlayerTurn,
} from '@agentic-dnd/engine';
import type { WebSocket } from 'ws';
import { createCompactor } from './compaction';
import { matchExpression } from './images/portraits';
import type { LlmBinding } from './llm';
import { buildStateNote, buildSystemPrompt, playerMessageForModel } from './prompt';
import type { PlayerInfo, ServerMessage } from './protocol';
import { describeScene } from './scene';
import type { SessionStore } from './store';
import { SentenceChunker, type AudioCache, type TtsProvider } from './tts';

export interface TableDeps {
    db: GameDB;
    store: SessionStore;
    llm: LlmBinding | null;
    npcBrain: NpcBrain | null;
    tts: TtsProvider | null;
    audio: AudioCache;
    audioUrl(file: string): string;
    portraitUrl(filePath: string, version: number): string;
    /** Send to every connected client (character sheets are shared across tables). */
    broadcastAll(msg: ServerMessage): void;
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
    /** characterId → playerId */
    private readonly claims = new Map<string, string>();
    private agent: Agent | null = null;
    private turn: PlayerTurn | undefined;
    private queue: Promise<void> = Promise.resolve();
    private pending = 0;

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

    // ── Seating ──────────────────────────────────────────────────

    sit(playerId: string, name: string, ws: WebSocket): void {
        const seat = this.seats.get(playerId) ?? { id: playerId, name, sockets: new Set<WebSocket>() };
        seat.name = name;
        seat.sockets.add(ws);
        this.seats.set(playerId, seat);
        const gameState = this.deps.db.loadGameState(this.campaignId);
        this.send(ws, {
            type: 'table',
            sessionId: this.sessionId,
            campaignId: this.campaignId,
            players: this.players(),
            busy: this.busy,
            gameState,
            scene: describeScene(gameState),
        });
        this.broadcast({ type: 'players', players: this.players() });
    }

    /** A socket left. The seat (and its claims) stays, so a reconnect picks up where it was. */
    stand(playerId: string, ws: WebSocket): void {
        this.seats.get(playerId)?.sockets.delete(ws);
        this.broadcast({ type: 'players', players: this.players() });
    }

    players(): PlayerInfo[] {
        return [...this.seats.values()].map(s => ({
            id: s.id,
            name: s.name,
            online: s.sockets.size > 0,
            characterIds: this.characterIdsOf(s.id),
        }));
    }

    private characterIdsOf(playerId: string): string[] {
        return [...this.claims].filter(([, pid]) => pid === playerId).map(([cid]) => cid);
    }

    /** Claim a character. Returns an error message, or null on success. */
    claim(playerId: string, characterId: string): string | null {
        const member = this.deps.db.getCampaignCharacters(this.campaignId).find(c => c.id === characterId);
        if (!member) return 'That character is not in this campaign.';
        const holder = this.claims.get(characterId);
        if (holder && holder !== playerId && (this.seats.get(holder)?.sockets.size ?? 0) > 0) {
            return `${member.name} is already being played by ${this.seats.get(holder)?.name ?? 'someone else'}.`;
        }
        this.claims.set(characterId, playerId);
        this.broadcast({ type: 'players', players: this.players() });
        return null;
    }

    release(playerId: string, characterId: string): void {
        if (this.claims.get(characterId) === playerId) {
            this.claims.delete(characterId);
            this.broadcast({ type: 'players', players: this.players() });
        }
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
        this.agent?.abort();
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

    // ── The DM turn ──────────────────────────────────────────────

    private ensureAgent(llm: LlmBinding): Agent {
        if (this.agent) return this.agent;
        const { db, store } = this.deps;
        const campaign = db.getCampaign(this.campaignId);
        if (!campaign) throw new Error('This campaign no longer exists.');
        const session = store.getSession(this.sessionId);
        if (!session) throw new Error('This session no longer exists.');

        const getContext = (): ActionContext => ({
            db,
            campaignId: this.campaignId,
            turn: this.turn,
            npcBrain: this.deps.npcBrain ?? undefined,
            onCharacterUpdated: id => {
                const character = db.getCharacter(id);
                if (character) this.deps.broadcastAll({ type: 'character_updated', character });
            },
        });

        const getApiKey = async (provider: string) => (await llm.getApiKey?.(provider)) ?? 'none';

        this.agent = new Agent({
            initialState: {
                systemPrompt: buildSystemPrompt(db, campaign, db.getCampaignCharacters(this.campaignId)),
                model: llm.getModel(),
                messages: session.messages,
                tools: dmActions.map(action => ({
                    name: action.name,
                    label: action.label,
                    description: action.description,
                    parameters: action.parameters,
                    execute: (_id: string, params: unknown) => action.execute(getContext(), params),
                })),
            },
            // Game actions read and write shared state: never run two at once.
            toolExecution: 'sequential',
            getApiKey,
            streamFn: llm.streamFn,
            transformContext: createCompactor({
                llm,
                getModel: () => this.agent?.state.model ?? llm.getModel(),
                loadSummary: () => store.loadSummary(this.sessionId),
                saveSummary: s => store.saveSummary(this.sessionId, s),
            }),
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

    /** The portrait to show with a player's message: the matching expression, else the main portrait. */
    private portraitFor(characterId: string | undefined, text: string): string | null {
        if (!characterId) return null;
        const character = this.deps.db.getCharacter(characterId);
        if (!character) return null;
        const variants = this.deps.store.listPortraits(characterId);
        const hp = { current: character.hp_current ?? character.hp_max ?? 0, max: character.hp_max ?? 0 };
        const key = matchExpression(text, new Set(variants.map(v => v.variant_key)), hp);
        const variant = variants.find(v => v.variant_key === key) ?? variants.find(v => v.variant_key === 'main');
        if (variant) return this.deps.portraitUrl(variant.file_path, variant.created_at);
        return character.portrait ? this.deps.portraitUrl(character.portrait, character.updated_at) : null;
    }

    private async runTurn(playerId: string, text: string): Promise<void> {
        const { db, store, llm } = this.deps;
        const { speaker, characterIds } = this.speakerFor(playerId);

        this.broadcast({
            type: 'player_message',
            playerId,
            speaker,
            text,
            portraitUrl: this.portraitFor(characterIds[0], text),
            timestamp: Date.now(),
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

        const tts = this.startNarration();
        this.turn = createPlayerTurn(speaker, characterIds);
        this.broadcast({ type: 'dm_start' });

        const unsubscribe = agent.subscribe(event => this.onAgentEvent(event, tts.chunker));
        try {
            await agent.prompt(playerMessageForModel(speaker, text, buildStateNote(db, this.campaignId)));
        } catch (err) {
            this.broadcast({ type: 'dm_error', error: (err as Error).message });
        } finally {
            unsubscribe();
            this.turn = undefined;
            tts.chunker?.flush();
            store.saveMessages(this.sessionId, agent.state.messages);
        }

        const lastAssistant = [...agent.state.messages].reverse().find((m): m is AssistantMessage => (m as Message).role === 'assistant');
        if (lastAssistant?.stopReason === 'error') {
            this.broadcast({ type: 'dm_error', error: lastAssistant.errorMessage ?? 'The model returned an error.' });
        }
        // Full prompt size = fresh input + tokens served from the provider's cache.
        const usage = lastAssistant?.usage;
        this.broadcast({
            type: 'dm_done',
            contextTokens: usage ? usage.input + usage.cacheRead + usage.output : null,
            contextWindow: agent.state.model.contextWindow,
        });
        // Narration audio keeps arriving after dm_done; the next turn doesn't wait for it.
    }

    private onAgentEvent(event: AgentEvent, chunker: SentenceChunker | null): void {
        switch (event.type) {
            case 'message_update': {
                const e = event.assistantMessageEvent;
                if (e.type === 'text_delta') {
                    chunker?.push(e.delta);
                    this.broadcast({ type: 'text_delta', delta: e.delta });
                } else if (e.type === 'thinking_delta') {
                    this.broadcast({ type: 'thinking_delta', delta: e.delta });
                }
                break;
            }
            case 'tool_execution_start':
                chunker?.flush(); // a tool call is a natural pause in the narration
                this.broadcast({ type: 'tool_start', id: event.toolCallId, name: event.toolName, args: event.args });
                break;
            case 'tool_execution_end': {
                const result = event.result as { content?: { type: string; text?: string }[]; details?: { events?: CombatEvent[] } } | undefined;
                const text = (result?.content ?? []).map(c => c.text ?? '').join('\n');
                this.broadcast({
                    type: 'tool_end',
                    id: event.toolCallId,
                    name: event.toolName,
                    isError: event.isError,
                    result: text,
                    events: result?.details?.events,
                });
                const state = this.deps.db.loadGameState(this.campaignId);
                this.broadcast({ type: 'game_state', state, scene: describeScene(state) });
                break;
            }
            case 'turn_end':
                // Checkpoint after each model step so a crash mid-turn loses little.
                if (this.agent) this.deps.store.saveMessages(this.sessionId, this.agent.state.messages);
                break;
        }
    }

    /** Sentence-chunked TTS of the DM's narration, delivered in order. */
    private startNarration(): { chunker: SentenceChunker | null } {
        const { tts, audio, db } = this.deps;
        if (!tts || !db.isTtsEnabled(this.campaignId)) return { chunker: null };

        const voice = db.getCampaignDmVoice(this.campaignId) ?? tts.defaultVoice;
        let index = 0;
        let chain: Promise<void> = Promise.resolve();
        const chunker = new SentenceChunker(text => {
            const i = index++;
            chain = chain.then(async () => {
                let file: string;
                try {
                    file = await audio.get(tts, text, voice);
                } catch (err) {
                    if (voice === tts.defaultVoice) throw err;
                    file = await audio.get(tts, text, tts.defaultVoice); // saved voice may be from another provider
                }
                this.broadcast({ type: 'tts', index: i, text, url: this.deps.audioUrl(file) });
            }).catch(err => console.warn(`[tts] narration chunk failed: ${(err as Error).message}`));
        });
        return { chunker };
    }
}
