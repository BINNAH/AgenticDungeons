/**
 * DM-requested custom illustrations: wide fantasy paintings queued asynchronously
 * via the `generate_image` tool so the DM can keep narrating while ComfyUI renders.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Type } from '@mariozechner/pi-ai';
import { getCampaignTemplate, type CampaignCharacter, type GameState } from '@agentic-dungeons/engine';
import type { PictureProgress, ScenePicture } from '../protocol';
import type { SavedScenePicture, SessionStore } from '../store';
import { stageProgress } from './progress';
import type { ImageQueue } from './queue';

export const GENERATE_IMAGE_TOOL_NAME = 'generate_image';

export const GENERATE_IMAGE_RULES = `## Images
- **${GENERATE_IMAGE_TOOL_NAME}**: generate a custom fantasy illustration for the players (shown inline in the chat) of anything in the game — an item, clue, symbol, improvised NPC, creature, or dramatic scene. Use sparingly (max 1 per turn) for memorable reveals or when a player asks to see something; skip routine travel and combat highlights (those are already illustrated automatically). Only depict what is already true and visible right now, after any needed rolls. If it returns a \`[SYSTEM ERROR]\`, follow the System Errors rule — do NOT pretend it worked or is still painting.`;

export const GENERATE_IMAGE_DESCRIPTION =
    'Generate a custom fantasy illustration for the players (shown inline in the chat) of anything in the game: an item, clue, symbol, improvised NPC, creature, or dramatic scene. Use sparingly — at most once per turn — for memorable reveals or when a player asks to see something. Do NOT use for routine location arrivals or combat highlights (those are already illustrated). Only depict what is already true and visible right now, after any needed rolls.';

export const generateImageParameters = Type.Object({
    caption: Type.String({
        description: 'Short player-facing title shown under the picture (3-8 words, e.g. "The Obsidian Key", "The Hooded Merchant", or "Fire in the Tavern")',
    }),
    description: Type.String({
        description: 'Concrete visual description of what is visible right now: subject, framing/details, lighting, setting, and mood. Focus on visible details; avoid text or letters in the artwork.',
    }),
    characters: Type.Optional(Type.Array(Type.String(), {
        description: 'Optional names of party members or known NPCs visible in the picture, so their saved appearances and equipped gear are matched.',
    })),
});

export interface ScenePictureInput {
    caption: string;
    description: string;
    characters?: string[];
}

export interface ScenePictureSnapshot {
    state: GameState;
    party: CampaignCharacter[];
}

export type ScenePictureRequestResult =
    | { queued: true; caption: string }
    | { queued: false; reason: string; systemError?: boolean };

const MAX_CAPTION_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 1000;
const MAX_QUEUED_JOBS = 8;

/** Build the diffusion prompt from the DM's visual brief plus saved appearances of any named PCs/NPCs. */
export function scenePrompt(input: ScenePictureInput, snapshot: ScenePictureSnapshot): string {
    const template = snapshot.state.templateId ? getCampaignTemplate(snapshot.state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === snapshot.state.currentLocationId);
    const seen = new Set<string>();
    const cast: string[] = [];

    for (const rawName of input.characters ?? []) {
        const needle = rawName.trim().toLowerCase();
        if (!needle || seen.has(needle)) continue;
        seen.add(needle);
        const pc = snapshot.party.find(c => c.name.trim().toLowerCase() === needle);
        if (pc) {
            const gear = pc.inventory?.equipped;
            const look = pc.appearance_expanded?.trim() || pc.appearance?.trim();
            cast.push([
                pc.name,
                ...(look ? [look] : [pc.gender, pc.race, pc.class]),
                gear?.weapon && `carrying ${gear.weapon}`,
                gear?.armor && `wearing ${gear.armor}`,
                gear?.shield && 'carrying a shield',
            ].filter(Boolean).join(', '));
            continue;
        }
        const npc = template?.npcs.find(n => n.name.trim().toLowerCase() === needle);
        if (npc) cast.push(`${npc.name}, ${npc.description}`);
    }

    const lines = [
        'Fantasy adventure illustration, detailed digital painting, cinematic lighting, rich color, wide composition.',
        ...(location ? [`Setting context: ${location.name} (${location.type}).`] : []),
        ...(cast.length ? [`Characters depicted: ${cast.join('; ')}.`] : []),
        `Subject: ${input.description.trim().slice(0, MAX_DESCRIPTION_CHARS)}`,
        'Preserve any described appearances and equipment. No text, letters, numbers, captions, watermark, border, or graphic gore.',
    ];
    return lines.join('\n');
}

export interface ScenePicturesDeps {
    store: SessionStore;
    queue: ImageQueue;
    dir: string;
    width: number;
    height: number;
    urlFor(file: string): string;
    onUpdate(sessionId: string, picture: ScenePicture): void;
    retryMs?: number;
    /** Brief grace window for `waitForQuickFailure` to catch immediate provider errors without blocking slow renders. */
    fastFailMs?: number;
}

const DEFAULT_FAST_FAIL_MS = 400;

export class ScenePictures {
    private readonly jobs = new Set<Promise<void>>();
    private readonly activeOutcomes = new Map<string, Promise<string | null>>();
    private readonly liveProgress = new Map<string, PictureProgress>();
    private closed = false;
    private retryAt = 0;
    private lastError: string | null = null;

    constructor(private readonly deps: ScenePicturesDeps) {
        mkdirSync(deps.dir, { recursive: true });
    }

    list(sessionId: string): ScenePicture[] {
        return this.deps.store.listScenePictures(sessionId).map(p => this.view(p));
    }

