/**
 * Character portraits: an LLM pins down a full visual description from the
 * player's few words, then the image provider paints a main portrait plus a
 * handful of expressions. During play, a player's message picks the matching
 * expression by keyword (no embedding model needed).
 */
import type { Character } from '@agentic-dungeons/engine';
import { randomInt } from 'node:crypto';
import { assistantText, completeWith, type LlmBinding } from '../llm';
import { EXPRESSION_VARIANTS, expressionForDirection, type PortraitVariantDef } from '../portrait-expressions';
export { EXPRESSION_VARIANTS, MAIN_VARIANT, type PortraitVariantDef } from '../portrait-expressions';

// ── Appearance expansion ─────────────────────────────────────────────

const EXPAND_PROMPT = `You are a character appearance designer for a fantasy roleplaying game's portrait system.

Expand the player's description into a COMPLETE, concrete visual specification an image generator can reuse across many portraits of the same character or creature.

RULES:
- Output ONLY the description paragraph. No preamble, labels, or bullet points.
- The player's description is the highest authority. Preserve EVERY detail they specify — species, creature type, animal, construct, object, whimsical traits, clothing, gear, props, and art style — and NEVER override or humanize them.
- Treat the character sheet's Race, Gender, and Class strictly as optional fallback defaults when the player's description does not conflict or already specify something else. If the player describes a different species, animal, monster, or non-humanoid (such as "a small dog", "a frog knight", or "a floating crystal orb"), commit fully to that form and ignore conflicting humanoid race or gender traits.
- Fill in concrete visual details the player left unspecified, suited to whatever kind of being they described: size and build, skin/fur/feathers/scales/material and colors, markings or hair, eyes and facial features (snout, beak, ears, horns, etc. as fitting), plus fitting attire or subtle class-flavored accessories only when natural for that form (never force humanoid armor onto a creature unless the player asked for it).
- Concrete visual language, not poetry. 2-3 dense sentences.
- Do NOT describe background, lighting, or camera framing.`;

export async function expandAppearance(
    llm: LlmBinding,
    char: Pick<Character, 'appearance' | 'race' | 'class'> & { gender?: string | null },
): Promise<string> {
    const model = { ...llm.getModel(), reasoning: false };
    const sheet = [
        char.race ? `Race: ${char.race}` : '',
        char.gender ? `Gender: ${char.gender}` : '',
        char.class ? `Class: ${char.class}` : '',
    ].filter(Boolean);
    const lines = [
        `Player's description (authoritative — follow this first): "${char.appearance ?? ''}"`,
        sheet.length ? `Character sheet context (fallback only if it fits the player's description): ${sheet.join(', ')}` : '',
    ].filter(Boolean);
    const result = await completeWith(
        llm,
        model,
        { systemPrompt: EXPAND_PROMPT, messages: [{ role: 'user', content: lines.join('\n'), timestamp: Date.now() }] },
        // Plenty of room for reasoning models that still think first even when asked not to.
        { maxTokens: 4000 },
    );
    const text = assistantText(result.content);
    if (!text) {
        const detail = result.errorMessage ?? `stopped: ${result.stopReason}`;
        throw new Error(`The model returned no appearance description (${detail}).`);
    }
    return text;
}

// ── Prompt building ──────────────────────────────────────────────────

const RACE_TRAITS: Record<string, string> = {
    elf: 'pointed ears, slender elegant features',
    dwarf: 'stout and broad-shouldered, thick beard, strong jawline',
    halfling: 'small stature, round cheerful face, bright eyes',
    gnome: 'small stature, large expressive eyes, clever features',
    'half-elf': 'slightly pointed ears, features blending human and elven traits',
    'half-orc': 'strong muscular build, prominent lower canines, green-tinged skin',
    tiefling: 'small curved horns, unusual skin tone, solid-colored eyes',
    dragonborn: 'draconic reptilian features, scaled skin, snout-like face, no hair',
    human: 'human features',
};

const CLASS_GEAR: Record<string, string> = {
    barbarian: 'rugged fur-lined leather armor, battle scars, tribal markings',
    bard: 'stylish colorful traveling clothes, a lute slung over the shoulder',
    cleric: 'polished chainmail with a holy symbol pendant',
    druid: 'natural leather and furs adorned with leaves and vines, wooden staff',
    fighter: 'well-maintained plate armor, sword at hip',
    monk: 'simple flowing robes, wrapped hands, disciplined posture',
    paladin: 'gleaming plate armor with holy engravings',
    ranger: 'hooded green cloak over studded leather, bow on back',
    rogue: 'dark leather armor with a hooded cloak, daggers at belt',
    sorcerer: 'ornate robes with faintly shimmering arcane patterns',
    warlock: 'dark robes with eldritch symbols',
    wizard: 'scholarly robes with arcane runes, spellbook in hand',
};

interface PortraitStyle { shot: string; background: string; lighting: string; style: string }

const STYLES: PortraitStyle[] = [
    {
        shot: 'A tight close-up fantasy character portrait, face and upper silhouette filling most of the frame, three-quarter view',
        background: 'dark atmospheric fantasy background with soft bokeh and faint magical particles',
        lighting: 'dramatic warm key light from the side, cool rim light',
        style: 'classic tabletop fantasy RPG character art, detailed digital painting, rich colors',
    },
    {
        shot: 'A tight close-up fantasy character portrait, face filling most of the frame, looking toward the viewer',
        background: 'very dark smoky background with a faint warm amber glow',
        lighting: 'chiaroscuro single warm light source, deep shadows',
        style: 'classical oil painting, visible brushstrokes, moody warm earth tones',
    },
    {
        shot: 'A vibrant close-up fantasy character portrait, face and upper form filling most of the frame, expressive three-quarter view',
        background: 'swirling soft magical energy and painterly landscape hints',
        lighting: 'soft golden hour light with gentle glow',
        style: 'vibrant painterly fantasy book cover illustration, saturated colors',
    },
];

