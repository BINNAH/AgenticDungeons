/**
 * Custom & automatically captured scene illustrations: fantasy paintings queued
 * asynchronously via `generate_image` or the non-combat moment director so the
 * DM can keep narrating while the image backend renders.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Type } from '@mariozechner/pi-ai';
import { getCampaignTemplate, resolveCampaignAsset, type CampaignCharacter, type CampaignLocation, type GameState } from '@agentic-dungeons/engine';
import { assistantText, completeWith, type LlmBinding } from '../llm';
import type { PictureProgress, ScenePicture } from '../protocol';
import type { SavedScenePicture, SessionStore } from '../store';
import type { ImageProvider } from './comfyui';
import { stageProgress } from './progress';
import type { ImageQueue } from './queue';

export const GENERATE_IMAGE_TOOL_NAME = 'generate_image';

export const GENERATE_IMAGE_RULES = `## Images
- **${GENERATE_IMAGE_TOOL_NAME}**: paint an inline fantasy illustration for the players of any memorable **non-combat** moment — hilarious or chaotic player shenanigans, absurd antics, wild nat-20 triumphs or catastrophic nat-1 fumbles, big story reveals, eerie discoveries, eccentric improvised NPCs, striking items/clues, or dramatic social confrontations. Don't wait to be asked: when something genuinely funny, outrageous, dramatic, or visually iconic happens outside combat (or whenever a player asks to see something), call it (max 1 per turn). Pass \`characters\` with only the 1-3 key party members or known NPCs driving the moment (most central subject first) so their saved portraits are matched without crowding the frame. Skip active combat highlights and plain routine location arrivals (those are already illustrated automatically). Only depict what is already true and visible right now, after any needed rolls. If it returns a \`[SYSTEM ERROR]\`, follow the System Errors rule — do NOT pretend it worked or is still painting.`;

export const GENERATE_IMAGE_DESCRIPTION =
    'Generate a custom fantasy illustration shown inline in chat for any memorable non-combat moment: hilarious or chaotic player antics, wild nat-20s or nat-1 fumbles, big reveals, striking items/clues, eccentric improvised NPCs, or dramatic scenes — or whenever a player asks to see something. Proactively use for vivid, funny, or iconic moments (max 1 per turn). Pass `characters` with only the 1-3 key PCs/NPCs driving the moment (most central first) so their portraits are matched cleanly. Do NOT use for combat highlights or routine location arrivals (already illustrated automatically). Only depict what is already true and visible right now, after any needed rolls.';

export const generateImageParameters = Type.Object({
    caption: Type.String({
        description: 'Short punchy player-facing title shown under the picture (3-8 words, e.g. "The Obsidian Key", "The Midnight Well Incident", or "Chaos at the Tavern")',
    }),
    description: Type.String({
        description: 'Concrete visual description of what is visible right now: shot framing (e.g. medium shot centered on a stone well), focal action and props, expressions, relative scale, lighting, and setting. Spotlight 1-3 key characters (frame absurd or gross-out comedy as vivid slapstick); avoid text or letters in the artwork.',
    }),
    characters: Type.Optional(Type.Array(Type.String(), {
        description: 'Names of the 1-3 key party members or known NPCs driving the moment (most central subject first), so their saved portraits and appearances are matched cleanly without crowding the shot.',
    })),
});

export interface ScenePictureInput {
    caption: string;
    description: string;
    characters?: string[];
}

export interface ScenePictureRequestOptions {
    /** Assistant message index this picture attaches to when captured automatically. */
    messageIndex?: number;
    /** True when captured automatically by the non-combat moment director. */
    auto?: boolean;
    /** Whether the current location image can serve as setting reference (default true unless isolated close-up). */
    includeLocation?: boolean;
    /** True when `input.description` is already a clean name-free art-director brief. */
    prewrittenBrief?: boolean;
}