    request(
        sessionId: string,
        toolCallId: string,
        input: ScenePictureInput,
        snapshot: ScenePictureSnapshot,
    ): ScenePictureRequestResult {
        const caption = typeof input.caption === 'string' ? input.caption.trim().slice(0, MAX_CAPTION_CHARS) : '';
        const description = typeof input.description === 'string' ? input.description.trim().slice(0, MAX_DESCRIPTION_CHARS) : '';
        if (!caption || !description) {
            return { queued: false, reason: 'Provide both a short "caption" and a concrete visual "description".' };
        }
        if (this.closed || !this.deps.store.getSession(sessionId)) {
            return { queued: false, reason: 'Session is no longer active.' };
        }
        const saved = this.deps.store.listScenePictures(sessionId);
        const existing = saved.find(p => p.toolCallId === toolCallId);
        if (existing) return { queued: true, caption: existing.caption };

        if (Date.now() < this.retryAt) {
            const detail = this.lastError ? ` (${this.lastError})` : '';
            return {
                queued: false,
                systemError: true,
                reason: `Image generation is down after a recent error${detail}.`,
            };
        }
        if (this.jobs.size >= MAX_QUEUED_JOBS) {
            return { queued: false, reason: 'Too many illustrations are already queued. Describe this moment in words instead.' };
        }

        const picture: SavedScenePicture = {
            sessionId,
            toolCallId,
            caption,
            file: `scene-${randomUUID()}.png`,
            status: 'pending',
        };
        this.liveProgress.set(toolCallId, {
            status: `Painting "${caption}"…`,
            stage: 0,
            totalStages: 1,
            percent: 6,
        });
        this.save(picture);

        let resolveOutcome!: (error: string | null) => void;
        const outcomePromise = new Promise<string | null>(resolve => { resolveOutcome = resolve; });
        this.activeOutcomes.set(toolCallId, outcomePromise);

        // Snapshot the prompt now so later state or equipment changes cannot rewrite this moment.
        const prompt = scenePrompt({ caption, description, characters: input.characters }, snapshot);
        const job = this.deps.queue.run(async images => {
            if (this.closed || !this.deps.store.getSession(sessionId)) {
                resolveOutcome(null);
                return;
            }
            if (Date.now() < this.retryAt) {
                const error = this.lastError ?? 'Image generation is temporarily unavailable after a recent error.';
                this.save({ ...picture, status: 'failed', error });
                resolveOutcome(error);
                return;
            }
            const png = await images.generate({
                prompt,
                width: this.deps.width,
                height: this.deps.height,
                onProgress: p => this.emitProgress(sessionId, picture, stageProgress(`Painting "${caption}"`, 0, 1, p)),
            });
            if (this.closed || !this.deps.store.getSession(sessionId)) {
                resolveOutcome(null);
                return;
            }
            writeFileSync(join(this.deps.dir, picture.file), png);
            this.lastError = null;
            this.save({ ...picture, status: 'ready' });
            resolveOutcome(null);
        }).catch(err => {
            if (this.closed) {
                resolveOutcome(null);
                return;
            }
            const message = (err as Error).message || 'Image generation failed.';
            this.retryAt = Date.now() + (this.deps.retryMs ?? 60_000);
            this.lastError = message;
            console.warn(`[images] couldn't paint scene "${caption}": ${message}`);
            if (this.deps.store.getSession(sessionId)) this.save({ ...picture, status: 'failed', error: message });
            resolveOutcome(message);
        }).finally(() => {
            this.jobs.delete(job);
            if (this.activeOutcomes.get(toolCallId) === outcomePromise) this.activeOutcomes.delete(toolCallId);
            resolveOutcome(null);
        });
        this.jobs.add(job);

        return { queued: true, caption };
    }

    /**
     * Wait briefly for a queued render to fail right away (e.g. ComfyUI offline or rejected workflow).
     * Returns the error string if it failed within `timeoutMs`, or `null` if it succeeded or is still painting.
     */
    async waitForQuickFailure(
        sessionId: string,
        toolCallId: string,
        timeoutMs = this.deps.fastFailMs ?? DEFAULT_FAST_FAIL_MS,
    ): Promise<string | null> {
        const pending = this.activeOutcomes.get(toolCallId);
        if (!pending) {
            const saved = this.deps.store.listScenePictures(sessionId).find(p => p.toolCallId === toolCallId);
            return saved?.status === 'failed' ? (saved.error ?? 'Image generation failed.') : null;
        }
        if (timeoutMs <= 0) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), timeoutMs);
        });
        try {
            return await Promise.race([pending, timeout]);
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    async idle(): Promise<void> { await Promise.all(this.jobs); }
    close(): void { this.closed = true; }

    private emitProgress(sessionId: string, picture: SavedScenePicture, progress: PictureProgress): void {
        if (this.closed || !this.deps.store.getSession(sessionId)) return;
        this.liveProgress.set(picture.toolCallId, progress);
        this.deps.onUpdate(sessionId, this.view(picture));
    }

    private view(p: SavedScenePicture): ScenePicture {
        const progress = p.status === 'pending' ? this.liveProgress.get(p.toolCallId) : undefined;
        return {
            toolCallId: p.toolCallId,
            caption: p.caption,
            status: p.status,
            url: p.status === 'ready' ? this.deps.urlFor(p.file) : null,
            ...(p.error ? { error: p.error } : {}),
            ...(progress ? { progress } : {}),
        };
    }

    private save(p: SavedScenePicture): void {
        if (p.status !== 'pending') this.liveProgress.delete(p.toolCallId);
        this.deps.store.saveScenePicture(p);
        this.deps.onUpdate(p.sessionId, this.view(p));
    }
}