const QUALITY = 'sharp focus, clean composition, no text, no watermark';

/** Skip the default painterly style when the player explicitly asked for another visual medium or style. */
const CUSTOM_STYLE_RE = /\b(cartoon|anime|manga|chibi|pixel[- ]?art|cel[- ]?shad\w*|comic|watercolor|gouache|ink|sketch|line[- ]?art|charcoal|pastel|woodcut|etching|stained glass|claymation|low[- ]?poly|3d render|photorealistic|realistic photo|oil painting|acrylic|storybook|stylized)\b/i;

export function pickStyle(): PortraitStyle {
    return STYLES[randomInt(0, STYLES.length)];
}

export function portraitPrompt(
    char: Pick<Character, 'appearance' | 'appearance_expanded' | 'race' | 'class'> & { gender?: string | null },
    variant: PortraitVariantDef,
    style: PortraitStyle,
): string {
    const parts = [style.shot];
    const expanded = char.appearance_expanded?.trim();
    const written = char.appearance?.trim();
    const subject = expanded || written || '';
    if (subject) {
        parts.push(subject);
    } else {
        const gender = (char.gender ?? '').trim();
        const genderKey = gender.toLowerCase();
        const race = (char.race ?? '').toLowerCase();
        if (gender) parts.push(char.race ? `${gender} ${char.race}` : gender);
        if (race === 'dwarf' && (genderKey === 'female' || genderKey === 'non-binary')) {
            parts.push('stout and broad-shouldered, strong jawline, braided hair');
        } else if (RACE_TRAITS[race]) {
            parts.push(RACE_TRAITS[race]);
        } else if (char.race) {
            parts.push(`${char.race} fantasy race`);
        }
        const cls = (char.class ?? '').toLowerCase();
        if (CLASS_GEAR[cls]) parts.push(`wearing ${CLASS_GEAR[cls]}`);
        else if (char.class) parts.push(`${char.class} adventurer outfit`);
    }
    parts.push(style.background, style.lighting, variant.mood);
    if (!CUSTOM_STYLE_RE.test(subject)) parts.push(style.style);
    parts.push(QUALITY);
    return parts.join(', ');
}

/**
 * Which expression fits a player's message: "hurt" when below half HP,
 * otherwise the first keyword match. Null means "use the main portrait".
 */
export function matchExpression(
    text: string,
    available: Set<string>,
    hp?: { current: number; max: number },
): string | null {
    if (hp && available.has('hurt') && hp.max > 0 && hp.current / hp.max < 0.5) return 'hurt';
    // Prefer an explicit first-person performance; merely mentioning fear or anger isn't an emote.
    const emote = /(?:^|[.!?]\s+)(?:I|we)\s+(?:am |are |feel |look |sound |seem )?((?:(?:not|never|no longer)\s+)?[\w-]+)/i.exec(text)?.[1]
        ?? /^\s*\*([^*\n]+)\*/.exec(text)?.[1];
    const direction = expressionForDirection(emote, available);
    if (direction) return direction;
    if (available.has('angry') && /\b(?:I|we)\s+(?:attack|charge|strike|smash|slash|stab)\b/i.test(text)) return 'angry';
    if (available.has('scared') && /\b(?:I|we)\s+(?:flee|retreat|panic)\b/i.test(text)) return 'scared';
    return null;
}

const CLASSIFY_EXPRESSION_PROMPT = `Pick the single best facial expression for a tabletop RPG character based on what their player just wrote.
Reply with ONLY ONE word from the allowed list — no punctuation, no explanation.
Choose "neutral" only for plain, matter-of-fact actions with no clear emotion or attitude. Prefer an expressive emotion whenever the line conveys humor, mischief, excitement, warmth, anger, aggression, fear, surprise, confusion, curiosity, skepticism, sadness, or grit.`;

/**
 * Tiny non-blocking LLM classifier for player messages that didn't hit an explicit
 * emote or HP threshold. Returns an available expression key, or null for neutral / error.
 */
export async function classifyPlayerExpression(
    llm: LlmBinding,
    text: string,
    available: ReadonlySet<string>,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<string | null> {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const allowed = [
        'neutral',
        ...EXPRESSION_VARIANTS.map(v => v.key).filter(k => k !== 'hurt' && available.has(k)),
    ];
    if (allowed.length <= 1) return null;

    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
    const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
    const model = { ...llm.getModel(), reasoning: false };
    try {
        const result = await completeWith(
            llm,
            model,
            {
                systemPrompt: CLASSIFY_EXPRESSION_PROMPT,
                messages: [{
                    role: 'user',
                    content: `Allowed: ${allowed.join(', ')}\nMessage: ${trimmed.slice(0, 400)}`,
                    timestamp: Date.now(),
                }],
            },
            // Plenty of room for reasoning models (e.g. deepseek-v4.1-flash) that still think first even with reasoning: false.
            { maxTokens: 1500, signal },
        );
        if (result.stopReason === 'error' || result.stopReason === 'aborted') return null;
        const raw = assistantText(result.content).toLowerCase();
        const allowedSet = new Set(allowed);
        for (const word of raw.match(/[a-z]+/g) ?? []) {
            if (allowedSet.has(word)) return word === 'neutral' ? null : word;
        }
        return null;
    } catch {
        return null;
    }
}
