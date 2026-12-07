/** Browser-safe portrait vocabulary. Acting cues are saved with the dialogue, so replay is deterministic. */
export interface PortraitVariantDef {
    key: string;
    label: string;
    mood: string;
    keywords: RegExp;
}

export const MAIN_VARIANT: PortraitVariantDef = {
    key: 'main', label: 'Neutral', mood: 'calm, attentive neutral expression', keywords: /$^/,
};

/** Eleven emotions plus neutral; wounded remains a separate, backwards-compatible condition. */
export const EXPRESSION_VARIANTS: PortraitVariantDef[] = [
    { key: 'laughing', label: 'Laughing', mood: 'laughing openly, joyful eyes, broad natural smile', keywords: /\b(laugh\w*|chuckl\w*|giggl\w*|amused|amusement|cackl\w*|snicker\w*|chortl\w*|mirth\w*|jovial|cracking up)\b/i },
    { key: 'excited', label: 'Excited', mood: 'bright eager eyes, delighted excited smile', keywords: /\b(excit\w*|eager\w*|enthusias\w*|elated|cheer\w*|celebrat\w*|thrill\w*|gleeful\w*|exuberan\w*|triumph\w*|beaming|ecstatic)\b/i },
    { key: 'happy', label: 'Happy', mood: 'warm gentle smile, relaxed eyes', keywords: /\b(smil\w*|grin\w*|happy|joy\w*|warm\w*|friendly|grateful|relieved|hug\w*|toast\w*|thank\w*|pleased|fond\w*|kind\w*|gentle|genial|affection\w*|delight\w*|bright\w*|hearty)\b/i },
    { key: 'sad', label: 'Sad', mood: 'sorrowful eyes, lowered mouth, subdued sadness', keywords: /\b(sad\w*|sorrow\w*|mourn\w*|grie\w*|cry\w*|cries|tearful|dejected|disappointed|somber|melanchol\w*|regret\w*|remorse\w*|wistful\w*|solemn\w*|forlorn|heartbroken|weary|wearily|defeated|resigned|bleak|heavy[- ]hearted|glum\w*)\b/i },
    { key: 'angry', label: 'Angry', mood: 'angry furrowed brow, tense jaw, narrowed eyes', keywords: /\b(angry|anger|furious|fury|rage|raging|irate|annoyed|impatient|threaten\w*|intimidat\w*|seeth\w*|growl\w*|snarl\w*|glar\w*|glower\w*|scowl\w*|hostil\w*|livid|incensed|indignan\w*|enraged|fuming|bellow\w*|bark(?:ing|ed)|venom\w*|wrath\w*|harsh\w*|snapp\w*|bitter\w*|irritat\w*|cross(?:ly)?|icy|icily|cold(?:ly)?|dangerous\w*|menac\w*|deadly|lethal|murderous)\b/i },
    { key: 'scared', label: 'Scared', mood: 'frightened wide eyes, tense worried expression', keywords: /\b(scar\w*|afraid|fear\w*|fright\w*|terrif\w*|panic\w*|nervous|anxious|worried|concerned|uneasy|alarm\w*|dread\w*|trembl\w*|shaken|frantic\w*|timid\w*|cower\w*|tense|apprehensiv\w*|spooked|rattled|jumpy)\b/i },
    { key: 'surprised', label: 'Surprised', mood: 'raised eyebrows, widened eyes, mouth slightly open in surprise', keywords: /\b(surpris\w*|astonish\w*|shock\w*|startl\w*|awe|awestruck|wonder|stunn\w*|amaze\w*|gasp\w*|flabbergast\w*|wide[- ]eyed|taken aback|dumbfound\w*|aghast|disbelief)\b/i },
    { key: 'confused', label: 'Confused', mood: 'puzzled brow, uncertain questioning expression', keywords: /\b(confus\w*|puzzl\w*|bewilder\w*|perplex\w*|uncertain|baffl\w*|bemus\w*|stumped|mystif\w*|unsure|hesitan\w*|frowning|squinting)\b/i },
    { key: 'thoughtful', label: 'Thoughtful', mood: 'thoughtful contemplative eyes, subtly furrowed brow', keywords: /\b(thoughtful|pensive|ponder\w*|contemplat\w*|reflective|hushed|ominous|mysterious|musing|brooding|cryptic|measured|studying|calculating|considering|faraway)\b/i },
    { key: 'skeptical', label: 'Skeptical', mood: 'one eyebrow raised, doubtful skeptical expression', keywords: /\b(s[ck]epti\w*|dubious|doubtful|suspicious|incredulous|wry\w*|sarcastic|unimpressed|unamused|dry|drily|dryly|flat|flatly|unconvinced|cynic\w*|disapprov\w*|judg\w*|raised brow|raising a brow|eyebrow raised|scoff\w*|dismissiv\w*|pointed\w*|boring into|side[- ]eye)\b/i },
    { key: 'determined', label: 'Determined', mood: 'steady focused eyes, resolute confident expression', keywords: /\b(determin\w*|resolute|confident|defiant|stern|firm\w*|focused|urgent|serious\w*|grim\w*|steely|fierce\w*|bold\w*|steady|steadfast|unyielding|hard as|resolved|commanding|authoritative|grave\w*|earnest\w*|gruff\w*)\b/i },
    { key: 'hurt', label: 'Wounded', mood: 'grimacing in pain, exhausted expression, no new scars or changes to clothing', keywords: /\b(pained|winc\w*|grimac\w*|hurt|wounded|groan\w*|agony|exhausted|strained|bleeding|weakly)\b/i },
];

/** Only classify the public acting cue, never the subject matter or an NPC's private motives. */
export function expressionForDirection(direction: string | undefined, available: ReadonlySet<string>): string | null {
    if (!direction) return null;
    const cue = direction.toLowerCase().replace(/\b(?:not|never|no longer|without)\s+(?:\w+ly\s+)?\w+/g, '');
    if (/\b(neutral|expressionless|impassive|deadpan)\b/.test(cue)) return null;
    for (const variant of EXPRESSION_VARIANTS) {
        if (available.has(variant.key) && variant.keywords.test(cue)) return variant.key;
    }
    // Old portrait sets used happy for laughter and excitement.
    if (available.has('happy') && /\b(laugh\w*|chuckl\w*|excit\w*|cheer\w*)\b/.test(cue)) return 'happy';
    return null;
}

export function expressionEditPrompt(mood: string): string {
    return `Edit the reference portrait. Keep exactly the same character or creature, identity, species, fur or hair, markings, clothing, accessories, framing, camera, background, lighting, and art style. Change only the facial expression to: ${mood}. One portrait, no text, no collage.`;
}
