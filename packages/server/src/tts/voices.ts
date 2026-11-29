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
} from '@agentic-dungeons/engine';
import type { TtsProvider, TtsVoice } from './index';

const STOP_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'at', 'by', 'to']);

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

export interface VoiceCaster {
    /** Resolve a speaker name (or null for the DM narrator) to a TTS voice id. */
    voiceFor(speaker: string | null): Promise<string>;
}

/**
 * Create a speaker-to-voice resolver for one campaign.
 * Safe to call while a DM turn runs: new NPC casts are persisted atomically via `db.setNpcVoice`.
 */
export function createVoiceCaster(db: GameDB, campaignId: string, tts: TtsProvider): VoiceCaster {
    return {
        async voiceFor(speaker: string | null): Promise<string> {
            const dmVoice = db.getCampaignDmVoice(campaignId) ?? tts.defaultVoice;
            if (!speaker?.trim()) return dmVoice;

            const voices = await getVoices(tts);
            if (voices.length === 0) return dmVoice;
            const voiceIds = new Set(voices.map(v => v.id));

            // 1. Party character with a saved voice.
            const q = speaker.trim().toLowerCase();
            const party = db.getCampaignCharacters(campaignId);
            const pc = party.find(c => c.name.toLowerCase() === q);
            if (pc?.voice_id && voiceIds.has(pc.voice_id)) return pc.voice_id;

            // 2. Template NPC, improvised NPC, or party character without a saved voice.
            const state = db.loadGameState(campaignId);
            const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
            const npc = pc ? undefined : (template ? matchTemplateNpc(speaker, template.npcs) : undefined);
            const cacheKey = npc ? npc.id : q;

            const saved = state.npcVoices?.[cacheKey];
            if (saved && voiceIds.has(saved) && (voices.length <= 1 || saved !== dmVoice)) {
                return saved;
            }

            const used = new Set(Object.values(state.npcVoices ?? {}));
            const pcGender = pc?.gender?.trim().toLowerCase();
            const pcHint: NpcVoiceHint | null = pcGender === 'male' || pcGender === 'female' ? { gender: pcGender } : null;
            const chosen = castVoice(voices, dmVoice, used, cacheKey, normalizeHint(npc?.voice) ?? pcHint);
            db.setNpcVoice(campaignId, cacheKey, chosen);
            return chosen;
        },
    };
}