export interface ScenePictureSnapshot {
    state: GameState;
    party: CampaignCharacter[];
    /** Optional campaign ID for looking up custom NPC portrait overrides. */
    campaignId?: string;
}

export type ScenePictureRequestResult =
    | { queued: true; caption: string }
    | { queued: false; reason: string; systemError?: boolean };

const MAX_CAPTION_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 1000;
const MAX_QUEUED_JOBS = 8;
const MAX_SCENE_CAST = 3;

const SCENE_BRIEF_PROMPT = `You are an art director writing a single visual scene prompt for an image generator that paints fantasy tabletop RPG illustrations.

Rewrite the structured scene notes into ONE tight, vivid painting description (2-4 sentences, 60-110 words, one paragraph).

RULES:
- Open with explicit camera framing and the main focal prop or action (e.g. "Medium three-quarter shot centered on a mossy stone village well..." or "Tight close-up of..."), never a distant wide landscape unless the moment is purely scenic.
- Keep the composition uncluttered: spotlight only the 1-3 featured characters listed, placing their poses, expressions, and interaction clearly in the foreground/midground. Compress any extra onlookers into at most 2-3 small background bystanders.
- Ground relative scale explicitly when non-humanoid or whimsical characters appear (e.g. "human-sized", "waist-high stone well") so nobody balloons out of proportion. Keep every character's species, creature form, build, features, and clothing faithful — never humanize non-humanoids, and only mention weapons or shields if actively used in this moment.
- When a character or place includes a tag like "[reference: image 1]", refer to it inline ONCE using that exact tag (e.g. "the grinning brown creature from image 1") and integrate every referenced figure into the same unified painterly lighting and brushwork as the rest of the scene.
- Match the tone of the moment: for hilarious, chaotic, or outrageous shenanigans, emphasize expressive comedy, stunned reactions, dropped props, dynamic timing, and PG-13 fantasy slapstick (make the joke unmistakable visually without anything explicit or graphic); for dramatic reveals, lean into moody atmospheric framing; for a lone item, symbol, or clue, use a focused close-up shot.
- Turn location notes into concrete background cues (timber cottages, cobblestones, warm afternoon light) that frame the action without overpowering it. Omit backstory, rumors, smells, or threats that aren't visibly happening in this moment.
- NEVER include character names, proper place names, game terms, captions, or negative "do not" phrasing.
- Output ONLY the paragraph. No preamble, labels, or bullet points.`;

interface ResolvedCastMember {
    name: string;
    desc: string;
    portraitFile: string | null;
}

interface SceneLookupContext {
    portraitDir?: string;
    store?: SessionStore;
    campaignId?: string;
}

interface ResolvedSceneSnapshot {
    location: CampaignLocation | null;
    locationState: GameState;
    cast: ResolvedCastMember[];
    description: string;
    caption: string;
    includeLocation: boolean;
    prewrittenBrief: boolean;
}

function escapeRegExp(raw: string): string {
    return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function articleFor(phrase: string): string {
    return /^[aeiou]/i.test(phrase.trim()) ? `an ${phrase}` : `a ${phrase}`;
}

function trimAtWord(text: string, max: number): string {
    const trimmed = text.trim();
    if (trimmed.length <= max) return trimmed;
    const cut = trimmed.slice(0, max);
    const sentenceEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    if (sentenceEnd >= max * 0.4) return cut.slice(0, sentenceEnd + 1).trim();
    const lastSpace = cut.lastIndexOf(' ');
    return (lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-—\s]+$/, '');
}

function compactPcAppearance(pc: CampaignCharacter): string {
    const expanded = pc.appearance_expanded?.trim();
    if (expanded) {
        const firstSentence = expanded.match(/^[^.!?]+[.!?]?/)?.[0]?.trim() ?? expanded;
        return trimAtWord(firstSentence, 240);
    }
    const raw = pc.appearance?.trim();
    return raw ? trimAtWord(raw, 240) : '';
}

