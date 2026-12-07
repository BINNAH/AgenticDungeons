/** Campaign-specific narrator, encountered NPC, and AI-improvised character portraits. Cosmetic data never enters the DM's context. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getCampaignTemplate, resolveCampaignAsset } from '@agentic-dungeons/engine';
import { EXPRESSION_VARIANTS, MAIN_VARIANT, expressionEditPrompt } from '../portrait-expressions';
import type { CampaignAssetUrl } from '../scene';
import type { PortraitMode, PortraitServiceDeps } from './service';
import { ImageQueue } from './queue';

export const CUSTOM_NPC_PREFIX = 'custom:';

/** Normalize an improvised character name into a stable per-campaign portrait subject key. */
export function customNpcSubject(name: string): string | null {
    const slug = name
        .trim()
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return slug ? `${CUSTOM_NPC_PREFIX}${slug}` : null;
}

export interface PortraitInfo { key: string; label: string; url: string }
export interface CampaignPortrait {
    subject: string;
    progressId: string;
    name: string;
    appearance: string;
    enabled: boolean;
    generating: boolean;
    portraits: PortraitInfo[];
}

interface Deps extends PortraitServiceDeps {
    portraitUrl(file: string, version: number): string;
    campaignAssetUrl?: CampaignAssetUrl;
}

const DEFAULT_DM_APPEARANCE = 'A mischievous cartoon demon storyteller with crimson skin, two large swept-back curved horns, pointed ears, angular cheekbones, glowing amber eyes, and a sly grin with small ivory fangs. Dark plum robes with antique gold trim, an open spellbook below the face. Head and shoulders, expressive stylized fantasy cartoon illustration, warm ember light against a dark background, devilish and charismatic.';

export class CampaignPortraitService {
    private readonly running = new Set<string>();
    private chain: Promise<void> = Promise.resolve();
    private closed = false;

    constructor(private readonly deps: Deps) {
        mkdirSync(deps.dir, { recursive: true });
    }

    get imagesEnabled(): boolean {
        return Boolean(this.deps.images);
    }

    close(): void {
        this.closed = true;
    }

    private subjects(campaignId: string) {
        const state = this.deps.db.loadGameState(campaignId);
        const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
        const visited = new Set([...(state.visitedLocations ?? []), state.currentLocationId]);
        const knownIds = new Set(template?.locations.filter(l => visited.has(l.id)).flatMap(l => l.npcs ?? []) ?? []);
        const custom = this.deps.store.listCustomCampaignPortraits(campaignId).map(entry => ({
            subject: entry.subject,
            name: entry.name,
            appearance: entry.appearance,
            source: undefined as string | undefined,
            url: undefined as string | undefined,
            bundled: [] as PortraitInfo[],
        }));
        return [
            { subject: 'dm', name: 'Dungeon Master', appearance: DEFAULT_DM_APPEARANCE, source: undefined as string | undefined, url: undefined as string | undefined, bundled: [] as PortraitInfo[] },
            ...(template?.npcs.filter(n => knownIds.has(n.id)).map(n => {
                const source = n.portrait ? resolveCampaignAsset(template.id, n.portrait) ?? undefined : undefined;
                const bundled: PortraitInfo[] = [];
                for (const [key, assetPath] of Object.entries(n.portraits ?? {})) {
                    if (key === 'main' || !resolveCampaignAsset(template.id, assetPath)) continue;
                    const url = this.deps.campaignAssetUrl?.(template.id, assetPath);
                    if (!url) continue;
                    const label = EXPRESSION_VARIANTS.find(v => v.key === key)?.label ?? key;
                    bundled.push({ key, label, url });
                }
                return {
                    subject: `npc:${n.id}`, name: n.name,
                    // Only public role/appearance, never personality, dialogue, secrets, or DM notes.
                    appearance: `Portrait of ${n.name}, ${n.role}. Head and shoulders, detailed painterly fantasy illustration, dark atmospheric background.`,
                    source, url: source && n.portrait ? this.deps.campaignAssetUrl?.(template.id, n.portrait) : undefined,
                    bundled,
                };
            }) ?? []),
            ...custom,
        ];
    }

    private subject(campaignId: string, subject: string) {
        if (!this.deps.db.getCampaign(campaignId)) throw new Error('Campaign not found.');
        const found = this.subjects(campaignId).find(s => s.subject === subject);
        if (!found) throw new Error('Choose the DM or an NPC the party has already encountered.');
        return found;
    }

    private id(campaignId: string, subject: string): string { return `campaign:${campaignId}:${subject}`; }

    list(campaignId: string): CampaignPortrait[] {
        return this.subjects(campaignId).map(subject => {
            const id = this.id(campaignId, subject.subject);
            const settings = this.deps.store.getCampaignPortraitSettings(campaignId, subject.subject);
            const portraits = this.deps.store.listPortraits(id).map(p => ({ key: p.variant_key, label: p.description, url: this.deps.portraitUrl(p.file_path, p.created_at) }));
            const hasCustomMain = portraits.some(p => p.key === 'main');
            if (!hasCustomMain) {
                if (subject.url) portraits.unshift({ key: 'main', label: MAIN_VARIANT.label, url: subject.url });
                const existingKeys = new Set(portraits.map(p => p.key));
                for (const variant of subject.bundled) {
                    if (!existingKeys.has(variant.key)) portraits.push(variant);
                }
            }
            return { subject: subject.subject, progressId: id, name: subject.name, appearance: settings?.appearance ?? subject.appearance,
                enabled: settings?.enabled ?? true, generating: this.running.has(id), portraits };
        });
    }

