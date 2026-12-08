/**
 * Voice casting for multi-character narration: maps each speaker name to a
 * distinct TTS voice for the campaign (DM narrator, template NPCs, party PCs,
 * and improvised NPCs).
 *
 * Template NPCs can provide a voice id and/or gender+accent hint so they sound
 * right out of the box on Kokoro and degrade cleanly on other TTS providers.
 * Cast choices are persisted in `GameState.npcVoices` via `db.setNpcVoice` so
 * an NPC keeps the same voice across turns and replays.
 */
import {
    getCampaignTemplate,
    type CampaignNpc,
    type GameDB,
    type NpcVoiceHint,
    type VoiceProfile,
} from '@agentic-dungeons/engine';
import { customNpcSubject } from '../images/campaign-portraits';
import type { SessionStore } from '../store';
import type { TtsProvider, TtsVoice } from './index';
import {
    inferGenderFromAppearance,
    inferSpeakerVoiceTraits,
    voiceMatchesArchetype,
    type VoiceArchetype,
} from './voice-hints';

/** Resolved speaker key for the shared Dungeon Master narrator. */
export const DM_VOICE_KEY = '__dm__';

/** Default baseline delivery prompt for the DM narrator when a provider supports `instructions`. */
export const DEFAULT_DM_STYLE = 'Brisk, engaging conversational tabletop pace';

const STOP_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'at', 'by', 'to']);

/** Clamp a playback speed multiplier to a safe range, defaulting to 1.0. */
export function clampVoiceSpeed(speed: number | undefined | null): number {
    if (typeof speed !== 'number' || !Number.isFinite(speed)) return 1;
    return Math.round(Math.max(0.5, Math.min(2.0, speed)) * 100) / 100;
}

/** Combine a speaker's baseline style prompt with an optional per-line stage direction. */
export function composeVoiceInstructions(style?: string, direction?: string): string | undefined {
    const base = style?.trim() || '';
    const cue = direction?.trim() || '';
    if (base && cue) {
        const sep = /[.!?]$/.test(base) ? ' ' : '. ';
        return `${base}${sep}Delivery: ${cue}.`;
    }
    if (base) return base;
    if (cue) return cue;
    return undefined;
}

/** Cache non-empty voice lists per provider instance so we don't query `/audio/voices` every turn. */
const voiceListCache = new WeakMap<TtsProvider, Promise<TtsVoice[]>>();

async function getVoices(tts: TtsProvider): Promise<TtsVoice[]> {
    let pending = voiceListCache.get(tts);
    if (!pending) {
        pending = tts.listVoices().then(
            list => {
                if (list.length === 0) voiceListCache.delete(tts);
                return list;
            },
            () => {
                voiceListCache.delete(tts);
                return [];
            },
        );
        voiceListCache.set(tts, pending);
    }
    return pending;
}

