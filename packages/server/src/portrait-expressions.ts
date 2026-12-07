/** Browser-safe portrait vocabulary. Acting cues are saved with the dialogue, so replay is deterministic. */
export interface PortraitVariantDef {
    key: string;
    label: string;
    mood: string;
    keywords: RegExp;
}

export const MAIN_VARIANT: PortraitVariantDef = {
    key: 'main', label: 'Neutral', mood: 'calm, attentive neutral expression, poised upright posture', keywords: /$^/,
};

/** Eleven emotions plus neutral; wounded remains a separate, backwards-compatible condition. */
export const EXPRESSION_VARIANTS: PortraitVariantDef[] = [
    {
        key: 'laughing',
        label: 'Laughing',
        mood: 'head tilted slightly back and to the side, eyes squeezed joyfully shut into happy crescents, wide open-mouthed hearty laugh, cheeks raised high, lively warm golden glow',
        keywords: /\b(laugh\w*|chuckl\w*|giggl\w*|amused|amusement|cackl\w*|snicker\w*|chortl\w*|mirth\w*|jovial|cracking up)\b/i,
    },
    {
        key: 'excited',
        label: 'Excited',
        mood: 'leaning eagerly forward toward the viewer, energized lifted posture, wide sparkling eager gaze, eyebrows raised high, huge beaming open grin, bright warm key light',
        keywords: /\b(excit\w*|eager\w*|enthusias\w*|elated|cheer\w*|celebrat\w*|thrill\w*|gleeful\w*|exuberan\w*|triumph\w*|beaming|ecstatic)\b/i,
    },
    {
        key: 'happy',
        label: 'Happy',
        mood: 'relaxed slight head tilt, eased open posture, warm genuine smile, soft crinkled eyes, gentle inviting warm glow',
        keywords: /\b(smil\w*|grin\w*|happy|joy\w*|warm\w*|friendly|grateful|relieved|hug\w*|toast\w*|thank\w*|pleased|fond\w*|kind\w*|gentle|genial|affection\w*|delight\w*|bright\w*|hearty)\b/i,
    },
    {
        key: 'sad',
        label: 'Sad',
        mood: 'head bowed downward, hunched slumped posture, heavy-lidded downcast gaze looking down and away, inner brows drawn up in sorrow, deeply downturned mouth, cooler muted shadow',
        keywords: /\b(sad\w*|sorrow\w*|mourn\w*|grie\w*|cry\w*|cries|tearful|dejected|disappointed|somber|melanchol\w*|regret\w*|remorse\w*|wistful\w*|solemn\w*|forlorn|heartbroken|weary|wearily|defeated|resigned|bleak|heavy[- ]hearted|glum\w*)\b/i,
    },
    {
        key: 'angry',
        label: 'Angry',
        mood: 'leaning forward aggressively with chin lowered, tense braced posture, fierce piercing glare locked on the viewer, heavily furrowed brow, deep scowl with clenched or snarling jaw, dramatic high-contrast rim light',
        keywords: /\b(angry|anger|furious|fury|rage|raging|irate|annoyed|impatient|threaten\w*|intimidat\w*|seeth\w*|growl\w*|snarl\w*|glar\w*|glower\w*|scowl\w*|hostil\w*|livid|incensed|indignan\w*|enraged|fuming|bellow\w*|bark(?:ing|ed)|venom\w*|wrath\w*|harsh\w*|snapp\w*|bitter\w*|irritat\w*|cross(?:ly)?|icy|icily|cold(?:ly)?|dangerous\w*|menac\w*|deadly|lethal|murderous)\b/i,
    },
    {
        key: 'scared',
        label: 'Scared',
        mood: 'recoiling backward defensively with hunched tense posture, head pulled back, wide panicked gaze glancing warily aside, raised anxious brows, trembling open-mouthed grimace of alarm, cold low-key shadow',
        keywords: /\b(scar\w*|afraid|fear\w*|fright\w*|terrif\w*|panic\w*|nervous|anxious|worried|concerned|uneasy|alarm\w*|dread\w*|trembl\w*|shaken|frantic\w*|timid\w*|cower\w*|tense|apprehensiv\w*|spooked|rattled|jumpy)\b/i,
    },
    {
        key: 'surprised',
        label: 'Surprised',
        mood: 'jolting back slightly with head raised upright, eyebrows shot way up, wide startled gaze, jaw clearly dropped open in a gasp, crisp sudden highlight',
        keywords: /\b(surpris\w*|astonish\w*|shock\w*|startl\w*|awe|awestruck|wonder|stunn\w*|amaze\w*|gasp\w*|flabbergast\w*|wide[- ]eyed|taken aback|dumbfound\w*|aghast|disbelief)\b/i,
    },
    {
        key: 'confused',
        label: 'Confused',
        mood: 'pronounced quizzical head tilt to one side, uneven knitted brows, puzzled squinting gaze slightly askew, lips pursed or crooked to one side in bewilderment',
        keywords: /\b(confus\w*|puzzl\w*|bewilder\w*|perplex\w*|uncertain|baffl\w*|bemus\w*|stumped|mystif\w*|unsure|hesitan\w*|frowning|squinting)\b/i,
    },
    {
        key: 'thoughtful',
        label: 'Thoughtful',
        mood: 'head turned slightly three-quarters with chin angled in contemplation, reflective gaze drifting upward and off to the side, calm closed pensive mouth, quiet moody side lighting',
        keywords: /\b(thoughtful|pensive|ponder\w*|contemplat\w*|reflective|hushed|ominous|mysterious|musing|brooding|cryptic|measured|studying|calculating|considering|faraway)\b/i,
    },
    {
        key: 'skeptical',
        label: 'Skeptical',
        mood: 'head angled slightly away in a cool unimpressed posture, sharp sidelong side-eye glance back at the viewer, one eyebrow arched high while the other lowers, wry lopsided smirk or flat doubtful frown',
        keywords: /\b(s[ck]epti\w*|dubious|doubtful|suspicious|incredulous|wry\w*|sarcastic|unimpressed|unamused|dry|drily|dryly|flat|flatly|unconvinced|cynic\w*|disapprov\w*|judg\w*|raised brow|raising a brow|eyebrow raised|scoff\w*|dismissiv\w*|pointed\w*|boring into|side[- ]eye)\b/i,
    },
    {
        key: 'determined',
        label: 'Determined',
        mood: 'chin lifted in a bold heroic three-quarter angle, squared confident posture, fierce steady focused gaze straight ahead, firm set jaw and resolute brow, strong dramatic rim light',
        keywords: /\b(determin\w*|resolute|confident|defiant|stern|firm\w*|focused|urgent|serious\w*|grim\w*|steely|fierce\w*|bold\w*|steady|steadfast|unyielding|hard as|resolved|commanding|authoritative|grave\w*|earnest\w*|gruff\w*)\b/i,
    },
    {
        key: 'hurt',
        label: 'Wounded',
        mood: 'head tilted and hunched inward in physical pain, labored exhausted posture, wincing tightly with narrowed pained gaze and clenched teeth grimace, stark dramatic shadow, no new scars or changes to clothing',
        keywords: /\b(pained|winc\w*|grimac\w*|hurt|wounded|groan\w*|agony|exhausted|strained|bleeding|weakly)\b/i,
    },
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
    return `Edit the reference portrait into a lively, unmistakable expressive variation of the exact same character or creature. Keep the same identity, species, face structure, fur or hair, markings, permanent traits (such as eyepatches, scars, or horns), clothing, accessories, setting, and art style. Actively change the facial expression, head angle, gaze direction, and upper-body posture to fit the emotion, with a subtle mood-appropriate lighting shift: ${mood}. Make the expression vivid and immediately readable even as a small avatar. Single portrait, no text, no collage.`;
}
