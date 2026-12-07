/**
 * WebSocket connections: who each socket is, which table they sit at, and
 * routing their messages.
 *
 * Identity: a client sends a private clientId it keeps locally; the server
 * maps it to a public playerId. Other players only ever see the playerId, so
 * they can't impersonate anyone by copying it.
 */
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { CampaignLiveStatus, ClientMessage, ServerMessage } from './protocol';
import { Table, type TableDeps } from './table';

interface Conn {
    ws: WebSocket;
    alive: boolean;
    playerId?: string;
    name: string;
    table?: Table;
}

/** How long an empty table keeps its DM agent and claims before it's dropped. */
const IDLE_TABLE_MS = 10 * 60_000;
const MAX_MESSAGE_CHARS = 4000;

export class Hub {
    private readonly conns = new Map<WebSocket, Conn>();
    private readonly clientToPlayer = new Map<string, string>();
    private readonly tables = new Map<string, Table>();
    private readonly idleTimers = new Map<string, NodeJS.Timeout>();
    private readonly heartbeat: NodeJS.Timeout;
    /** Shutting down: sockets closing now have no table to leave (the database may already be closed). */
    private closed = false;

    constructor(private readonly deps: Omit<TableDeps, 'broadcastAll'>) {
        this.heartbeat = setInterval(() => {
            for (const conn of this.conns.values()) {
                if (!conn.alive) { conn.ws.terminate(); continue; }
                conn.alive = false;
                try { conn.ws.ping(); } catch { /* closing */ }
            }
        }, 30_000);
        this.heartbeat.unref();
    }

    /** Take ownership of a newly upgraded WebSocket. */
    handle(ws: WebSocket): void {
        const conn: Conn = { ws, alive: true, name: 'Player' };
        this.conns.set(ws, conn);
        ws.on('pong', () => { conn.alive = true; });
        ws.on('message', raw => {
            let msg: ClientMessage;
            try {
                msg = JSON.parse(raw.toString());
            } catch {
                return this.send(ws, { type: 'error', error: 'Messages must be JSON.' });
            }
            try {
                this.onMessage(conn, msg);
            } catch (err) {
                this.send(ws, { type: 'error', error: (err as Error).message });
            }
        });
        ws.on('close', () => {
            this.conns.delete(ws);
            if (conn.table && conn.playerId && !this.closed) this.leaveTable(conn);
        });
        ws.on('error', () => ws.terminate());
    }

    broadcastAll(msg: ServerMessage): void {
        const payload = JSON.stringify(msg);
        for (const { ws } of this.conns.values()) if (ws.readyState === ws.OPEN) ws.send(payload);
    }

    /** A location picture finished: each table whose party has been there shows it. */
    locationPictureReady(templateId: string, locationId: string, url: string): void {
        for (const table of this.tables.values()) table.locationPictureReady(templateId, locationId, url);
    }

    /** The live table for a session, if anyone has joined it. */
    activeTable(sessionId: string): Table | undefined {
        return this.tables.get(sessionId);
    }

    /** Live presence for a campaign across its active tables, or null if nobody is seated. */
    liveForCampaign(campaignId: string): CampaignLiveStatus | null {
        for (const table of this.tables.values()) {
            if (table.campaignId !== campaignId) continue;
            const live = table.liveStatus();
            if (live) return live;
        }
        return null;
    }

    get busy(): boolean {
        return [...this.tables.values()].some(table => table.busy);
    }

    close(): void {
        this.closed = true;
        clearInterval(this.heartbeat);
        for (const timer of this.idleTimers.values()) clearTimeout(timer);
        for (const { ws } of this.conns.values()) ws.terminate();
        for (const table of this.tables.values()) table.dispose();
    }

    private send(ws: WebSocket, msg: ServerMessage): void {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    }

