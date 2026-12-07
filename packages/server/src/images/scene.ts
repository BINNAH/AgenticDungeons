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
import { composeContactStrip } from './combat';
import type { ImageProvider } from './comfyui';
import { stageProgress } from './progress';
import type { ImageQueue } from './queue';

export const GENERATE_IMAGE_TOOL_NAME = 'generate_image';

export const GENERATE_IMAGE_RULES = `## Images
- **${GENERATE_IMAGE_TOOL_NAME}**: paint an inline fantasy illustration for the players of any memorable **non-combat** moment — hilarious or chaotic player shenanigans, absurd antics, wild nat-20 triumphs or catastrophic nat-1 fumbles, big story reveals, eerie discoveries, eccentric improvised NPCs, striking items/clues, or dramatic social confrontations. Don't wait to be asked: when something genuinely funny, outrageous, dramatic, or visually iconic happens outside combat (or whenever a player asks to see something), call it (max 1 per turn). Always pass \`characters\` for any party members or known NPCs in the shot so their saved portraits and appearances are matched. Skip active combat highlights and plain routine location arrivals (those are already illustrated automatically). Only depict what is already true and visible right now, after any needed rolls. If it returns a \`[SYSTEM ERROR]\`, follow the System Errors rule — do NOT pretend it worked or is still painting.`;

export const GENERATE_IMAGE_DESCRIPTION =
    'Generate a custom fantasy illustration shown inline in chat for any memorable non-combat moment: hilarious or chaotic player antics, wild nat-20s or nat-1 fumbles, big reveals, striking items/clues, eccentric improvised NPCs, or dramatic scenes — or whenever a player asks to see something. Proactively use for vivid, funny, or iconic moments (max 1 per turn). Pass `characters` for any PCs/NPCs in the frame so their portraits are matched. Do NOT use for combat highlights or routine location arrivals (already illustrated automatically). Only depict what is already true and visible right now, after any needed rolls.';