function describePcVisual(pc: CampaignCharacter): string {
    const look = compactPcAppearance(pc);
    const role = [pc.gender, pc.race, pc.class].filter(Boolean).join(' ').trim().toLowerCase() || 'adventurer';
    return look || articleFor(role);
}

function readExistingFile(path: string | null | undefined): Buffer | null {
    if (!path || !existsSync(path)) return null;
    try {
        return readFileSync(path);
    } catch {
        return null;
    }
}

function resolvePcPortraitFile(pc: CampaignCharacter, portraitDir?: string): string | null {
    if (!pc.portrait || !portraitDir) return null;
    const full = join(portraitDir, basename(pc.portrait));
    return existsSync(full) ? full : null;
}

function resolveNpcPortraitFile(
    npc: { id: string; portrait?: string },
    templateId: string,
    ctx: SceneLookupContext,
): string | null {
    if (ctx.store && ctx.campaignId && ctx.portraitDir) {
        const custom = ctx.store.listPortraits(`campaign:${ctx.campaignId}:npc:${npc.id}`).find(p => p.variant_key === 'main');
        if (custom?.file_path) {
            const customPath = join(ctx.portraitDir, basename(custom.file_path));
            if (existsSync(customPath)) return customPath;
        }
    }
    if (npc.portrait) {
        const bundled = resolveCampaignAsset(templateId, npc.portrait);
        if (bundled && existsSync(bundled)) return bundled;
    }
    return null;
}

function matchByNameOrToken<T extends { name: string }>(needle: string, items: readonly T[]): T | undefined {
    const exact = items.find(i => i.name.trim().toLowerCase() === needle);
    if (exact) return exact;
    if (needle.length < 3) return undefined;
    const tokenMatches = items.filter(i => {
        const tokens = i.name.trim().toLowerCase().split(/\s+/);
        return tokens.includes(needle);
    });
    return tokenMatches.length === 1 ? tokenMatches[0] : undefined;
}

function mentionsName(text: string, name: string): boolean {
    const clean = name.trim();
    if (clean.length < 2) return false;
    return new RegExp(`\\b${escapeRegExp(clean)}\\b`, 'i').test(text);
}

