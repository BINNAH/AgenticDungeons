/**
 * Pictures of the adventure's locations: one establishing shot per place,
 * painted from the template's description. A place looks the same in every
 * campaign, so a picture is made once and reused.
 *
 * Descriptions are written to be read aloud, so they carry mood and history
 * ("goblin raids have everyone on edge") that an image model paints
 * literally (goblins in the village square). When a model is available, it
 * first rewrites the description as only what's visible right now.
 *
 * The file name is a hash of the location's description and the style, so
 * editing either paints it again, and the file can be cached forever.
 *
 * The table asks for the party's location and the places they can go next, so
 * a picture is usually ready by the time they arrive. Pictures are only sent
 * to players for places they have been (see describeScene), so painting ahead
 * spoils nothing.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCampaignTemplate, type CampaignLocation } from '@agentic-dungeons/engine';
import { assistantText, completeWith, type LlmBinding } from '../llm';
import type { ImageProvider } from './comfyui';
import type { ImageHooks } from './service';
import { ImageQueue } from './queue';

type Place = Pick<CampaignLocation, 'name' | 'type' | 'description'>;

const LIGHT: Record<CampaignLocation['type'], string> = {
    town: 'soft daylight, lived-in details, smoke from chimneys',
    wilderness: 'natural light filtering through the landscape, sense of depth and distance',
    dungeon: 'dim torchlight and deep shadows, damp stone, oppressive atmosphere',
    building: 'warm interior lighting, furniture and clutter that tell a story',
};

const STYLE = 'fantasy environment concept art, detailed digital painting, cinematic wide-angle composition, '
    + 'atmospheric perspective, rich color, the place itself is the subject, no text, no watermark, no border';

const BRIEF_PROMPT = `You write prompts for an image model that paints establishing shots of places in a fantasy roleplaying game.

Rewrite the location description as what a painter would show: only what is visible in this place right now.

RULES:
- Mood, history, and threats become visible details: lighting, weather, posture, boarded windows. "Goblin raids have everyone on edge" becomes "villagers glance warily toward the treeline", never goblins in the picture.
- Put creatures or people in the picture only if the description says they are there now.
- No character names: "Brin's forge" becomes "a blacksmith's forge".
- Concrete visual language, not story. 2-4 sentences, one paragraph.
- Output ONLY the paragraph. No preamble or labels.`;

/** What a painter should show of a place: the description with its mood turned into visible details. */
export async function writeLocationBrief(llm: LlmBinding, place: Place): Promise<string> {
    const model = { ...llm.getModel(), reasoning: false };
    const result = await completeWith(
        llm,
        model,
        {
            systemPrompt: BRIEF_PROMPT,
            messages: [{ role: 'user', content: `${place.name} (${place.type})\n\n${place.description}`, timestamp: Date.now() }],
        },
        // Plenty of room for models that think first even when asked not to; the brief itself is ~100 tokens.
        { maxTokens: 4000 },
    );
    const text = assistantText(result.content);
    if (!text) throw new Error(`the model wrote no description (${result.errorMessage ?? `stopped: ${result.stopReason}`})`);
    return text;
}

/** The image prompt for a place: the painter's brief when there is one, else the description as written. */
export function locationPrompt(place: Place, brief?: string): string {
    return [
        `An establishing shot of a ${place.type} in a fantasy world`,
        (brief ?? place.description).trim(),
        LIGHT[place.type] ?? '',
        STYLE,
    ].filter(Boolean).join('. ');
}

export interface LocationPicturesDeps {
    images: ImageProvider;
    /** Rewrites descriptions into what to paint. Without one, descriptions are painted as written. */
    llm?: LlmBinding | null;
    hooks?: ImageHooks;
    queue?: ImageQueue;
    /** Folder the PNGs are written to. */
    dir: string;
    width: number;
    height: number;
    /** The link clients load a picture file from. */
    urlFor(file: string): string;
    /** A picture finished. */
    onReady(templateId: string, locationId: string, url: string): void;
    /** After a failure, how long to wait before trying again. Default one minute. */
    retryMs?: number;
}