export const generateImageParameters = Type.Object({
    caption: Type.String({
        description: 'Short punchy player-facing title shown under the picture (3-8 words, e.g. "The Obsidian Key", "The Midnight Well Incident", or "Chaos at the Tavern")',
    }),
    description: Type.String({
        description: 'Concrete visual description of what is visible right now: action, expressions, framing/details, lighting, setting, and mood. Focus on visible details (frame absurd or gross-out comedy as vivid slapstick); avoid text or letters in the artwork.',
    }),
    characters: Type.Optional(Type.Array(Type.String(), {
        description: 'Names of all party members or known NPCs visible in the picture, so their saved portraits, appearances, and gear are matched.',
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
const MAX_PORTRAIT_REFS = 4;

const SCENE_BRIEF_PROMPT = `You are an art director writing a single visual scene prompt for an image generator that paints fantasy tabletop RPG illustrations.

Rewrite the structured scene notes into ONE vivid, concrete painting description (2-4 sentences, one paragraph).

RULES:
- Describe ONLY what is physically visible in the frame: subjects, poses, facial expressions, gestures, props, lighting, camera angle, and surroundings.
- Match the tone of the moment: for hilarious, chaotic, or outrageous shenanigans, emphasize expressive comedy, shocked bystanders, dynamic timing, and PG-13 fantasy slapstick (make the joke unmistakable visually without anything explicit or graphic); for dramatic reveals, lean into moody atmospheric framing; for a lone item, symbol, or clue, use a focused close-up shot.
- Keep every character's described species, creature form, build, features, and clothing strictly faithful (including non-humanoid heroes like animals, monsters, or constructs — never turn them into humans). Only mention weapons or shields if they naturally belong in the scene.
- Turn location notes into pure visible environment (stone, timber, lanterns, weather, props). Omit backstory, rumors, smells, or threats that aren't visibly happening in this moment.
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

function formatGearLabel(raw: string): string {
    return raw.trim().replace(/[-_]+/g, ' ');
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
    const gear = pc.inventory?.equipped;
    const gearParts: string[] = [];
    if (gear?.armor) gearParts.push(`wearing ${formatGearLabel(gear.armor)}`);
    if (gear?.weapon && gear?.shield) gearParts.push(`carrying ${articleFor(formatGearLabel(gear.weapon))} and a shield`);
    else if (gear?.weapon) gearParts.push(`carrying ${articleFor(formatGearLabel(gear.weapon))}`);
    else if (gear?.shield) gearParts.push('carrying a shield');
    const head = look || articleFor(role);
    return gearParts.length ? `${head}, ${gearParts.join(', ')}` : head;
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

function panelPositionLabel(index: number, total: number): string {
    if (total === 2) return index === 0 ? 'left panel' : 'right panel';
    if (total === 3) return index === 0 ? 'left panel' : index === 1 ? 'middle panel' : 'right panel';
    return `panel ${index + 1} of ${total} from the left`;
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
function stripCastNamesFromProse(description: string, cast: readonly ResolvedCastMember[]): { text: string; unmentioned: ResolvedCastMember[] } {
    let text = description.trim();
    const unmentioned: ResolvedCastMember[] = [];
    // Replace longer names first so "Elder Maren" matches before "Maren".
    const ordered = [...cast].sort((a, b) => b.name.length - a.name.length);
    for (const member of ordered) {
        const fullRe = new RegExp(`\\b${escapeRegExp(member.name.trim())}\\b`, 'i');
        if (fullRe.test(text)) {
            let replacedFirst = false;
            text = text.replace(new RegExp(`\\b${escapeRegExp(member.name.trim())}\\b`, 'gi'), () => {
                if (!replacedFirst) {
                    replacedFirst = true;
                    return member.desc;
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

/** Structured art-director notes handed to `writeSceneBrief` before rendering. */
export function buildSceneBriefInput(
    input: ScenePictureInput,
    snapshot: ScenePictureSnapshot,
    ctx: SceneLookupContext = {},
): string {
    const template = snapshot.state.templateId ? getCampaignTemplate(snapshot.state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === snapshot.state.currentLocationId);
    const cast = resolveSceneCast(input, snapshot, ctx);
    const lines = [
        `Moment title: ${input.caption.trim().slice(0, MAX_CAPTION_CHARS)}`,
        `What is happening: ${input.description.trim().slice(0, MAX_DESCRIPTION_CHARS)}`,
    ];
    if (location) {
        lines.push(`Current place (${location.type}): ${location.description.trim()}`);
    }
    if (cast.length) {
        lines.push(`Characters visible (preserve every visual trait faithfully, do not output their names):`);
        for (const member of cast) {
            lines.push(`- ${member.name}: ${member.desc}`);
        }
    }
    return lines.join('\n');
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
    const rawDesc = input.description.trim().slice(0, MAX_DESCRIPTION_CHARS);
    const { text: visualDesc, unmentioned } = stripCastNamesFromProse(rawDesc, cast);

    const parts: string[] = [visualDesc];
    if (unmentioned.length) {
        parts.push(`Also visible in the scene: ${unmentioned.map(c => c.desc).join('; ')}.`);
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

/** Build a multi-reference edit request pairing portrait refs (and optional location ref) with the scene brief. */
export async function buildSceneEdit(
    snap: ResolvedSceneSnapshot,
    brief: string,
    locationPng: Buffer | null,
    composeStrip: (portraits: Buffer[]) => Promise<Buffer | null> = composeContactStrip,
): Promise<SceneEditStep | null> {
    const pictured = snap.cast
        .map(member => ({ member, buf: readExistingFile(member.portraitFile) }))
        .filter((entry): entry is { member: ResolvedCastMember; buf: Buffer } => entry.buf !== null)
        .slice(0, MAX_PORTRAIT_REFS);

    const closeup = isIsolatedCloseup(snap.description, snap.cast.length);
    const useLocation = Boolean(locationPng) && snap.includeLocation && !closeup;

    // Only use edit mode when we have at least one portrait reference, or a location reference for an environment scene.
    if (pictured.length === 0 && !useLocation) return null;

    const images: Buffer[] = [];
    let locationIdx: number | null = null;
    if (useLocation && locationPng) {
        images.push(locationPng);
        locationIdx = images.length;
    }

    const refByName = new Map<string, string>();
    let stripIdx: number | null = null;
    if (pictured.length === 1) {
        images.push(pictured[0].buf);
        refByName.set(pictured[0].member.name, `image ${images.length}`);
    } else if (pictured.length === 2) {
        images.push(pictured[0].buf);
        refByName.set(pictured[0].member.name, `image ${images.length}`);
        images.push(pictured[1].buf);
        refByName.set(pictured[1].member.name, `image ${images.length}`);
    } else if (pictured.length >= 3) {
        // Keep the primary character as its own image and stitch supporting portraits into a contact strip.
        images.push(pictured[0].buf);
        refByName.set(pictured[0].member.name, `image ${images.length}`);
        const extras = pictured.slice(1);
        const strip = await composeStrip(extras.map(e => e.buf));
        if (strip) {
            images.push(strip);
            stripIdx = images.length;
            extras.forEach((entry, i) => {
                refByName.set(entry.member.name, `${panelPositionLabel(i, extras.length)} of image ${stripIdx}`);
            });
        } else {
            for (const entry of extras.slice(0, 2)) {
                images.push(entry.buf);
                refByName.set(entry.member.name, `image ${images.length}`);
            }
        }
    }

    const settingPrefix = locationIdx
        ? `Expressive fantasy tabletop RPG illustration set in the environment and painterly style of image ${locationIdx}, preserving its architecture, terrain, and lighting.`
        : 'Expressive fantasy tabletop RPG illustration, detailed digital painting, cinematic lighting, rich color, wide composition.';

    const castClauses = snap.cast.map(member => {
        const ref = refByName.get(member.name);
        return ref ? `${member.desc} (strictly matching ${ref})` : member.desc;
    });
    const castLine = castClauses.length
        ? `Characters in the scene${stripIdx ? ` (supporting character references arranged left-to-right in image ${stripIdx})` : ''}: ${castClauses.join('; ')}.`
        : '';

    const refRule = pictured.length > 0
        ? 'Keep every pictured character strictly faithful to their reference portrait in natural, expressive poses suited to the action.'
        : 'Keep the composition cohesive with the setting and lighting.';

    const prompt = [
        settingPrefix,
        brief.trim(),
        castLine,
        `${refRule} No text, letters, numbers, captions, watermark, border, or graphic gore.`,
    ].filter(Boolean).join(' ');

    return { prompt, images };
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
    /** Optional horizontal strip composer for 3+ character portraits (defaults to sharp when available). */
    composeStrip?(portraits: Buffer[]): Promise<Buffer | null>;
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
        const draftNotes = shouldRewrite ? buildSceneBriefInput(cleanInput, snapshot, lookupCtx) : null;

        const job = this.paintJob(sessionId, picture, resolvedSnap, fallbackPrompt, draftNotes, resolveOutcome)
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
        resolveOutcome: (error: string | null) => void,
    ): Promise<void> {
        let brief = snap.prewrittenBrief
            ? snap.description
            : stripCastNamesFromProse(snap.description, snap.cast).text;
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
                const png = await this.renderImage(sessionId, picture, images, snap, brief, prompt);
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
    ): Promise<Buffer> {
        const { width, height } = this.deps;
        if (images.supportsEdit) {
            const locationPng = readExistingFile(this.deps.locationFileFor?.(snap.locationState));
            const edit = await buildSceneEdit(
                snap,
                brief,
                locationPng,
                this.deps.composeStrip ?? composeContactStrip,
            );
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