/** Match explicitly listed characters plus any party members / campaign NPCs named in the description. */
function resolveSceneCast(
    input: ScenePictureInput,
    snapshot: ScenePictureSnapshot,
    ctx: SceneLookupContext = {},
): ResolvedCastMember[] {
    const template = snapshot.state.templateId ? getCampaignTemplate(snapshot.state.templateId) : undefined;
    const campaignId = ctx.campaignId ?? snapshot.campaignId;
    const lookupCtx: SceneLookupContext = { ...ctx, campaignId };
    const seenIds = new Set<string>();
    const cast: ResolvedCastMember[] = [];

    const addPc = (pc: CampaignCharacter) => {
        const key = `pc:${pc.id}`;
        if (seenIds.has(key)) return;
        seenIds.add(key);
        cast.push({
            name: pc.name,
            desc: describePcVisual(pc),
            portraitFile: resolvePcPortraitFile(pc, lookupCtx.portraitDir),
        });
    };

    const addNpc = (npc: { id: string; name: string; description: string; portrait?: string }) => {
        const key = `npc:${npc.id}`;
        if (seenIds.has(key)) return;
        seenIds.add(key);
        const override = lookupCtx.store && lookupCtx.campaignId
            ? lookupCtx.store.getCampaignPortraitSettings(lookupCtx.campaignId, `npc:${npc.id}`)?.appearance?.trim()
            : undefined;
        cast.push({
            name: npc.name,
            desc: trimAtWord(override || npc.description, 240),
            portraitFile: template ? resolveNpcPortraitFile(npc, template.id, lookupCtx) : null,
        });
    };

    const customNpcs = lookupCtx.store && lookupCtx.campaignId
        ? lookupCtx.store.listCustomCampaignPortraits(lookupCtx.campaignId).filter(c => c.enabled)
        : [];

    const addCustomNpc = (entry: { subject: string; name: string; appearance: string }) => {
        if (seenIds.has(entry.subject)) return;
        seenIds.add(entry.subject);
        let portraitFile: string | null = null;
        if (lookupCtx.store && lookupCtx.campaignId && lookupCtx.portraitDir) {
            const saved = lookupCtx.store.listPortraits(`campaign:${lookupCtx.campaignId}:${entry.subject}`).find(p => p.variant_key === 'main');
            if (saved?.file_path) {
                const candidate = join(lookupCtx.portraitDir, basename(saved.file_path));
                if (existsSync(candidate)) portraitFile = candidate;
            }
        }
        cast.push({
            name: entry.name,
            desc: trimAtWord(entry.appearance, 240),
            portraitFile,
        });
    };

    for (const rawName of input.characters ?? []) {
        const needle = rawName.trim().toLowerCase();
        if (!needle) continue;
        const pc = matchByNameOrToken(needle, snapshot.party);
        if (pc) { addPc(pc); continue; }
        const npc = template ? matchByNameOrToken(needle, template.npcs) : undefined;
        if (npc) { addNpc(npc); continue; }
        const custom = matchByNameOrToken(needle, customNpcs);
        if (custom) addCustomNpc(custom);
    }

    // Also pick up any party member, template NPC, or improvised NPC mentioned by full name in the description.
    const desc = input.description ?? '';
    for (const pc of snapshot.party) {
        if (mentionsName(desc, pc.name)) addPc(pc);
    }
    for (const npc of template?.npcs ?? []) {
        if (mentionsName(desc, npc.name)) addNpc(npc);
    }
    for (const custom of customNpcs) {
        if (mentionsName(desc, custom.name)) addCustomNpc(custom);
    }

    return cast;
}

/** Replace known character names in prose with visual references so literal names don't leak into diffusion prompts. */
function stripCastNamesFromProse(
    description: string,
    cast: readonly ResolvedCastMember[],
    refByName?: ReadonlyMap<string, string>,
): { text: string; unmentioned: ResolvedCastMember[] } {
    let text = description.trim();
    const unmentioned: ResolvedCastMember[] = [];
    // Replace longer names first so "Elder Maren" matches before "Maren".
    const ordered = [...cast].sort((a, b) => b.name.length - a.name.length);
    for (const member of ordered) {
        const fullRe = new RegExp(`\\b${escapeRegExp(member.name.trim())}\\b`, 'i');
        if (fullRe.test(text)) {
            let replacedFirst = false;
            const ref = refByName?.get(member.name);
            text = text.replace(new RegExp(`\\b${escapeRegExp(member.name.trim())}\\b`, 'gi'), () => {
                if (!replacedFirst) {
                    replacedFirst = true;
                    return ref ? `${member.desc} (${ref})` : member.desc;
                }
                return 'the figure';
            });
        } else {
            unmentioned.push(member);
        }
    }
    return { text, unmentioned };
}

const CLOSEUP_HINT = /\b(close[- ]?up|macro|resting on|lying on|carved into|engraved|etched|parchment|scroll|letter|seal|emblem|sigil|amulet|medallion|ring|key|coin|dagger|relic|artifact)\b/i;

function isIsolatedCloseup(description: string, castCount: number): boolean {
    return castCount === 0 && CLOSEUP_HINT.test(description);
}

export interface SceneEditRefs {
    images: Buffer[];
    locationIdx: number | null;
    pictured: Array<{ member: ResolvedCastMember; ref: string }>;
    refByName: Map<string, string>;
}

/**
 * Resolve reference images for native multi-reference editing:
 * - Character-focused scenes get up to 3 individual portrait refs (`image 1`..`image 3`) and NO wide
 *   location canvas, so edit models can frame a tight medium shot instead of pixel-copying a distant establishing shot.
 * - Environment-only scenes (no pictured characters, not an isolated close-up) use the location PNG as `image 1`.
 */
