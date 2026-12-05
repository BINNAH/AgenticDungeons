import type { PlayerInfo } from '../lib/types';
import type { PlayerPresence, PresenceState } from '../lib/table-chat-types';

export function presenceText(presence: PlayerPresence[], players: PlayerInfo[], self: string | null): string {
    return presence.filter(p => p.playerId !== self && p.state !== 'idle'
        && players.some(player => player.id === p.playerId && player.online))
        .map(p => `${p.speaker} is ${p.state}…`).join(' · ');
}

/** Keystrokes refresh activity, a running microphone sends heartbeats, saved drafts stay idle. */
export class DraftPresence {
    private state: PresenceState = 'idle';
    private lastSent = -Infinity;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    private heartbeat: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly send: (state: PresenceState) => void) {}

    private publish(state: PresenceState): void {
        if (state === this.state && (state === 'idle' || Date.now() - this.lastSent < 2000)) return;
        this.state = state;
        this.lastSent = Date.now();
        this.send(state);
    }

    type(hasText: boolean): void {
        if (this.state === 'speaking') return;
        clearTimeout(this.idleTimer);
        this.publish(hasText ? 'typing' : 'idle');
        if (hasText) this.idleTimer = setTimeout(() => this.clear(), 4000);
    }

    speak(active: boolean): void {
        this.clearTimers();
        this.publish(active ? 'speaking' : 'idle');
        if (active) this.heartbeat = setInterval(() => this.publish('speaking'), 2000);
    }

    clear(): void {
        this.clearTimers();
        this.publish('idle');
    }

    private clearTimers(): void {
        clearTimeout(this.idleTimer);
        clearInterval(this.heartbeat);
    }
}
