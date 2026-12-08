/**
 * Automatic portraits for AI-improvised characters: spots newly created
 * speaking NPCs (e.g. `**Outraged Farmer** *(sputtering)*: "..."`) and
 * custom-named enemies from `spawn_enemies` that don't have portraits yet,
 * asks the LLM to invent a vivid portrait prompt on the spot from the scene,
 * and hands it off to `CampaignPortraitService`.
 */
import {
    getCampaignTemplate,
    resolveCampaignAsset,
    type CampaignCharacter,
    type GameState,
} from '@agentic-dungeons/engine';
import { assistantText, completeWith, type LlmBinding } from '../llm';
import { inferGenderFromName } from '../tts/voice-hints';
import { matchTemplateNpc } from '../tts/voices';
import { customNpcSubject } from './campaign-portraits';

export const MAX_IMPROVISED_PORTRAITS_PER_TURN = 2;

const NARRATOR_NAMES = new Set(['dm', 'dungeon master', 'narrator', 'gm', 'game master']);
const STOP_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'at', 'by', 'to']);

const SPEAKER_PREFIX_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*([^*\n:!?]{1,48})(:)?\*\*|__([^_\n:!?]{1,48})(:)?__)/;
const MOOD_TAG_RE = /^\[([a-zA-Z]{2,20})\]/;
const DIR_TAG_RE = /^(?:\*\(([^*\n()]{1,80})(\)\*|\):\*)|_\(([^_\n()]{1,80})(\)_|\):_))/;

export interface ExtractedSpeaker {
    name: string;
    lines: { text: string; direction?: string }[];
}

export interface SpawnedEnemyHint {
    name: string;
    srdIndex?: string;
    /** True when the DM supplied a custom `display_name` rather than using the raw SRD monster name. */
    customName?: boolean;
}

export interface ImprovisedPortraitCandidate {
    name: string;
    subject: string;
    lines: { text: string; direction?: string }[];
    srdIndex?: string;
}

export interface CollectImprovisedInput {
    dmText: string;
    spawnedEnemies?: readonly SpawnedEnemyHint[];
    state: GameState;
    party: readonly CampaignCharacter[];
    existingCustom: readonly { subject: string; name: string }[];
    limit?: number;
}

export interface ImprovisedVoiceHint {
    gender?: string;
    accent?: string;
    description?: string;
}

export interface ImprovisedPortraitContext {
    playerSpeaker: string;
    playerText: string;
    dmText: string;
    state: GameState;
    campaignSetting?: string | null;
    /** Already-cast TTS voice for this speaking NPC so the portrait matches how they sound. */
    voice?: ImprovisedVoiceHint | null;
}

function validSpeaker(raw: string): string | null {
    const name = raw.trim();
    if (!name || name.length > 48 || name.split(/\s+/).length > 6) return null;
    if (NARRATOR_NAMES.has(name.toLowerCase())) return null;
    return name;
}

function validDirection(raw: string | undefined): string | null {
    if (!raw) return null;
    const dir = raw.replace(/\s+/g, ' ').trim();
    if (!dir || dir.length > 80 || !/[a-zA-Z0-9]/.test(dir)) return null;
    return dir;
}