interface Job {
    templateId: string;
    locationId: string;
    place: Place;
    file: string;
}

export class LocationPictures {
    private readonly queue: Job[] = [];
    private readonly pending = new Set<string>();
    private draining = false;
    private retryAt = 0;

    constructor(private readonly deps: LocationPicturesDeps) {
        mkdirSync(deps.dir, { recursive: true });
    }

    /** The picture of a location, or null when it isn't painted (yet). Safe to pass around unbound. */
    readonly url = (templateId: string, locationId: string): string | null => {
        const job = this.job(templateId, locationId);
        return job && existsSync(join(this.deps.dir, job.file)) ? this.deps.urlFor(job.file) : null;
    };

    /** Absolute path to the cached location PNG on disk, or null if not painted yet. */
    filePath(templateId: string, locationId: string): string | null {
        const job = this.job(templateId, locationId);
        if (!job) return null;
        const full = join(this.deps.dir, job.file);
        return existsSync(full) ? full : null;
    }

    /**
     * Paint the locations that have no picture yet, in the order given: the
     * party's location first (it goes to the front of the line), then where
     * they can go next.
     */
    prefetch(templateId: string, locationIds: string[]): void {
        if (Date.now() < this.retryAt) return;
        locationIds.forEach((locationId, i) => {
            const job = this.job(templateId, locationId);
            if (!job || existsSync(join(this.deps.dir, job.file))) return;
            if (this.pending.has(job.file)) {
                // Already waiting: the party's location jumps the line.
                const at = this.queue.findIndex(j => j.file === job.file);
                if (i === 0 && at > 0) this.queue.unshift(...this.queue.splice(at, 1));
                return;
            }
            this.pending.add(job.file);
            if (i === 0) this.queue.unshift(job);
            else this.queue.push(job);
        });
        void this.drain();
    }

    /** Resolves once nothing is queued or being painted (for tests). */
    async idle(): Promise<void> {
        while (this.draining || this.queue.length) await new Promise(r => setTimeout(r, 10));
    }

    private job(templateId: string, locationId: string): Job | null {
        const location = getCampaignTemplate(templateId)?.locations.find(l => l.id === locationId);
        if (!location) return null;
        const place = { name: location.name, type: location.type, description: location.description };
        const hash = createHash('sha256').update(`${templateId}\n${locationId}\n${locationPrompt(place)}`).digest('hex').slice(0, 20);
        return { templateId, locationId, place, file: `location-${hash}.png` };
    }

    /** The prompt to paint: rewritten by the model when there is one (falling back to the description as written). */
    private async promptFor(job: Job): Promise<string> {
        const { llm } = this.deps;
        if (!llm) return locationPrompt(job.place);
        try {
            return locationPrompt(job.place, await writeLocationBrief(llm, job.place));
        } catch (err) {
            console.warn(`[images] painting "${job.place.name}" from its description as written (${(err as Error).message})`);
            return locationPrompt(job.place);
        }
    }

    private async drain(): Promise<void> {
        if (this.draining || !this.queue.length) return;
        this.draining = true;
        const { images, hooks, dir, width, height } = this.deps;
        let job: Job | undefined;
        try {
            await (this.deps.queue ?? new ImageQueue(images, hooks)).run(async provider => {
                while ((job = this.queue.shift())) {
                    const png = await provider.generate({ prompt: await this.promptFor(job), width, height });
                    writeFileSync(join(dir, job.file), png);
                    this.pending.delete(job.file);
                    this.deps.onReady(job.templateId, job.locationId, this.deps.urlFor(job.file));
                }
            });
        } catch (err) {
            // The rest would likely fail the same way (ComfyUI down, workflow broken): stop for now.
            console.warn(`[images] couldn't paint ${job ? `"${job.place.name}"` : 'locations'}: ${(err as Error).message}`);
            this.retryAt = Date.now() + (this.deps.retryMs ?? 60_000);
            this.pending.clear();
            this.queue.length = 0;
        } finally {
            this.draining = false;
        }
        // Something was asked for while the last picture was finishing up.
        if (this.queue.length) void this.drain();
    }
}
