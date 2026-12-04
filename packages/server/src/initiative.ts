import { randomUUID } from 'node:crypto';
import type { DiceAppearance, InitiativeRequest } from '@agentic-dungeons/engine';
import type { InitiativePrompt } from './protocol';

/** Gives a reconnect time to reclaim its seat; online players never time out. */
export const INITIATIVE_RECONNECT_MS = 30_000;
/** Let the final player's full-speed die land before automatic combat turns start. */
export const INITIATIVE_REVEAL_MS = 1600;

export class InitiativeGate {
    readonly id = randomUUID();
    readonly done: Promise<void>;
    private readonly entries: InitiativePrompt['entries'];
    private readonly away = new Map<string, ReturnType<typeof setTimeout>>();
    private revealTimer?: ReturnType<typeof setTimeout>;
    private resolve!: () => void;
    private reject!: (error: Error) => void;
    private ended = false;

    constructor(readonly toolCallId: string, private readonly request: InitiativeRequest,
        private readonly ownerOf: (characterId: string) => string | null,
        private readonly changed: (prompt: InitiativePrompt) => void,
        appearanceOf?: (id: string, name: string) => DiceAppearance) {
        this.done = new Promise<void>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
        this.entries = request.participants.map(p => {
            const playerId = p.characterType === 'pc' ? ownerOf(p.id) : null;
            return { characterId: p.id, name: p.name, modifier: p.modifier, characterType: p.characterType, playerId,
                ...(appearanceOf && { diceAppearance: appearanceOf(p.id, p.name) }),
                ...(!playerId ? { result: request.roll(p.id) } : {}) };
        });
    }

    snapshot(): InitiativePrompt {
        return { id: this.id, toolCallId: this.toolCallId, opening: this.request.opening, entries: this.entries.map(e => ({ ...e })) };
    }

    roll(playerId: string, characterId: string): void {
        const entry = this.entries.find(e => e.characterId === characterId);
        if (!entry || entry.characterType !== 'pc' || this.ownerOf(characterId) !== playerId) {
            throw new Error('Roll initiative for your own character. Choose your character at this table first.');
        }
        if (entry.result || this.ended) return; // Double clicks and a second device never reroll.
        entry.result = this.request.roll(characterId);
        this.publish();
    }

    /** Reconnects and claim changes retain results; absent players eventually use autopilot. */
    refresh(): void {
        if (this.ended) return;
        for (const entry of this.entries) {
            if (entry.result) continue;
            entry.playerId = this.ownerOf(entry.characterId);
            if (entry.playerId) {
                clearTimeout(this.away.get(entry.characterId)); this.away.delete(entry.characterId);
            } else if (!this.away.has(entry.characterId)) {
                const timer = setTimeout(() => {
                    this.away.delete(entry.characterId);
                    if (!this.ended && !entry.result && !this.ownerOf(entry.characterId)) {
                        entry.result = this.request.roll(entry.characterId);
                        this.publish();
                    }
                }, INITIATIVE_RECONNECT_MS);
                timer.unref();
                this.away.set(entry.characterId, timer);
            }
        }
        this.publish();
    }

    private publish(): void {
        this.changed(this.snapshot());
        if (this.entries.every(e => e.result) && !this.revealTimer) {
            this.revealTimer = setTimeout(() => { this.ended = true; this.clearTimers(); this.resolve(); }, INITIATIVE_REVEAL_MS);
        }
    }

    cancel(): void {
        if (this.ended) return;
        this.ended = true;
        this.clearTimers();
        this.reject(new Error('Initiative rolling was canceled. Start combat again when the party is ready.'));
    }

    private clearTimers(): void {
        clearTimeout(this.revealTimer);
        for (const timer of this.away.values()) clearTimeout(timer);
        this.away.clear();
    }
}