    update(campaignId: string, subject: string, patch: { appearance?: string; enabled?: boolean }): CampaignPortrait[] {
        this.subject(campaignId, subject);
        const current = this.list(campaignId).find(s => s.subject === subject)!;
        if (current.generating) throw new Error('Wait for this portrait batch to finish before editing the appearance.');
        this.deps.store.setCampaignPortraitSettings(campaignId, subject, {
            appearance: patch.appearance ?? current.appearance, enabled: patch.enabled ?? current.enabled,
        });
        this.changed(campaignId);
        return this.list(campaignId);
    }

    /**
     * Register a newly improvised character and queue their initial portrait in the background.
     * Returns null if image generation is unavailable, the campaign is gone, or a matching subject already exists.
     */
    registerAndPaintCustom(campaignId: string, name: string, appearance: string): CampaignPortrait | null {
        if (this.closed || !this.deps.images || !this.deps.db.getCampaign(campaignId)) return null;
        const cleanName = name.trim().slice(0, 64);
        const cleanAppearance = appearance.trim().slice(0, 4000);
        const subject = customNpcSubject(cleanName);
        if (!cleanName || !cleanAppearance || !subject) return null;

        const existing = this.subjects(campaignId);
        const lower = cleanName.toLowerCase();
        if (existing.some(s => s.subject === subject || s.name.toLowerCase() === lower)) return null;

        this.deps.store.setCampaignPortraitSettings(campaignId, subject, {
            name: cleanName,
            appearance: cleanAppearance,
            enabled: true,
        });
        this.start(campaignId, subject, 'preview');
        return this.list(campaignId).find(p => p.subject === subject) ?? null;
    }

    private changed(campaignId: string): void {
        if (this.closed) return;
        try {
            if (this.deps.db.getCampaign(campaignId)) this.deps.emit({ type: 'campaign_portraits', campaignId, portraits: this.list(campaignId) });
        } catch {
            // DB may already be closing during shutdown.
        }
    }

    start(campaignId: string, subject: string, mode: PortraitMode): void {
        const info = this.subject(campaignId, subject);
        const { images } = this.deps;
        if (!images) throw new Error('Set up image generation in Settings → Providers before painting portraits.');
        const current = this.list(campaignId).find(p => p.subject === subject)!;
        if (current.generating) throw new Error('These portraits are already being generated.');
        if (!current.appearance.trim()) throw new Error('Describe the appearance before generating a portrait.');
        if (mode === 'expressions' && !current.portraits.some(p => p.key === 'main')) throw new Error('Generate a main portrait before adding expressions.');
        const id = current.progressId;
        const variants = mode === 'preview' ? [MAIN_VARIANT] : mode === 'expressions'
            ? EXPRESSION_VARIANTS.filter(v => v.key !== 'hurt') : [MAIN_VARIANT, ...EXPRESSION_VARIANTS.filter(v => v.key !== 'hurt')];
        this.running.add(id);
        this.deps.emit({ type: 'portrait_progress', characterId: id, done: 0, total: variants.length, variant: variants[0].key, status: 'Starting…' });
        this.changed(campaignId);
        this.chain = this.chain.then(() => this.run(campaignId, current, mode, info.source))
            .then(() => { if (!this.closed) this.deps.emit({ type: 'portrait_done', characterId: id }); })
            .catch(err => { if (!this.closed) this.deps.emit({ type: 'portrait_done', characterId: id, error: (err as Error).message }); })
            .finally(() => { this.running.delete(id); this.changed(campaignId); });
    }

    private async run(campaignId: string, current: CampaignPortrait, mode: PortraitMode, source?: string): Promise<void> {
        const { store, images, dir, size, emit } = this.deps;
        const id = current.progressId;
        const isCustom = current.subject.startsWith(CUSTOM_NPC_PREFIX);
        const variants = mode === 'preview' ? [MAIN_VARIANT] : mode === 'expressions'
            ? EXPRESSION_VARIANTS.filter(v => v.key !== 'hurt') : [MAIN_VARIANT, ...EXPRESSION_VARIANTS.filter(v => v.key !== 'hurt')];
        const existing = store.listPortraits(id).find(p => p.variant_key === 'main');
        let reference: Buffer | undefined = mode === 'expressions' && images?.supportsEdit
            ? readFileSync(existing ? join(dir, basename(existing.file_path)) : source!) : undefined;
        const batch = randomUUID();
        await (this.deps.queue ?? new ImageQueue(images!, this.deps.hooks)).run(async provider => {
            for (const [i, variant] of variants.entries()) {
                if (this.closed || !this.deps.db.getCampaign(campaignId)) return;
                const progress = (p: { status?: string; step?: number; totalSteps?: number } = {}) => {
                    if (!this.closed) emit({ type: 'portrait_progress', characterId: id, done: i, total: variants.length, variant: variant.key, ...p });
                };
                progress();
                const prompt = reference && provider.supportsEdit
                    ? expressionEditPrompt(variant.mood)
                    : variant.key === 'main' && isCustom
                        ? `${current.appearance} Single portrait, consistent character design, no text or watermark.`
                        : `${current.appearance} ${variant.mood}. Single portrait, consistent character design, no text or watermark.`;
                const png = await provider.generate({
                    prompt,
                    ...(reference && provider.supportsEdit ? { images: [reference] } : {}),
                    width: size, height: size, onProgress: progress,
                });
                if (this.closed || !this.deps.db.getCampaign(campaignId)) return;
                const file = `portrait-${batch}-${variant.key}.png`;
                writeFileSync(join(dir, file), png);
                if (variant.key === 'main') { reference = png; store.deletePortraits(id); }
                store.upsertPortrait({ character_id: id, variant_key: variant.key, description: variant.label, file_path: `portraits/${file}` });
                this.changed(campaignId);
            }
        });
    }
}
