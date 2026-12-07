/**
 * Portrait generation jobs: one batch at a time, with progress over the
 * WebSocket and optional hooks around each batch (a host that shares one GPU
 * between its LLM and ComfyUI unloads the LLM in `before` and reloads it in
 * `after`).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GameDB } from '@agentic-dungeons/engine';
import type { LlmBinding } from '../llm';
import type { ServerMessage } from '../protocol';
import type { SessionStore } from '../store';
import type { ImageProvider } from './comfyui';
import { EXPRESSION_VARIANTS, MAIN_VARIANT, expandAppearance, pickStyle, portraitPrompt } from './portraits';
import { ImageQueue } from './queue';
import { expressionEditPrompt } from '../portrait-expressions';

export interface ImageHooks {
    before?(): Promise<void>;
    after?(): Promise<void>;
}

export type PortraitMode = 'preview' | 'full' | 'expressions';

export interface PortraitServiceDeps {
    db: GameDB;
    store: SessionStore;
    llm: LlmBinding | null;
    images: ImageProvider | null;
    hooks?: ImageHooks;
    queue?: ImageQueue;
    /** Folder the PNGs are written to; stored paths are "portraits/<file>". */
    dir: string;
    size: number;
    portraitUrl?: (file: string, version: number) => string;
    emit(msg: ServerMessage): void;
}

export class PortraitService {
    private chain: Promise<void> = Promise.resolve();
    private readonly running = new Set<string>();

    constructor(private readonly deps: PortraitServiceDeps) {
        mkdirSync(deps.dir, { recursive: true });
    }

    get enabled(): boolean {
        return !!this.deps.images;
    }

    isRunning(characterId: string): boolean {
        return this.running.has(characterId);
    }

    /**
     * Check a request and queue it. Throws (with a fix-it message) when it
     * can't start; otherwise generation continues in the background.
     */
    start(characterId: string, mode: PortraitMode): void {
        const { db, images } = this.deps;
        if (!images) throw new Error('Image generation is not set up. Set IMAGE_PROVIDER=local-gpu (or COMFYUI_URL) and restart.');
        const character = db.getCharacter(characterId);
        if (!character) throw new Error('Character not found.');
        if (!character.appearance?.trim()) throw new Error(`Describe what ${character.name} looks like first (the appearance field).`);
        if (this.running.has(characterId)) throw new Error(`${character.name}'s portraits are already being generated.`);
        if (mode === 'expressions' && !character.portrait) throw new Error('Generate a main portrait before adding expressions.');

        const variants = mode === 'preview' ? [MAIN_VARIANT] : mode === 'expressions' ? EXPRESSION_VARIANTS : [MAIN_VARIANT, ...EXPRESSION_VARIANTS];
        this.running.add(characterId);
        this.deps.emit({ type: 'portrait_progress', characterId, done: 0, total: variants.length, variant: variants[0].key, status: 'Starting…' });
        this.chain = this.chain
            .then(() => this.run(characterId, mode))
            .catch(err => {
                console.warn(`[portraits] ${character.name}: ${(err as Error).message}`);
                this.deps.emit({ type: 'portrait_done', characterId, error: (err as Error).message });
            })
            .finally(() => this.running.delete(characterId));
    }

    private async run(characterId: string, mode: PortraitMode): Promise<void> {
        const { db, store, llm, images, hooks, dir, size, portraitUrl, emit } = this.deps;
        let character = db.getCharacter(characterId)!;

        const variants = mode === 'preview' ? [MAIN_VARIANT] : mode === 'expressions' ? EXPRESSION_VARIANTS : [MAIN_VARIANT, ...EXPRESSION_VARIANTS];

        // Pin down the full look once (while the LLM is still loaded), so every image in the set is the same character.
        // Re-expand when generating a new base portrait so players can reroll the look; keep it stable for expressions.
        // Fall back to the written description if the model fails, so portraits still paint.
        if (llm && (mode !== 'expressions' || !character.appearance_expanded)) {
            emit({ type: 'portrait_progress', characterId, done: 0, total: variants.length, variant: 'main', status: 'Describing appearance…' });
            try {
                const expanded = await expandAppearance(llm, character);
                character = db.updateCharacter(characterId, { appearance_expanded: expanded }) ?? character;
            } catch (err) {
                console.warn(`[portraits] ${character.name}: painting from written appearance (${(err as Error).message})`);
            }
        }

        const style = pickStyle();
        let reference: Buffer | undefined = mode === 'expressions' && images?.supportsEdit && character.portrait
            ? readFileSync(join(dir, basename(character.portrait))) : undefined;
        const batch = randomUUID();

        await (this.deps.queue ?? new ImageQueue(images!, hooks)).run(async images => {
            for (const [i, variant] of variants.entries()) {
                emit({ type: 'portrait_progress', characterId, done: i, total: variants.length, variant: variant.key });
                const png = await images.generate({
                    prompt: reference && images.supportsEdit ? expressionEditPrompt(variant.mood) : portraitPrompt(character, variant, style),
                    ...(reference && images.supportsEdit ? { images: [reference] } : {}),
                    width: size,
                    height: size,
                    onProgress: p => emit({
                        type: 'portrait_progress',
                        characterId,
                        done: i,
                        total: variants.length,
                        variant: variant.key,
                        status: p.status,
                        step: p.step,
                        totalSteps: p.totalSteps,
                    }),
                });
                const file = `portrait-${characterId}-${batch}-${variant.key}.png`;
                writeFileSync(join(dir, file), png);
                const filePath = `portraits/${file}`;
                // Keep the previous set if generation fails before the replacement is ready.
                if (variant.key === 'main') {
                    reference = png;
                    store.deletePortraits(characterId);
                }
                store.upsertPortrait({ character_id: characterId, variant_key: variant.key, description: variant.label, file_path: filePath });
                if (portraitUrl) {
                    emit({
                        type: 'character_portraits',
                        characterId,
                        portraits: store.listPortraits(characterId).map(p => ({
                            key: p.variant_key,
                            label: p.description,
                            url: portraitUrl(p.file_path, p.created_at),
                        })),
                    });
                }
                if (variant.key === 'main') {
                    const updated = db.updateCharacter(characterId, { portrait: filePath });
                    if (updated) emit({ type: 'character_updated', character: updated });
                }
            }
        });
        emit({ type: 'portrait_progress', characterId, done: variants.length, total: variants.length, variant: 'done' });
        emit({ type: 'portrait_done', characterId });
    }
}
