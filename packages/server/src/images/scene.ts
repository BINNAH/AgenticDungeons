/**
 * DM-requested custom illustrations: wide fantasy paintings queued asynchronously
 * via the `generate_image` tool so the DM can keep narrating while ComfyUI renders.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Type } from '@mariozechner/pi-ai';
import { getCampaignTemplate, type CampaignCharacter, type GameState } from '@agentic-dungeons/engine';
import type { ScenePicture } from '../protocol';
import type { SavedScenePicture, SessionStore } from '../store';
import type { ImageQueue } from './queue';

export const GENERATE_IMAGE_TOOL_NAME = 'generate_image';

export const GENERATE_IMAGE_RULES = `## Images
- **${GENERATE_IMAGE_TOOL_NAME}**: generate a custom fantasy illustration for the players (shown inline in the chat) of anything in the game — an item, clue, symbol, improvised NPC, creature, or dramatic scene. Use sparingly (max 1 per turn) for memorable reveals or when a player asks to see something; skip routine travel and combat highlights (those are already illustrated automatically). Only depict what is already true and visible right now, after any needed rolls.`;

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
    | { queued: false; reason: string };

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
            cast.push([
                pc.name, pc.gender, pc.race, pc.class, pc.appearance_expanded || pc.appearance,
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
}

export class ScenePictures {
    private readonly jobs = new Set<Promise<void>>();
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
            return { queued: false, reason: 'Image generation is temporarily unavailable after a recent error. Describe this moment in words instead.' };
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
        this.save(picture);

        // Snapshot the prompt now so later state or equipment changes cannot rewrite this moment.
        const prompt = scenePrompt({ caption, description, characters: input.characters }, snapshot);
        const job = this.deps.queue.run(async images => {
            if (this.closed || !this.deps.store.getSession(sessionId)) return;
            if (Date.now() < this.retryAt) {
                this.save({ ...picture, status: 'failed', error: this.lastError ?? 'Image generation is temporarily unavailable after a recent error.' });
                return;
            }
            const png = await images.generate({ prompt, width: this.deps.width, height: this.deps.height });
            if (this.closed || !this.deps.store.getSession(sessionId)) return;
            writeFileSync(join(this.deps.dir, picture.file), png);
            this.lastError = null;
            this.save({ ...picture, status: 'ready' });
        }).catch(err => {
            if (this.closed) return;
            const message = (err as Error).message || 'Image generation failed.';
            this.retryAt = Date.now() + (this.deps.retryMs ?? 60_000);
            this.lastError = message;
            console.warn(`[images] couldn't paint scene "${caption}": ${message}`);
            if (this.deps.store.getSession(sessionId)) this.save({ ...picture, status: 'failed', error: message });
        }).finally(() => this.jobs.delete(job));
        this.jobs.add(job);

        return { queued: true, caption };
    }

    async idle(): Promise<void> { await Promise.all(this.jobs); }
    close(): void { this.closed = true; }

    private view(p: SavedScenePicture): ScenePicture {
        return {
            toolCallId: p.toolCallId,
            caption: p.caption,
            status: p.status,
            url: p.status === 'ready' ? this.deps.urlFor(p.file) : null,
            ...(p.error ? { error: p.error } : {}),
        };
    }

    private save(p: SavedScenePicture): void {
        this.deps.store.saveScenePicture(p);
        this.deps.onUpdate(p.sessionId, this.view(p));
    }
}
