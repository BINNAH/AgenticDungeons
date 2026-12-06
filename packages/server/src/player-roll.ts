import { randomUUID } from 'node:crypto';
import type { PlayerRollRequest } from '@agentic-dungeons/engine';
import { sanitizeRecordedThrow, type RecordedThrow } from './dice-throw';
import type { PlayerRollPrompt } from './protocol';

export const PLAYER_ROLL_RECONNECT_MS = 30_000;

/** Suspends an engine action until its character's player clicks Roll. */
export class PlayerRollGate {
    readonly id = randomUUID();
    readonly done: Promise<void>;
    private resolve!: () => void;
    private reject!: (error: Error) => void;
    private ended = false;
    private awayTimer?: ReturnType<typeof setTimeout>;
    private throwData?: RecordedThrow;

    constructor(readonly toolCallId: string, private readonly request: PlayerRollRequest,
        private readonly ownerOf: (characterId: string) => string | null,
        private readonly changed: (prompt: PlayerRollPrompt) => void) {
        this.done = new Promise<void>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    }

    snapshot(): PlayerRollPrompt {
        return { ...this.request, id: this.id, toolCallId: this.toolCallId, playerId: this.ownerOf(this.request.characterId) };
    }

    get recordedThrow(): RecordedThrow | undefined {
        return this.throwData;
    }

    roll(playerId: string, diceThrow?: unknown): void {
        if (this.ownerOf(this.request.characterId) !== playerId) {
            throw new Error('Roll for your own character. Choose your character at this table first.');
        }
        if (!this.ended) this.throwData = sanitizeRecordedThrow(diceThrow);
        this.finish(); // Repeated clicks never produce another roll.
    }

    refresh(): void {
        if (this.ended) return;
        if (this.ownerOf(this.request.characterId)) {
            clearTimeout(this.awayTimer);
            this.awayTimer = undefined;
        } else if (!this.awayTimer) {
            this.awayTimer = setTimeout(() => {
                this.awayTimer = undefined;
                if (!this.ownerOf(this.request.characterId)) this.finish();
            }, PLAYER_ROLL_RECONNECT_MS);
            this.awayTimer.unref();
        }
        this.changed(this.snapshot());
    }

    cancel(): void {
        if (this.ended) return;
        this.ended = true;
        clearTimeout(this.awayTimer);
        this.reject(new Error('Roll canceled. Ask for the action again when you are ready to roll.'));
    }

    private finish(): void {
        if (this.ended) return;
        this.ended = true;
        clearTimeout(this.awayTimer);
        this.resolve();
    }
}