export function resolveSceneEditRefs(
    snap: Pick<ResolvedSceneSnapshot, 'cast' | 'description' | 'includeLocation'>,
    locationPng: Buffer | null,
): SceneEditRefs | null {
    const featured = snap.cast.slice(0, MAX_SCENE_CAST);
    const picturedEntries = featured
        .map(member => ({ member, buf: readExistingFile(member.portraitFile) }))
        .filter((entry): entry is { member: ResolvedCastMember; buf: Buffer } => entry.buf !== null);

    const closeup = isIsolatedCloseup(snap.description, snap.cast.length);
    const useLocation = picturedEntries.length === 0 && Boolean(locationPng) && snap.includeLocation && !closeup;

    if (picturedEntries.length === 0 && !useLocation) return null;

    const images: Buffer[] = [];
    let locationIdx: number | null = null;
    if (useLocation && locationPng) {
        images.push(locationPng);
        locationIdx = images.length;
    }

    const pictured: Array<{ member: ResolvedCastMember; ref: string }> = [];
    const refByName = new Map<string, string>();
    for (const entry of picturedEntries) {
        images.push(entry.buf);
        const ref = `image ${images.length}`;
        pictured.push({ member: entry.member, ref });
        refByName.set(entry.member.name, ref);
    }

    return { images, locationIdx, pictured, refByName };
}

function buildSceneBriefInputFromParts(
    caption: string,
    description: string,
    location: CampaignLocation | null | undefined,
    cast: readonly ResolvedCastMember[],
    editRefs?: Pick<SceneEditRefs, 'refByName' | 'locationIdx'> | null,
): string {
    const featured = cast.slice(0, MAX_SCENE_CAST);
    const lines = [
        `Moment title: ${caption.trim().slice(0, MAX_CAPTION_CHARS)}`,
        `What is happening: ${description.trim().slice(0, MAX_DESCRIPTION_CHARS)}`,
    ];
    if (location) {
        const locTag = editRefs?.locationIdx ? ` [reference: image ${editRefs.locationIdx}]` : '';
        lines.push(`Current place (${location.type})${locTag}: ${location.description.trim()}`);
    }
    if (featured.length) {
        lines.push(`Featured characters (spotlight these 1-${MAX_SCENE_CAST} visually, do not output their names):`);
        for (const member of featured) {
            const ref = editRefs?.refByName.get(member.name);
            lines.push(`- ${member.name}: ${ref ? `[reference: ${ref}] ` : ''}${member.desc}`);
        }
    }
    return lines.join('\n');
}

/** Structured art-director notes handed to `writeSceneBrief` before rendering. */
export function buildSceneBriefInput(
    input: ScenePictureInput,
    snapshot: ScenePictureSnapshot,
    ctx: SceneLookupContext = {},
    editRefs?: Pick<SceneEditRefs, 'refByName' | 'locationIdx'> | null,
): string {
    const template = snapshot.state.templateId ? getCampaignTemplate(snapshot.state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === snapshot.state.currentLocationId);
    const cast = resolveSceneCast(input, snapshot, ctx);
    return buildSceneBriefInputFromParts(input.caption, input.description, location, cast, editRefs);
}

/** Rewrite structured scene notes into a single name-free visual painting paragraph. */
export async function writeSceneBrief(llm: LlmBinding, draftNotes: string): Promise<string> {
    const model = { ...llm.getModel(), reasoning: false };
    const result = await completeWith(
        llm,
        model,
        {
            systemPrompt: SCENE_BRIEF_PROMPT,
            messages: [{ role: 'user', content: draftNotes, timestamp: Date.now() }],
        },
        { maxTokens: 4000 },
    );
    const text = assistantText(result.content).trim();
    if (!text) throw new Error(`the model wrote no scene brief (${result.errorMessage ?? `stopped: ${result.stopReason}`})`);
    return text;
}