function stableHash(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function distinctiveWords(name: string): string[] {
    return name
        .toLowerCase()
        .split(/[^a-z0-9']+/)
        .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

/** Match a speaker name (e.g. "Brin", "Brin the Smith", "Maren") to a template NPC. */
export function matchTemplateNpc(speaker: string, npcs: readonly CampaignNpc[]): CampaignNpc | undefined {
    const q = speaker.trim().toLowerCase();
    if (!q) return undefined;
    const exact = npcs.find(n => n.id.toLowerCase() === q || n.name.toLowerCase() === q);
    if (exact) return exact;
    const prefix = npcs.filter(n => n.name.toLowerCase().startsWith(q) || q.startsWith(n.name.toLowerCase()));
    if (prefix.length === 1) return prefix[0];
    // Single-word or shortened name matching one NPC's distinctive word ("Maren" -> "Elder Maren", "Brin" -> "Brin the Smith").
    const qWords = distinctiveWords(q);
    if (qWords.length > 0) {
        const wordMatches = npcs.filter(n => {
            const words = new Set(distinctiveWords(n.name));
            return qWords.every(w => words.has(w));
        });
        if (wordMatches.length === 1) return wordMatches[0];
    }
    return undefined;
}

/** Match a speaker name to a custom improvised NPC portrait entry (exact subject/name, unnumbered base, or unambiguous short name). */
function matchCustomPortrait(
    speaker: string,
    customPortraits: readonly { subject: string; name: string; appearance: string }[],
): { subject: string; name: string; appearance: string } | undefined {
    if (!customPortraits.length) return undefined;
    const q = speaker.trim().toLowerCase();
    if (!q) return undefined;
    const subject = customNpcSubject(q);
    if (subject) {
        const bySubject = customPortraits.find(p => p.subject === subject);
        if (bySubject) return bySubject;
    }
    const exact = customPortraits.filter(p => p.name.trim().toLowerCase() === q);
    if (exact.length === 1) return exact[0];
    const base = q.replace(/\s+\d+$/, '');
    if (base !== q) {
        const baseSubject = customNpcSubject(base);
        const byBase = customPortraits.find(p => p.subject === baseSubject || p.name.trim().toLowerCase() === base);
        if (byBase) return byBase;
    }
    const qWords = distinctiveWords(base);
    if (qWords.length > 0) {
        const wordMatches = customPortraits.filter(p => {
            const words = new Set(distinctiveWords(p.name));
            return qWords.every(w => words.has(w));
        });
        if (wordMatches.length === 1) return wordMatches[0];
    }
    return undefined;
}

function normalizeHint(voice: CampaignNpc['voice']): NpcVoiceHint | null {
    if (!voice) return null;
    return typeof voice === 'string' ? { id: voice } : voice;
}

function pickFrom(candidates: readonly TtsVoice[], used: ReadonlySet<string>, key: string): TtsVoice {
    const unused = candidates.filter(v => !used.has(v.id));
    const pool = unused.length > 0 ? unused : candidates;
    return pool[stableHash(key) % pool.length];
}

function narrowByArchetypes(candidates: readonly TtsVoice[], archetypes?: readonly VoiceArchetype[]): readonly TtsVoice[] {
    if (!archetypes?.length || candidates.length <= 1) return candidates;
    for (const archetype of archetypes) {
        const matched = candidates.filter(v => voiceMatchesArchetype(v, archetype));
        if (matched.length > 0) return matched;
    }
    return candidates;
}

function castVoice(
    voices: readonly TtsVoice[],
    dmVoice: string,
    used: ReadonlySet<string>,
    cacheKey: string,
    hint: NpcVoiceHint | null,
    archetypes?: readonly VoiceArchetype[],
): string {
    const others = voices.filter(v => v.id !== dmVoice);
    const pool = others.length > 0 ? others : voices;

    if (hint?.id) {
        const preferred = pool.find(v => v.id === hint.id);
        if (preferred) return preferred.id;
    }

    if (hint?.gender || hint?.accent) {
        const g = hint.gender?.toLowerCase();
        const a = hint.accent?.toLowerCase();
        let byGender = g ? pool.filter(v => v.gender?.toLowerCase() === g) : [];
        // Never pick the wrong gender solely because the DM voice is the only voice of that gender.
        if (g && byGender.length === 0) {
            byGender = voices.filter(v => v.gender?.toLowerCase() === g);
        }
        const byBoth = g && a ? byGender.filter(v => v.accent?.toLowerCase() === a) : [];
        const byAccent = a ? pool.filter(v => v.accent?.toLowerCase() === a) : [];
        const subset = byBoth.length > 0 ? byBoth : byGender.length > 0 ? byGender : byAccent;
        if (subset.length > 0) return pickFrom(narrowByArchetypes(subset, archetypes), used, cacheKey).id;
    }

    return pickFrom(narrowByArchetypes(pool, archetypes), used, cacheKey).id;
}

/** Serialize concurrent casts for the same `(campaignId, cacheKey)` so live TTS and portrait gen stay in lockstep. */
const castLocks = new Map<string, Promise<unknown>>();

async function withCastLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = castLocks.get(lockKey) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    castLocks.set(lockKey, next);
    try {
        return await next;
    } finally {
        if (castLocks.get(lockKey) === next) castLocks.delete(lockKey);
    }
}

export interface VoiceCasterOptions {
    /** Optional session store for matching custom improvised NPC portrait appearances. */
    store?: Pick<SessionStore, 'listCustomCampaignPortraits'>;
}

export interface VoiceResolveOptions {
    /** Surrounding DM narration text (used to infer gender/vibe when casting a new improvised NPC). */
    contextText?: string;
}

export interface ResolvedVoice {
    /** Speaker key (`__dm__` for the shared narrator; otherwise a campaign voice profile key). */
    key: string;
    /** Resolved speaker display name, or null for the DM narrator. */
    speaker: string | null;
    /** TTS provider voice id. */
    voice: string;
    /** Playback speed multiplier (0.5–2.0, default 1.0). */
    speed: number;
    /** Effective baseline delivery/style prompt for this speaker (empty string when explicitly cleared). */
    style: string;
    /** Default baseline style for this speaker (used by the UI as hint/reset target). */
    defaultStyle: string;
    /** Combined instructions string to send to the TTS provider (undefined when provider ignores instructions or nothing set). */
    instructions?: string;
    /** Party character id when this speaker is a PC (so edits update `character.voice_id`). */
    characterId?: string;
    /** Metadata of the chosen TTS voice when available from the provider. */
    voiceInfo?: TtsVoice;
}

export interface VoiceSettingsUpdate {
    voice?: string | null;
    speed?: number | null;
    style?: string | null;
}

export interface VoiceCaster {
    /** Resolve a speaker name (or null for the DM narrator) to a TTS voice id. */
    voiceFor(speaker: string | null, opts?: VoiceResolveOptions): Promise<string>;
    /** Resolve voice id, speed, baseline style, and combined delivery instructions for a speaker + optional cue. */
    resolve(speaker: string | null, direction?: string, characterId?: string, opts?: VoiceResolveOptions): Promise<ResolvedVoice>;
    /** Update shared DM settings or a campaign speaker's tuning, returning the resolved settings. */
    update(speaker: string | null, patch: VoiceSettingsUpdate): Promise<ResolvedVoice>;
}

function effectiveStyle(profile: VoiceProfile | undefined, defaultStyle: string): string {
    if (profile?.style !== undefined) return profile.style;
    return defaultStyle;
}

/**
 * Create a speaker-to-voice resolver for one campaign.
 * Safe to call while a DM turn runs: new NPC casts are persisted atomically via `db.setNpcVoice`.
 */
export function createVoiceCaster(
    db: GameDB,
    campaignId: string,
    tts: TtsProvider,
    casterOpts?: VoiceCasterOptions,
): VoiceCaster {
    async function resolve(
        speaker: string | null,
        direction?: string,
        characterId?: string,
        resolveOpts?: VoiceResolveOptions,
    ): Promise<ResolvedVoice> {
        const dmSettings = db.getDmVoiceSettings();
        const dmVoice = dmSettings.voice ?? tts.defaultVoice;
        const trimmed = speaker?.trim() || '';

        if (!trimmed) {
            const speed = clampVoiceSpeed(dmSettings.speed);
            const style = effectiveStyle(dmSettings, DEFAULT_DM_STYLE);
            const instructions = tts.supportsInstructions
                ? composeVoiceInstructions(style, direction)
                : (direction?.trim() || undefined);
            return {
                key: DM_VOICE_KEY,
                speaker: null,
                voice: dmVoice,
                speed,
                style,
                defaultStyle: DEFAULT_DM_STYLE,
                ...(instructions ? { instructions } : {}),
            };
        }

        const initialState = db.loadGameState(campaignId);
        const voices = await getVoices(tts);
        const voiceIds = new Set(voices.map(v => v.id));

        // 1. Party character.
        const q = trimmed.toLowerCase();
        const party = db.getCampaignCharacters(campaignId);
        const pc = characterId ? db.getCharacter(characterId) : party.find(c => c.name.toLowerCase() === q);

        // 2. Template NPC or improvised NPC.
        const template = initialState.templateId ? getCampaignTemplate(initialState.templateId) : undefined;
        const npc = pc ? undefined : (template ? matchTemplateNpc(trimmed, template.npcs) : undefined);
        const cacheKey = pc ? pc.id : (npc ? npc.id : q);
        const displayName = pc ? pc.name : (npc ? npc.name : trimmed);

        const chosenVoice = await withCastLock(`${campaignId}\n${cacheKey}`, async () => {
            const state = db.loadGameState(campaignId);
            const profiles = state.voiceProfiles ?? {};
            const profile = profiles[cacheKey];

            if (voices.length === 0) {
                return pc?.voice_id ?? state.npcVoices?.[cacheKey] ?? dmVoice;
            }
            if (pc?.voice_id && voiceIds.has(pc.voice_id)) {
                return pc.voice_id;
            }

            // Improvised NPC: look up any saved custom portrait and infer gender/archetypes.
            const customPortrait = !pc && !npc && casterOpts?.store
                ? matchCustomPortrait(trimmed, casterOpts.store.listCustomCampaignPortraits(campaignId))
                : undefined;
            const portraitGender = customPortrait ? inferGenderFromAppearance(customPortrait.appearance) : null;
            const improvisedTraits = !pc && !npc
                ? inferSpeakerVoiceTraits({
                    speaker: trimmed,
                    portraitAppearance: customPortrait?.appearance,
                    direction,
                    contextText: resolveOpts?.contextText,
                    otherNames: [
                        ...party.map(c => c.name),
                        ...(template?.npcs.map(n => n.name) ?? []),
                    ],
                })
                : null;

            const saved = state.npcVoices?.[cacheKey];
            if (saved && voiceIds.has(saved)) {
                // Self-heal mismatched auto-cast voices when an improvised NPC's portrait has a clear opposing gender.
                if (!pc && !npc && !profile?.manualVoice && portraitGender) {
                    const savedVoice = voices.find(v => v.id === saved);
                    if (
                        savedVoice?.gender
                        && savedVoice.gender.toLowerCase() !== portraitGender
                        && voices.some(v => v.gender?.toLowerCase() === portraitGender)
                    ) {
                        const used = new Set(Object.values(state.npcVoices ?? {}));
                        used.delete(saved);
                        const recasted = castVoice(
                            voices,
                            dmVoice,
                            used,
                            cacheKey,
                            { gender: portraitGender },
                            improvisedTraits?.archetypes,
                        );
                        db.setNpcVoice(campaignId, cacheKey, recasted);
                        return recasted;
                    }
                }
                return saved;
            }

            const used = new Set(Object.values(state.npcVoices ?? {}));
            const pcGender = pc?.gender?.trim().toLowerCase();
            const pcHint: NpcVoiceHint | null = pcGender === 'male' || pcGender === 'female' ? { gender: pcGender } : null;
            const improvisedHint: NpcVoiceHint | null = improvisedTraits?.gender ? { gender: improvisedTraits.gender } : null;
            const picked = castVoice(
                voices,
                dmVoice,
                used,
                cacheKey,
                normalizeHint(npc?.voice) ?? pcHint ?? improvisedHint,
                improvisedTraits?.archetypes,
            );
            db.setNpcVoice(campaignId, cacheKey, picked);
            return picked;
        });

        const latestState = db.loadGameState(campaignId);
        const profile = latestState.voiceProfiles?.[cacheKey];
        const speed = clampVoiceSpeed(profile?.speed);
        const style = effectiveStyle(profile, '');
        const instructions = tts.supportsInstructions
            ? composeVoiceInstructions(style, direction)
            : (direction?.trim() || undefined);
        const voiceInfo = voices.find(v => v.id === chosenVoice);

        return {
            key: cacheKey,
            speaker: displayName,
            voice: chosenVoice,
            speed,
            style,
            defaultStyle: '',
            ...(instructions ? { instructions } : {}),
            ...(pc ? { characterId: pc.id } : {}),
            ...(voiceInfo ? { voiceInfo } : {}),
        };
    }

    return {
        async voiceFor(speaker: string | null, opts?: VoiceResolveOptions): Promise<string> {
            return (await resolve(speaker, undefined, undefined, opts)).voice;
        },

        resolve,

        async update(speaker: string | null, patch: VoiceSettingsUpdate): Promise<ResolvedVoice> {
            const current = await resolve(speaker);
            if (current.speaker === null) {
                const prev = db.getDmVoiceSettings();
                db.setDmVoiceSettings({
                    voice: patch.voice === undefined ? prev.voice : patch.voice,
                    speed: patch.speed === undefined ? prev.speed : (patch.speed ?? undefined),
                    style: patch.style === undefined ? prev.style : (patch.style ?? undefined),
                });
                return resolve(null);
            }
            let manualVoicePatch: boolean | undefined;
            if (patch.voice !== undefined) {
                const nextVoice = patch.voice?.trim() || null;
                if (current.characterId) {
                    db.setCharacterVoice(current.characterId, nextVoice);
                } else if (nextVoice) {
                    db.setNpcVoice(campaignId, current.key, nextVoice);
                    if (nextVoice !== current.voice) manualVoicePatch = true;
                } else {
                    manualVoicePatch = false;
                }
            }
            if (patch.speed !== undefined || patch.style !== undefined || manualVoicePatch !== undefined) {
                const state = db.loadGameState(campaignId);
                const prev = state.voiceProfiles?.[current.key];
                const nextSpeed = patch.speed === undefined
                    ? prev?.speed
                    : (patch.speed === null ? undefined : clampVoiceSpeed(patch.speed));
                const nextStyle = patch.style === undefined
                    ? prev?.style
                    : (patch.style === null ? undefined : patch.style.trim());
                const nextManual = manualVoicePatch === undefined
                    ? prev?.manualVoice
                    : (manualVoicePatch ? true : undefined);
                db.setVoiceProfile(campaignId, current.key, {
                    ...(nextSpeed !== undefined ? { speed: nextSpeed } : {}),
                    ...(nextStyle !== undefined ? { style: nextStyle } : {}),
                    ...(nextManual ? { manualVoice: true } : {}),
                });
            }
            return resolve(speaker);
        },
    };
}
