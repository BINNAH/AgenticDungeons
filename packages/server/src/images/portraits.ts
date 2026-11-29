/**
 * Character portraits: an LLM pins down a full visual description from the
 * player's few words, then the image provider paints a main portrait plus a
 * handful of expressions. During play, a player's message picks the matching
 * expression by keyword (no embedding model needed).
 */
import type { Character } from '@agentic-dungeons/engine';
import { randomInt } from 'node:crypto';
import { assistantText, completeWith, type LlmBinding } from '../llm';

// ── Appearance expansion ─────────────────────────────────────────────

const EXPAND_PROMPT = `You are a character appearance designer for a fantasy roleplaying game's portrait system.

Expand the player's brief description into a COMPLETE visual specification an image generator can reuse across many portraits of the same person.

RULES:
- Output ONLY the description paragraph. No preamble, labels, or bullet points.
- Cover, inventing sensible defaults where the player didn't say: age range, build, skin tone, hair (color, length, style), eyes, face shape and features, scars/markings/freckles/tattoos, anything distinctive.
- Respect everything the player DID specify. Never contradict it.
- Concrete visual language, not poetry. 2-3 dense sentences.
- Do NOT describe clothing, gear, weapons, background, lighting, or camera.`;

export async function expandAppearance(
    llm: LlmBinding,
    char: Pick<Character, 'appearance' | 'race' | 'class'> & { gender?: string | null },
): Promise<string> {
    const model = { ...llm.getModel(), reasoning: false };
    const lines = [
        char.gender ? `Gender: ${char.gender}` : '',
        char.race ? `Race: ${char.race}` : '',
        char.class ? `Class: ${char.class}` : '',
        `Player's description: "${char.appearance ?? ''}"`,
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
        shot: 'A detailed character portrait, chest up, facing slightly to the side with eyes toward the viewer',
        background: 'dark atmospheric fantasy background with soft bokeh and faint magical particles',
        lighting: 'dramatic warm key light from the side, cool rim light',
        style: 'classic tabletop fantasy RPG character art, detailed digital painting, rich colors',
    },
    {
        shot: 'A close-up character portrait, head and shoulders, looking directly at the viewer',
        background: 'very dark smoky background with a faint warm amber glow',
        lighting: 'chiaroscuro single warm light source, deep shadows',
        style: 'classical oil painting, visible brushstrokes, moody warm earth tones',
    },
    {
        shot: 'A vibrant fantasy character portrait, waist up, confident three-quarter pose',
        background: 'swirling soft magical energy and painterly landscape hints',
        lighting: 'soft golden hour light with gentle glow',
        style: 'vibrant painterly fantasy book cover illustration, saturated colors',
    },
];

const QUALITY = 'sharp focus on the face, correct anatomy, natural hands, no text, no watermark, clean composition';

export interface PortraitVariantDef {
    key: string;
    label: string;
    mood: string;
    /** Words in a player's message that call for this expression. */
    keywords: RegExp;
}

export const MAIN_VARIANT: PortraitVariantDef = {
    key: 'main',
    label: 'Portrait',
    mood: 'heroic and determined expression',
    keywords: /$^/,
};

/** The expressions generated by default. Small on purpose: each one is a full image generation. */
export const EXPRESSION_VARIANTS: PortraitVariantDef[] = [
    {
        key: 'happy',
        label: 'Happy',
        mood: 'warm genuine smile, eyes crinkled with joy, relaxed open posture',
        keywords: /\b(laugh\w*|smil\w*|grin\w*|cheer\w*|celebrat\w*|happy|joy\w*|hug\w*|toast\w*|thank\w*)\b/i,
    },
    {
        key: 'angry',
        label: 'Fierce',
        mood: 'fierce angry expression, brow furrowed, teeth bared, battle-ready',
        keywords: /\b(attack\w*|charg\w*|strike|smash\w*|kill\w*|rage|angry|fury|furious|slash\w*|stab\w*|threaten\w*|intimidat\w*|roar\w*|shout\w*)\b/i,
    },
    {
        key: 'scared',
        label: 'Afraid',
        mood: 'wide frightened eyes, mouth open in shock, tense fearful posture',
        keywords: /\b(run|flee\w*|scared|afraid|fear\w*|terrif\w*|hide|hiding|panic\w*|retreat\w*|scream\w*)\b/i,
    },
    {
        key: 'hurt',
        label: 'Wounded',
        mood: 'grimacing in pain, bruised and battered, a fresh cut on the face, exhausted',
        // Picked by HP (below half), not by words.
        keywords: /$^/,
    },
];

export function pickStyle(): PortraitStyle {
    return STYLES[randomInt(0, STYLES.length)];
}

export function portraitPrompt(
    char: Pick<Character, 'appearance' | 'appearance_expanded' | 'race' | 'class'> & { gender?: string | null },
    variant: PortraitVariantDef,
    style: PortraitStyle,
): string {
    const parts = [style.shot];
    if (char.appearance_expanded) {
        parts.push(char.appearance_expanded);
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
        if (char.appearance?.trim()) parts.push(char.appearance.trim());
    }
    const cls = (char.class ?? '').toLowerCase();
    if (CLASS_GEAR[cls]) parts.push(`wearing ${CLASS_GEAR[cls]}`);
    else if (char.class) parts.push(`${char.class} adventurer outfit`);
    parts.push(style.background, style.lighting, variant.mood, style.style, QUALITY);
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
    for (const v of EXPRESSION_VARIANTS) {
        if (available.has(v.key) && v.keywords.test(text)) return v.key;
    }
    return null;
}