/** Wrap a finished visual brief with consistent painterly fantasy style framing. */
export function scenePromptFromBrief(brief: string, opts: { closeup?: boolean } = {}): string {
    const framing = opts.closeup
        ? 'Detailed fantasy tabletop illustration, painterly digital art, focused composition, rich color and texture, expressive lighting.'
        : 'Expressive fantasy tabletop illustration, detailed digital painting, cinematic lighting, rich color, wide composition.';
    return `${framing} ${brief.trim()} No text, letters, numbers, captions, watermark, border, or graphic gore.`;
}

/** Build a clean text-to-image diffusion prompt directly from the DM's visual brief plus saved appearances (no LLM needed). */
export function scenePrompt(input: ScenePictureInput, snapshot: ScenePictureSnapshot, ctx: SceneLookupContext = {}): string {
    const template = snapshot.state.templateId ? getCampaignTemplate(snapshot.state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === snapshot.state.currentLocationId);
    const cast = resolveSceneCast(input, snapshot, ctx);
    const featuredNames = new Set(cast.slice(0, MAX_SCENE_CAST).map(c => c.name));
    const rawDesc = input.description.trim().slice(0, MAX_DESCRIPTION_CHARS);
    const { text: visualDesc, unmentioned } = stripCastNamesFromProse(rawDesc, cast);
    const featuredUnmentioned = unmentioned.filter(c => featuredNames.has(c.name));

    const parts: string[] = [visualDesc];
    if (featuredUnmentioned.length) {
        parts.push(`Also visible in the scene: ${featuredUnmentioned.map(c => c.desc).join('; ')}.`);
    }
    if (location && !isIsolatedCloseup(rawDesc, cast.length)) {
        const settingSnippet = trimAtWord(location.description, 220);
        parts.push(settingSnippet ? `Set in a fantasy ${location.type}: ${settingSnippet}.` : `Set in a fantasy ${location.type}.`);
    }
    return scenePromptFromBrief(parts.join(' '), { closeup: isIsolatedCloseup(rawDesc, cast.length) });
}

export interface SceneEditStep {
    prompt: string;
    images: Buffer[];
}

function mentionsImageRef(text: string, ref: string): boolean {
    return new RegExp(`\\b${escapeRegExp(ref)}\\b`, 'i').test(text);
}

/** Build a multi-reference edit request pairing portrait refs (or location ref for scenery beats) with the scene brief. */
export async function buildSceneEdit(
    snap: ResolvedSceneSnapshot,
    brief: string,
    locationPng: Buffer | null,
    preResolvedRefs?: SceneEditRefs | null,
): Promise<SceneEditStep | null> {
    const refs = preResolvedRefs ?? resolveSceneEditRefs(snap, locationPng);
    if (!refs) return null;

    const trimmedBrief = brief.trim();

    if (refs.locationIdx !== null) {
        const settingPrefix = `Expressive fantasy tabletop RPG illustration set in the environment and painterly style of image ${refs.locationIdx}, preserving its architecture, terrain, and lighting.`;
        const prompt = [
            settingPrefix,
            trimmedBrief,
            'Keep the composition cohesive with the setting and lighting. Clean full-bleed illustration.',
        ].filter(Boolean).join(' ');
        return { prompt, images: refs.images };
    }

    const missingBindings = refs.pictured
        .filter(({ ref }) => !mentionsImageRef(trimmedBrief, ref))
        .map(({ member, ref }) => `${ref} is ${member.desc}`);
    const refLine = missingBindings.length
        ? `Character references: ${missingBindings.join('; ')}.`
        : '';

    const prompt = [
        'Expressive fantasy tabletop RPG illustration, detailed digital painting, cohesive cinematic lighting and brushwork.',
        trimmedBrief,
        refLine,
        'Blend every referenced character naturally into the scene with unified painterly lighting, natural proportions, and expressive full-body poses suited to the action. Clean full-bleed illustration.',
    ].filter(Boolean).join(' ');

    return { prompt, images: refs.images };
}