function distinctiveWords(name: string): string[] {
    return name
        .toLowerCase()
        .split(/[^a-z0-9']+/)
        .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

function stripTrailingNumber(name: string): string {
    return name.trim().replace(/\s+\d+$/, '');
}

/** Extract unique spoken NPC speakers and their lines from DM narration markdown. */
export function extractDialogueSpeakers(dmText: string): ExtractedSpeaker[] {
    if (!dmText.trim()) return [];
    const byKey = new Map<string, ExtractedSpeaker>();
    let inCodeFence = false;
    for (const line of dmText.split('\n')) {
        if (/^[ \t]*```/.test(line)) {
            inCodeFence = !inCodeFence;
            continue;
        }
        if (inCodeFence) continue;
        const start = SPEAKER_PREFIX_RE.exec(line);
        if (!start) continue;
        const speaker = validSpeaker(start[1] ?? start[3] ?? '');
        if (!speaker) continue;
        let hasColon = Boolean(start[2] ?? start[4]);
        let direction: string | null = null;
        let seenMood = false;
        let rest = line.slice(start[0].length);
        while (true) {
            rest = rest.replace(/^[ \t]+/, '');
            if (!hasColon && rest[0] === ':') { hasColon = true; rest = rest.slice(1); continue; }
            if (!seenMood) {
                const mood = MOOD_TAG_RE.exec(rest);
                if (mood) { seenMood = true; rest = rest.slice(mood[0].length); continue; }
            }
            if (direction === null) {
                const dir = DIR_TAG_RE.exec(rest);
                if (dir) {
                    const closing = dir[2] ?? dir[4] ?? '';
                    if (closing.startsWith('):')) { if (hasColon) { hasColon = false; break; } hasColon = true; }
                    direction = validDirection(dir[1] ?? dir[3]);
                    rest = rest.slice(dir[0].length);
                    continue;
                }
            }
            break;
        }
        if (!hasColon || (!rest.startsWith('"') && !rest.startsWith('“'))) continue;
        const text = rest.trim();
        if (!text) continue;
        const key = speaker.toLowerCase();
        const entry = byKey.get(key) ?? { name: speaker, lines: [] };
        entry.lines.push(direction ? { text, direction } : { text });
        byKey.set(key, entry);
    }
    return [...byKey.values()];
}

function matchesPartyMember(name: string, party: readonly CampaignCharacter[]): boolean {
    const lower = name.trim().toLowerCase();
    if (!lower) return false;
    if (party.some(c => c.name.trim().toLowerCase() === lower)) return true;
    const qWords = distinctiveWords(lower);
    if (!qWords.length) return false;
    const matches = party.filter(c => {
        const words = new Set(distinctiveWords(c.name));
        return qWords.every(w => words.has(w));
    });
    return matches.length === 1;
}

function hasBundledTemplateEnemyPortrait(
    name: string,
    srdIndex: string | undefined,
    customName: boolean,
    template: ReturnType<typeof getCampaignTemplate>,
): boolean {
    if (!template) return false;
    const templateEnemies = template.locations.flatMap(l => l.encounter?.enemies ?? []);
    const lower = name.trim().toLowerCase();
    const baseLower = stripTrailingNumber(name).toLowerCase();
    const srdLower = srdIndex?.trim().toLowerCase();

    const byName = templateEnemies.find(e => e.portrait && (
        e.name.toLowerCase() === lower || e.name.toLowerCase() === baseLower
    ));
    if (byName?.portrait && resolveCampaignAsset(template.id, byName.portrait)) return true;

    // Generic spawned monsters (without a custom display_name) reuse their SRD template portrait.
    if (!customName && srdLower) {
        const bySrd = templateEnemies.find(e => e.portrait && e.srd_index?.toLowerCase() === srdLower);
        if (bySrd?.portrait && resolveCampaignAsset(template.id, bySrd.portrait)) return true;
    }
    // Dialogue speakers matching a template enemy's SRD name directly (e.g. **Goblin:** "Get 'em!")
    if (!srdLower) {
        const bySrdExact = templateEnemies.find(e => e.portrait && e.srd_index?.toLowerCase() === baseLower);
        if (bySrdExact?.portrait && resolveCampaignAsset(template.id, bySrdExact.portrait)) return true;
    }
    return false;
}

/**
 * Find brand-new improvised characters from a DM turn (speaking NPCs and newly
 * spawned enemies without bundled portraits) that do not yet have a portrait.
 */
export function collectImprovisedCharacters(input: CollectImprovisedInput): ImprovisedPortraitCandidate[] {
    const template = input.state.templateId ? getCampaignTemplate(input.state.templateId) : undefined;
    const existingSubjects = new Set(input.existingCustom.map(c => c.subject));
    const existingNames = new Set(input.existingCustom.map(c => c.name.trim().toLowerCase()));
    const limit = input.limit ?? MAX_IMPROVISED_PORTRAITS_PER_TURN;

    const bySubject = new Map<string, ImprovisedPortraitCandidate>();

    const shouldSkip = (name: string, srdIndex?: string, customName = false): string | null => {
        const clean = name.trim();
        if (!clean || NARRATOR_NAMES.has(clean.toLowerCase())) return null;
        const subject = customNpcSubject(clean);
        if (!subject) return null;
        if (existingSubjects.has(subject) || existingNames.has(clean.toLowerCase())) return null;
        if (matchesPartyMember(clean, input.party)) return null;
        if (template && matchTemplateNpc(clean, template.npcs)) return null;
        if (hasBundledTemplateEnemyPortrait(clean, srdIndex, customName, template)) return null;
        return subject;
    };

    for (const speaker of extractDialogueSpeakers(input.dmText)) {
        const subject = shouldSkip(speaker.name);
        if (!subject) continue;
        const existing = bySubject.get(subject);
        if (existing) {
            existing.lines.push(...speaker.lines);
        } else {
            bySubject.set(subject, { name: speaker.name, subject, lines: [...speaker.lines] });
        }
    }

    for (const spawned of input.spawnedEnemies ?? []) {
        const baseName = stripTrailingNumber(spawned.name);
        const subject = shouldSkip(baseName, spawned.srdIndex, Boolean(spawned.customName));
        if (!subject) continue;
        const existing = bySubject.get(subject);
        if (existing) {
            if (!existing.srdIndex && spawned.srdIndex) existing.srdIndex = spawned.srdIndex;
        } else {
            bySubject.set(subject, {
                name: baseName,
                subject,
                lines: [],
                ...(spawned.srdIndex ? { srdIndex: spawned.srdIndex } : {}),
            });
        }
    }

    return [...bySubject.values()].slice(0, limit);
}

// ── On-the-spot portrait prompt invention ────────────────────────────

const IMPROVISED_PORTRAIT_PROMPT = `You are the character artist and Dungeon Master's creative partner for a fantasy tabletop RPG.
An improvised NPC or creature just appeared in the story and needs a character portrait painted right now.

Invent a vivid, memorable, concrete portrait prompt for this specific character based on the scene.

RULES:
- Output ONLY the portrait prompt paragraph (2-3 dense sentences). No preamble, labels, quotes, character name, or bullet points.
- Capture who they are in this moment: species/creature type, approximate age and build, distinctive facial features, hair/hat/horns/fur/scales, clothing or worn gear, a fitting small prop near the shoulders if fun (e.g. wooden bucket, tankard, lantern, pitchfork), and an expressive face that matches their debut vibe and comedy or drama.
- Commit fully to whatever species, animal, monster, or whimsical being the character is — never humanize a non-humanoid.
- When a Cast voice hint is provided, match the character's gender presentation (and vocal age/vibe if noted) to that voice for humanoids so the painted portrait matches how they sound — unless the character's name or DM narration explicitly specifies a different gender or non-humanoid species.
- Frame it cleanly as a head-and-shoulders fantasy character portrait in detailed painterly tabletop RPG illustration style with atmospheric lighting and a dark moody background so it fits right alongside the campaign's other portraits.
- Concrete visual language only — never include character names, proper place names, game stats, speech bubbles, or text.`;

function trimSnippet(raw: string, max: number): string {
    const clean = raw.replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export function buildImprovisedPortraitInput(
    candidate: ImprovisedPortraitCandidate,
    ctx: ImprovisedPortraitContext,
): string {
    const template = ctx.state.templateId ? getCampaignTemplate(ctx.state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === ctx.state.currentLocationId);
    const lines: string[] = [`Character label: ${candidate.name}`];
    if (candidate.srdIndex) {
        lines.push(`Creature/statblock type: ${candidate.srdIndex.replace(/[-_]+/g, ' ')}`);
    }
    if (ctx.voice?.gender || ctx.voice?.description) {
        const meta = [ctx.voice.gender, ctx.voice.accent].filter(Boolean).join(', ');
        const desc = ctx.voice.description?.trim();
        const summary = meta && desc ? `${meta} — ${desc}` : (meta || desc);
        if (summary) {
            lines.push(`Cast voice: ${summary} (match this voice's gender presentation for humanoids unless the character's name or DM narration explicitly states otherwise)`);
        }
    }
    if (candidate.lines.length) {
        const spoken = candidate.lines
            .slice(0, 3)
            .map(l => (l.direction ? `(${l.direction}) ${l.text}` : l.text))
            .join(' | ');
        lines.push(`Spoken line(s): ${trimSnippet(spoken, 300)}`);
    }
    if (location) {
        lines.push(`Location: ${location.name} (${location.type}) — ${trimSnippet(location.description, 220)}`);
    } else if (ctx.campaignSetting?.trim()) {
        lines.push(`Campaign setting: ${trimSnippet(ctx.campaignSetting, 220)}`);
    }
    if (ctx.playerText.trim()) {
        lines.push(`What just happened:\n[${ctx.playerSpeaker}]: ${trimSnippet(ctx.playerText, 300)}`);
    }
    if (ctx.dmText.trim()) {
        lines.push(`DM narration:\n${trimSnippet(ctx.dmText, 700)}`);
    }
    return lines.join('\n\n');
}

export function fallbackImprovisedAppearance(
    candidate: ImprovisedPortraitCandidate,
    voice?: ImprovisedVoiceHint | null,
): string {
    const cue = candidate.lines.find(l => l.direction)?.direction;
    const typeNote = candidate.srdIndex ? `, ${candidate.srdIndex.replace(/[-_]+/g, ' ')}` : '';
    const moodNote = cue ? `, looking ${cue}` : '';
    const rawGender = voice?.gender?.trim().toLowerCase();
    const genderPrefix = (rawGender === 'male' || rawGender === 'female') && !candidate.srdIndex && !inferGenderFromName(candidate.name)
        ? `a ${rawGender} `
        : '';
    return `Head and shoulders fantasy character portrait of ${genderPrefix}${candidate.name}${typeNote}${moodNote}, expressive face, detailed painterly tabletop RPG illustration, warm rim lighting against a dark atmospheric background.`;
}

/** Ask the campaign's LLM to invent a vivid, scene-matched portrait prompt on the spot. */
export async function writeImprovisedPortraitPrompt(
    llm: LlmBinding,
    candidate: ImprovisedPortraitCandidate,
    ctx: ImprovisedPortraitContext,
    opts: { timeoutMs?: number } = {},
): Promise<string> {
    const model = { ...llm.getModel(), reasoning: false };
    const signal = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
    const result = await completeWith(
        llm,
        model,
        {
            systemPrompt: IMPROVISED_PORTRAIT_PROMPT,
            messages: [{ role: 'user', content: buildImprovisedPortraitInput(candidate, ctx), timestamp: Date.now() }],
        },
        // Room for reasoning models that still think briefly even when reasoning: false.
        { maxTokens: 2500, signal },
    );
    if (result.stopReason === 'error' || result.stopReason === 'aborted') {
        throw new Error(result.errorMessage ?? `stopped: ${result.stopReason}`);
    }
    const text = assistantText(result.content).replace(/^["“]|["”]$/g, '').trim();
    if (!text) throw new Error('the model returned an empty portrait prompt');
    return text;
}
