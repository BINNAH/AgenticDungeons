/**
 * The one WebSocket to the game server.
 *
 * It stays open for the whole app (portrait progress and character updates
 * arrive even outside a session), says hello with this device's clientId,
 * and reconnects on its own. After a reconnect it re-joins the session you
 * were in, as your character, so you're back in your seat even if the server
 * restarted.
 */
import { getCharacterId, getClientId } from './identity';
import type { ClientMessage, ServerMessage } from './types';

export type ConnectionState = 'connecting' | 'open' | 'closed';

type Listener = (msg: ServerMessage) => void;

class GameSocket {
    private ws: WebSocket | null = null;
    private listeners = new Set<Listener>();
    private stateListeners = new Set<() => void>();
    private outbox: ClientMessage[] = [];
    private retry = 0;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private sessionId: string | null = null;
    state: ConnectionState = 'closed';
    playerId: string | null = null;

    connect(): void {
        if (this.ws) return;
        this.setState('connecting');
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        const ws = new WebSocket(`${proto}://${location.host}/ws`);
        this.ws = ws;

        ws.onopen = () => {
            this.retry = 0;
            this.setState('open');
            this.raw({ type: 'hello', clientId: getClientId() });
            if (this.sessionId) this.raw(this.joinMessage(this.sessionId));
            for (const msg of this.outbox.splice(0)) this.raw(msg);
        };
        ws.onmessage = event => {
            let msg: ServerMessage;
            try { msg = JSON.parse(event.data); } catch { return; }
            if (msg.type === 'welcome') this.playerId = msg.playerId;
            for (const l of this.listeners) l(msg);
        };
        ws.onclose = () => {
            this.ws = null;
            this.setState('closed');
            this.scheduleReconnect();
        };
        ws.onerror = () => ws.close();
    }

    /** Send now, or as soon as the connection is back. */
    send(msg: ClientMessage): void {
        if (this.ws?.readyState === WebSocket.OPEN) this.raw(msg);
        else {
            if (msg.type === 'typing') return; // presence must never be replayed after reconnect
            this.outbox.push(msg);
            this.connect();
        }
    }

    /** Sit at a session's table as your character (and stay there across reconnects). */
    join(sessionId: string): void {
        this.sessionId = sessionId;
        // When the socket is down, onopen joins the current session.
        if (this.ws?.readyState === WebSocket.OPEN) this.raw(this.joinMessage(sessionId));
        else this.connect();
    }

    private joinMessage(sessionId: string): ClientMessage {
        const characterId = getCharacterId();
        return characterId ? { type: 'join', sessionId, characterId } : { type: 'join', sessionId };
    }

    leave(): void {
        if (!this.sessionId) return;
        this.sessionId = null;
        if (this.ws?.readyState === WebSocket.OPEN) this.raw({ type: 'leave' });
    }

    subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    onStateChange(listener: () => void): () => void {
        this.stateListeners.add(listener);
        return () => this.stateListeners.delete(listener);
    }

    private raw(msg: ClientMessage): void {
        this.ws?.send(JSON.stringify(msg));
    }

    private setState(state: ConnectionState): void {
        this.state = state;
        for (const l of this.stateListeners) l();
    }

    private scheduleReconnect(): void {
        if (this.retryTimer) return;
        const delay = Math.min(5000, 400 * 2 ** this.retry++);
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this.connect();
        }, delay);
    }
}

export const socket = new GameSocket();

// Phones suspend background tabs; reconnect right away when the page is visible again.
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && socket.state === 'closed') socket.connect();
    });
}
