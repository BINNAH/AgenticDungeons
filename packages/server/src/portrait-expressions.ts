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
        mood: 'head thrown back laughing heartily from a lively angled view, eyes squeezed happily shut, wide open-mouthed laugh, shoulders lifted and body leaning back in mirth, gesturing joyfully or clutching their chest, lively warm golden lighting',
        keywords: /\b(laugh\w*|chuckl\w*|giggl\w*|amused|amusement|cackl\w*|snicker\w*|chortl\w*|mirth\w*|jovial|cracking up)\b/i,
    },
    {
        key: 'excited',
        label: 'Excited',
        mood: 'leaning eagerly forward toward the viewer from an energetic dynamic angle, wide sparkling eager gaze, huge beaming open grin, pumped-up celebratory posture raising arms or brandishing any held weapon or prop enthusiastically, bright warm key light',
        keywords: /\b(excit\w*|eager\w*|enthusias\w*|elated|cheer\w*|celebrat\w*|thrill\w*|gleeful\w*|exuberan\w*|triumph\w*|beaming|ecstatic)\b/i,
    },
    {
        key: 'happy',
        label: 'Happy',
        mood: 'warm relaxed three-quarter turn toward the viewer, gentle head tilt, genuine welcoming smile, soft crinkled eyes, open comfortable posture casually resting or gesturing with any held prop, soft golden glow',
        keywords: /\b(smil\w*|grin\w*|happy|joy\w*|warm\w*|friendly|grateful|relieved|hug\w*|toast\w*|thank\w*|pleased|fond\w*|kind\w*|gentle|genial|affection\w*|delight\w*|bright\w*|hearty)\b/i,
    },
    {
        key: 'sad',
        label: 'Sad',
        mood: 'turned slightly away with head bowed low, hunched slumped posture, heavy-lidded downcast gaze looking down, deeply downturned mouth, arms and any held weapon or prop drooping heavily, cooler muted dim lighting',
        keywords: /\b(sad\w*|sorrow\w*|mourn\w*|grie\w*|cry\w*|cries|tearful|dejected|disappointed|somber|melanchol\w*|regret\w*|remorse\w*|wistful\w*|solemn\w*|forlorn|heartbroken|weary|wearily|defeated|resigned|bleak|heavy[- ]hearted|glum\w*)\b/i,
    },
    {
        key: 'angry',
        label: 'Angry',
        mood: 'lunging or leaning aggressively forward from a dramatic low angle, chin lowered, fierce piercing glare, deep scowl with clenched or snarling jaw, threateningly raising or brandishing any held weapon or prop forward in warning, dramatic high-contrast rim light',
        keywords: /\b(angry|anger|furious|fury|rage|raging|irate|annoyed|impatient|threaten\w*|intimidat\w*|seeth\w*|growl\w*|snarl\w*|glar\w*|glower\w*|scowl\w*|hostil\w*|livid|incensed|indignan\w*|enraged|fuming|bellow\w*|bark(?:ing|ed)|venom\w*|wrath\w*|harsh\w*|snapp\w*|bitter\w*|irritat\w*|cross(?:ly)?|icy|icily|cold(?:ly)?|dangerous\w*|menac\w*|deadly|lethal|murderous)\b/i,
    },
    {
        key: 'scared',
        label: 'Scared',
        mood: 'recoiling sharply backward with shoulders hunched defensively from a slightly high tense angle, wide panicked gaze glancing warily aside, open-mouthed grimace of alarm, pulling limbs or any held prop defensively up in front of their chest, cold low-key shadow',
        keywords: /\b(scar\w*|afraid|fear\w*|fright\w*|terrif\w*|panic\w*|nervous|anxious|worried|concerned|uneasy|alarm\w*|dread\w*|trembl\w*|shaken|frantic\w*|timid\w*|cower\w*|tense|apprehensiv\w*|spooked|rattled|jumpy)\b/i,
    },
    {
        key: 'surprised',
        label: 'Surprised',
        mood: 'jolting backward in sudden shock from a lively tilted angle, eyebrows shot high, wide startled gaze, jaw dropped open in a gasp, hands or limbs flung up or clutching any held prop in alarm, crisp bright highlight',
        keywords: /\b(surpris\w*|astonish\w*|shock\w*|startl\w*|awe|awestruck|wonder|stunn\w*|amaze\w*|gasp\w*|flabbergast\w*|wide[- ]eyed|taken aback|dumbfound\w*|aghast|disbelief)\b/i,
    },
    {
        key: 'confused',
        label: 'Confused',
        mood: 'pronounced quizzical head tilt to one side from an off-center angle, uneven knitted brows, puzzled squinting gaze, crooked pursed mouth, baffled posture with a hesitant questioning gesture or hand raised near chin or head',
        keywords: /\b(confus\w*|puzzl\w*|bewilder\w*|perplex\w*|uncertain|baffl\w*|bemus\w*|stumped|mystif\w*|unsure|hesitan\w*|frowning|squinting|awkward\w*)\b/i,
    },
    {
        key: 'thoughtful',
        label: 'Thoughtful',
        mood: 'turned three-quarters in quiet contemplation, chin angled thoughtfully or resting lightly on a hand if natural, reflective gaze drifting upward and off-camera, calm closed pensive mouth, moody dramatic side lighting',
        keywords: /\b(thoughtful|pensive|ponder\w*|contemplat\w*|reflective|hushed|ominous|mysterious|musing|brooding|cryptic|measured|studying|calculating|considering|faraway)\b/i,
    },
    {
        key: 'skeptical',
        label: 'Skeptical',
        mood: 'leaning back coolly at an angled three-quarter stance, sharp sidelong side-eye glance back at the viewer, one eyebrow arched high, wry lopsided smirk or unimpressed frown, arms folded or casually leaning on any held prop, cool crisp side shadow',
        keywords: /\b(s[ck]epti\w*|dubious|doubtful|suspicious|incredulous|wry\w*|sarcastic|unimpressed|unamused|dry|drily|dryly|flat|flatly|unconvinced|cynic\w*|disapprov\w*|judg\w*|raised brow|raising a brow|eyebrow raised|scoff\w*|dismissiv\w*|pointed\w*|boring into|side[- ]eye|disbelie\w*)\b/i,
    },
    {
        key: 'determined',
        label: 'Determined',
        mood: 'bold heroic three-quarter battle-ready stance from a slightly low angle, chin lifted, fierce steady focused gaze straight ahead, firm set jaw, squaring shoulders and gripping any held weapon or prop firmly at the ready, strong dramatic rim light',
        keywords: /\b(determin\w*|resolute|confident|defiant|stern|firm\w*|focused|urgent|serious\w*|grim\w*|steely|fierce\w*|bold\w*|steady|steadfast|unyielding|hard as|resolved|commanding|authoritative|grave(?:ly)?|earnest\w*|gruff\w*)\b/i,
    },
    {
        key: 'hurt',
        label: 'Wounded',
        mood: 'hunched and staggered sideways in physical pain from a tilted dramatic angle, wincing tightly with narrowed pained gaze and clenched-teeth grimace, bracing themselves or clutching an aching shoulder while leaning heavily on any prop, stark dramatic shadow, no new scars or changes to clothing',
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

export function expressionEditPrompt(mood: string, traits?: string): string {
    const keepTraits = traits?.trim() ? ` Preserve these exact visual traits: ${traits.trim()}.` : '';
    return `A brand-new dynamic character portrait of the character or creature from image 1 reposed in a completely different camera angle, posture, and active body language: ${mood}. Actively repose the head, torso, shoulders, limbs, and any held weapon or prop to act out the emotion rather than repeating the static pose of image 1. Keep the exact same character identity, species, facial anatomy, skin or fur or hair, markings, distinctive features, clothing, gear, art style, and matching environment from image 1 without adding or removing permanent traits.${keepTraits} Make the pose and expression unmistakably lively and readable even as a small avatar. Single portrait, no text, no collage.`;
}