export interface ScenePicturesDeps {
    store: SessionStore;
    queue: ImageQueue;
    /** Optional LLM that turns scene notes into a cohesive name-free visual painting brief. */
    llm?: LlmBinding | null;
    /** Folder containing saved character/NPC portraits ("portraits/<file>"). */
    portraitDir?: string;
    /** Resolves a cached setting PNG (location picture or arena background) on disk for reference editing. */
    locationFileFor?(state: GameState): string | null;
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
        options: ScenePictureRequestOptions = {},
    ): ScenePictureRequestResult {
        const caption = typeof input.caption === 'string' ? input.caption.trim().slice(0, MAX_CAPTION_CHARS) : '';
        const description = typeof input.description === 'string' ? input.description.trim().slice(0, MAX_DESCRIPTION_CHARS) : '';
        if (!caption || !description) {
            return { queued: false, reason: 'Provide both a short "caption" and a concrete visual "description".' };
        }
        const session = this.deps.store.getSession(sessionId);
        if (this.closed || !session) {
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
            ...(options.messageIndex !== undefined ? { messageIndex: options.messageIndex } : {}),
            ...(options.auto ? { auto: true } : {}),
        };
        const shouldRewrite = Boolean(this.deps.llm && !options.prewrittenBrief);
        this.liveProgress.set(toolCallId, {
            status: shouldRewrite ? `Composing "${caption}"…` : `Painting "${caption}"…`,
            stage: 0,
            totalStages: 1,
            percent: 6,
        });
        this.save(picture);

        let resolveOutcome!: (error: string | null) => void;
        const outcomePromise = new Promise<string | null>(resolve => { resolveOutcome = resolve; });
        this.activeOutcomes.set(toolCallId, outcomePromise);

        // Snapshot all mutable state, appearances, and portrait paths now so later edits/movement cannot rewrite this moment.
        const lookupCtx: SceneLookupContext = {
            portraitDir: this.deps.portraitDir,
            store: this.deps.store,
            campaignId: snapshot.campaignId ?? session.campaign_id ?? undefined,
        };
        const cleanInput: ScenePictureInput = { caption, description, characters: input.characters };
        const template = snapshot.state.templateId ? getCampaignTemplate(snapshot.state.templateId) : undefined;
        const location = template?.locations.find(l => l.id === snapshot.state.currentLocationId) ?? null;
        const resolvedSnap: ResolvedSceneSnapshot = {
            location,
            locationState: {
                ...snapshot.state,
                templateId: snapshot.state.templateId,
                currentLocationId: snapshot.state.currentLocationId,
            },
            cast: resolveSceneCast(cleanInput, snapshot, lookupCtx),
            description,
            caption,
            includeLocation: options.includeLocation !== false,
            prewrittenBrief: Boolean(options.prewrittenBrief),
        };
        const fallbackPrompt = options.prewrittenBrief
            ? scenePromptFromBrief(description, { closeup: isIsolatedCloseup(description, resolvedSnap.cast.length) })
            : scenePrompt(cleanInput, snapshot, lookupCtx);
        const editRefs = this.deps.queue.supportsEdit
            ? resolveSceneEditRefs(resolvedSnap, readExistingFile(this.deps.locationFileFor?.(resolvedSnap.locationState)))
            : null;
        const draftNotes = shouldRewrite
            ? buildSceneBriefInputFromParts(caption, description, location, resolvedSnap.cast, editRefs)
            : null;

        const job = this.paintJob(sessionId, picture, resolvedSnap, fallbackPrompt, draftNotes, editRefs, resolveOutcome)
            .finally(() => {
                this.jobs.delete(job);
                if (this.activeOutcomes.get(toolCallId) === outcomePromise) this.activeOutcomes.delete(toolCallId);
                resolveOutcome(null);
            });
        this.jobs.add(job);

        return { queued: true, caption };
    }

    private async paintJob(
        sessionId: string,
        picture: SavedScenePicture,
        snap: ResolvedSceneSnapshot,
        fallbackPrompt: string,
        draftNotes: string | null,
        editRefs: SceneEditRefs | null,
        resolveOutcome: (error: string | null) => void,
    ): Promise<void> {
        let brief = snap.prewrittenBrief
            ? snap.description
            : stripCastNamesFromProse(snap.description, snap.cast, editRefs?.refByName).text;
        let prompt = fallbackPrompt;

        // Rewrite into a clean visual brief BEFORE entering the GPU queue so a shared local LLM finishes first.
        if (this.deps.llm && draftNotes) {
            try {
                brief = await writeSceneBrief(this.deps.llm, draftNotes);
                prompt = scenePromptFromBrief(brief, { closeup: isIsolatedCloseup(snap.description, snap.cast.length) });
            } catch (err) {
                console.warn(`[images] painting scene "${picture.caption}" from direct prompt (${(err as Error).message})`);
            }
        }
        if (this.closed || !this.deps.store.getSession(sessionId)) {
            resolveOutcome(null);
            return;
        }
        try {
            await this.deps.queue.run(async images => {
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
                const png = await this.renderImage(sessionId, picture, images, snap, brief, prompt, editRefs);
                if (!png || this.closed || !this.deps.store.getSession(sessionId)) {
                    resolveOutcome(null);
                    return;
                }
                writeFileSync(join(this.deps.dir, picture.file), png);
                this.lastError = null;
                this.save({ ...picture, status: 'ready' });
                resolveOutcome(null);
            });
        } catch (err) {
            if (this.closed) {
                resolveOutcome(null);
                return;
            }
            const message = (err as Error).message || 'Image generation failed.';
            this.retryAt = Date.now() + (this.deps.retryMs ?? 60_000);
            this.lastError = message;
            console.warn(`[images] couldn't paint scene "${picture.caption}": ${message}`);
            if (this.deps.store.getSession(sessionId)) this.save({ ...picture, status: 'failed', error: message });
            resolveOutcome(message);
        }
    }

    private async renderImage(
        sessionId: string,
        picture: SavedScenePicture,
        images: ImageProvider,
        snap: ResolvedSceneSnapshot,
        brief: string,
        fallbackPrompt: string,
        editRefs: SceneEditRefs | null,
    ): Promise<Buffer> {
        const { width, height } = this.deps;
        if (images.supportsEdit) {
            const locationPng = editRefs ? null : readExistingFile(this.deps.locationFileFor?.(snap.locationState));
            const edit = await buildSceneEdit(snap, brief, locationPng, editRefs);
            if (edit) {
                return images.generate({
                    prompt: edit.prompt,
                    images: edit.images,
                    width,
                    height,
                    onProgress: p => this.emitProgress(sessionId, picture, stageProgress(`Painting "${picture.caption}"`, 0, 1, p)),
                });
            }
        }
        return images.generate({
            prompt: fallbackPrompt,
            width,
            height,
            onProgress: p => this.emitProgress(sessionId, picture, stageProgress(`Painting "${picture.caption}"`, 0, 1, p)),
        });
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
            ...(p.messageIndex !== undefined ? { messageIndex: p.messageIndex } : {}),
            ...(p.auto ? { auto: p.auto } : {}),
            ...(progress ? { progress } : {}),
        };
    }

    private save(p: SavedScenePicture): void {
        if (p.status !== 'pending') this.liveProgress.delete(p.toolCallId);
        this.deps.store.saveScenePicture(p);
        this.deps.onUpdate(p.sessionId, this.view(p));
    }
}
