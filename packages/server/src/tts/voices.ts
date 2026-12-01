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
import type { TtsProvider, TtsVoice } from './index';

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

function normalizeHint(voice: CampaignNpc['voice']): NpcVoiceHint | null {
    if (!voice) return null;
    return typeof voice === 'string' ? { id: voice } : voice;
}

function pickFrom(candidates: readonly TtsVoice[], used: ReadonlySet<string>, key: string): TtsVoice {
    const unused = candidates.filter(v => !used.has(v.id));
    const pool = unused.length > 0 ? unused : candidates;
    return pool[stableHash(key) % pool.length];
}

function castVoice(
    voices: readonly TtsVoice[],
    dmVoice: string,
    used: ReadonlySet<string>,
    cacheKey: string,
    hint: NpcVoiceHint | null,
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
        const byGender = g ? pool.filter(v => v.gender?.toLowerCase() === g) : [];
        const byBoth = g && a ? byGender.filter(v => v.accent?.toLowerCase() === a) : [];
        const byAccent = a ? pool.filter(v => v.accent?.toLowerCase() === a) : [];
        const subset = byBoth.length > 0 ? byBoth : byGender.length > 0 ? byGender : byAccent;
        if (subset.length > 0) return pickFrom(subset, used, cacheKey).id;
    }

    return pickFrom(pool, used, cacheKey).id;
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
}

export interface VoiceSettingsUpdate {
    voice?: string | null;
    speed?: number | null;
    style?: string | null;
}

export interface VoiceCaster {
    /** Resolve a speaker name (or null for the DM narrator) to a TTS voice id. */
    voiceFor(speaker: string | null): Promise<string>;
    /** Resolve voice id, speed, baseline style, and combined delivery instructions for a speaker + optional cue. */
    resolve(speaker: string | null, direction?: string, characterId?: string): Promise<ResolvedVoice>;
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
export function createVoiceCaster(db: GameDB, campaignId: string, tts: TtsProvider): VoiceCaster {
    async function resolve(speaker: string | null, direction?: string, characterId?: string): Promise<ResolvedVoice> {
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

        const state = db.loadGameState(campaignId);
        const profiles = state.voiceProfiles ?? {};
        const voices = await getVoices(tts);
        const voiceIds = new Set(voices.map(v => v.id));

        // 1. Party character.
        const q = trimmed.toLowerCase();
        const party = db.getCampaignCharacters(campaignId);
        const pc = characterId ? db.getCharacter(characterId) : party.find(c => c.name.toLowerCase() === q);

        // 2. Template NPC or improvised NPC.
        const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
        const npc = pc ? undefined : (template ? matchTemplateNpc(trimmed, template.npcs) : undefined);
        const cacheKey = pc ? pc.id : (npc ? npc.id : q);
        const displayName = pc ? pc.name : (npc ? npc.name : trimmed);

        let chosenVoice: string;
        if (voices.length === 0) {
            chosenVoice = pc?.voice_id ?? state.npcVoices?.[cacheKey] ?? dmVoice;
        } else if (pc?.voice_id && voiceIds.has(pc.voice_id)) {
            chosenVoice = pc.voice_id;
        } else {
            const saved = state.npcVoices?.[cacheKey];
            if (saved && voiceIds.has(saved)) {
                chosenVoice = saved;
            } else {
                const used = new Set(Object.values(state.npcVoices ?? {}));
                const pcGender = pc?.gender?.trim().toLowerCase();
                const pcHint: NpcVoiceHint | null = pcGender === 'male' || pcGender === 'female' ? { gender: pcGender } : null;
                chosenVoice = castVoice(voices, dmVoice, used, cacheKey, normalizeHint(npc?.voice) ?? pcHint);
                db.setNpcVoice(campaignId, cacheKey, chosenVoice);
            }
        }

        const profile = profiles[cacheKey];
        const speed = clampVoiceSpeed(profile?.speed);
        const style = effectiveStyle(profile, '');
        const instructions = tts.supportsInstructions
            ? composeVoiceInstructions(style, direction)
            : (direction?.trim() || undefined);

        return {
            key: cacheKey,
            speaker: displayName,
            voice: chosenVoice,
            speed,
            style,
            defaultStyle: '',
            ...(instructions ? { instructions } : {}),
            ...(pc ? { characterId: pc.id } : {}),
        };
    }

    return {
        async voiceFor(speaker: string | null): Promise<string> {
            return (await resolve(speaker)).voice;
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
            if (patch.voice !== undefined) {
                const nextVoice = patch.voice?.trim() || null;
                if (current.characterId) {
                    db.setCharacterVoice(current.characterId, nextVoice);
                } else if (nextVoice) {
                    db.setNpcVoice(campaignId, current.key, nextVoice);
                }
            }
            if (patch.speed !== undefined || patch.style !== undefined) {
                const state = db.loadGameState(campaignId);
                const prev = state.voiceProfiles?.[current.key];
                const nextSpeed = patch.speed === undefined
                    ? prev?.speed
                    : (patch.speed === null ? undefined : clampVoiceSpeed(patch.speed));
                const nextStyle = patch.style === undefined
                    ? prev?.style
                    : (patch.style === null ? undefined : patch.style.trim());
                db.setVoiceProfile(campaignId, current.key, {
                    ...(nextSpeed !== undefined ? { speed: nextSpeed } : {}),
                    ...(nextStyle !== undefined ? { style: nextStyle } : {}),
                });
            }
            return resolve(speaker);
        },
    };
}