    private onMessage(conn: Conn, msg: ClientMessage): void {
        if (msg.type === 'hello') {
            if (typeof msg.clientId !== 'string' || msg.clientId.length < 8 || msg.clientId.length > 128) {
                throw new Error('hello needs a clientId of 8-128 characters (generate one and keep it in local storage).');
            }
            let playerId = this.clientToPlayer.get(msg.clientId);
            if (!playerId) {
                playerId = randomUUID();
                this.clientToPlayer.set(msg.clientId, playerId);
            }
            if (conn.table && conn.playerId !== playerId) this.leaveTable(conn);
            conn.playerId = playerId;
            conn.name = (typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : 'Player').slice(0, 30);
            this.send(conn.ws, { type: 'welcome', playerId });
            return;
        }

        const playerId = conn.playerId;
        if (!playerId) throw new Error('Say hello first: { "type": "hello", "clientId": "...", "name": "..." }.');

        switch (msg.type) {
            case 'join': {
                const table = this.tableFor(String(msg.sessionId));
                if (conn.table && conn.table !== table) this.leaveTable(conn);
                conn.table = table;
                this.cancelIdle(table.sessionId);
                const error = table.sit(playerId, conn.name, conn.ws, msg.characterId ? String(msg.characterId) : undefined);
                if (error) this.send(conn.ws, { type: 'error', error });
                return;
            }
            case 'leave':
                if (conn.table) this.leaveTable(conn);
                return;
            case 'claim': {
                const error = this.seated(conn).claim(playerId, String(msg.characterId));
                if (error) this.send(conn.ws, { type: 'error', error });
                return;
            }
            case 'release':
                this.seated(conn).release(playerId, String(msg.characterId));
                return;
            case 'table_chat':
            case 'say': {
                let text = typeof msg.text === 'string' ? msg.text.trim() : '';
                const ooc = msg.type === 'table_chat' || /^\/\/(?:\s|$)/.test(text);
                if (msg.type === 'say' && ooc) text = text.slice(2).trim();
                if (!text) throw new Error('Nothing to say.');
                if (text.length > MAX_MESSAGE_CHARS) throw new Error(`Messages are limited to ${MAX_MESSAGE_CHARS} characters.`);
                const table = this.seated(conn);
                table.typing(playerId, conn.ws, 'idle');
                if (ooc) {
                    table.tableChat(playerId, text);
                    return;
                }
                table.say(playerId, text)
                    .catch(err => table.broadcast({ type: 'dm_error', error: (err as Error).message }))
                    .finally(() => this.scheduleIdle(table));
                return;
            }
            case 'typing':
                if (!['idle', 'typing', 'speaking'].includes(msg.state)) throw new Error('Presence must be idle, typing, or speaking.');
                this.seated(conn).typing(playerId, conn.ws, msg.state);
                return;
            case 'abort':
                this.seated(conn).abort();
                return;
            case 'roll_initiative':
                if (typeof msg.initiativeId !== 'string' || typeof msg.characterId !== 'string') throw new Error('Use the Roll initiative button for your character.');
                this.seated(conn).rollInitiative(playerId, msg.initiativeId, msg.characterId);
                return;
            case 'roll':
                if (typeof msg.rollId !== 'string') throw new Error('Use the Roll dice button for your character.');
                this.seated(conn).roll(playerId, msg.rollId, msg.throw);
                return;
            case 'cast_vote':
                if (typeof msg.voteId !== 'string' || typeof msg.voterId !== 'string' || (msg.optionId !== null && typeof msg.optionId !== 'string')) {
                    throw new Error('Choose a valid vote option for your character.');
                }
                this.seated(conn).castVote(playerId, msg.voteId, msg.voterId, msg.optionId);
                return;
            case 'retry_turn': {
                const table = this.seated(conn);
                table.retryTurn(playerId)
                    .catch(err => table.broadcast({ type: 'dm_error', error: (err as Error).message }))
                    .finally(() => this.scheduleIdle(table));
                return;
            }
            case 'undo_turn':
                this.seated(conn).undoTurn(playerId);
                return;
            case 'rewind':
                if (typeof msg.checkpointId !== 'string' || !msg.checkpointId.trim()) {
                    throw new Error('Choose a turn checkpoint to rewind to.');
                }
                this.seated(conn).rewind(msg.checkpointId);
                return;
            default:
                throw new Error(`Unknown message type "${(msg as { type?: string }).type}".`);
        }
    }

    private seated(conn: Conn): Table {
        if (!conn.table) throw new Error('Join a session first: { "type": "join", "sessionId": "..." }.');
        return conn.table;
    }

    private tableFor(sessionId: string): Table {
        const existing = this.tables.get(sessionId);
        if (existing) return existing;
        const session = this.deps.store.getSession(sessionId);
        if (!session?.campaign_id) throw new Error(`No game session "${sessionId}". Create one with POST /campaigns/:id/sessions.`);
        const table = new Table({ ...this.deps, broadcastAll: m => this.broadcastAll(m) }, sessionId, session.campaign_id);
        this.tables.set(sessionId, table);
        return table;
    }

    private leaveTable(conn: Conn): void {
        const table = conn.table!;
        table.stand(conn.playerId!, conn.ws);
        conn.table = undefined;
        this.scheduleIdle(table);
    }

    private scheduleIdle(table: Table): void {
        if (!table.isEmpty || table.busy || this.idleTimers.has(table.sessionId)) return;
        const timer = setTimeout(() => {
            this.idleTimers.delete(table.sessionId);
            if (table.isEmpty && !table.busy) {
                table.dispose();
                this.tables.delete(table.sessionId);
            }
        }, IDLE_TABLE_MS);
        timer.unref();
        this.idleTimers.set(table.sessionId, timer);
    }

    private cancelIdle(sessionId: string): void {
        const timer = this.idleTimers.get(sessionId);
        if (timer) {
            clearTimeout(timer);
            this.idleTimers.delete(sessionId);
        }
    }

    /** Drop a table immediately (its session was deleted). */
    dropTable(sessionId: string): void {
        this.cancelIdle(sessionId);
        const table = this.tables.get(sessionId);
        if (!table) return;
        table.dispose();
        table.broadcast({ type: 'error', error: 'This session was deleted.' });
        this.tables.delete(sessionId);
        for (const conn of this.conns.values()) if (conn.table === table) conn.table = undefined;
        this.broadcastAll({ type: 'lobby_update', campaignId: table.campaignId, live: this.liveForCampaign(table.campaignId) });
    }
}
