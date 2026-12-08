/**
 * Fast, deterministic voice trait inference (gender and vocal archetypes) for
 * improvised NPCs from their portrait appearance, name, stage directions, and
 * surrounding DM narration. Keeps TTS voices aligned with generated portraits
 * without adding extra LLM latency during live streaming.
 */
import type { TtsVoice } from './index';

export type InferredGender = 'male' | 'female';
export type VoiceArchetype = 'creature' | 'elder' | 'young' | 'gruff' | 'noble' | 'mystic';

export interface InferredVoiceTraits {
    gender?: InferredGender;
    archetypes: VoiceArchetype[];
}

const STOP_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'at', 'by', 'to', 'old', 'young', 'little', 'big']);

const EXPLICIT_FEMALE_NOUNS = new Set([
    'woman', 'women', 'female', 'girl', 'girls', 'lady', 'ladies', 'dame', 'madam', 'madame',
    'mistress', 'miss', 'mrs', 'matron', 'maiden', 'damsel', 'lass', 'lassie', 'wench',
    'barmaid', 'milkmaid', 'handmaid', 'handmaiden', 'housemaid', 'maid', 'washerwoman',
    'fishwife', 'midwife', 'wife', 'widow', 'mother', 'mom', 'mama', 'grandmother', 'grandma',
    'granny', 'nana', 'aunt', 'auntie', 'sister', 'daughter', 'niece', 'bride', 'queen',
    'princess', 'empress', 'duchess', 'countess', 'baroness', 'viscountess', 'marchioness',
    'priestess', 'abbess', 'nun', 'sorceress', 'enchantress', 'witch', 'hag', 'crone',
    'huntress', 'waitress', 'actress', 'stewardess', 'seamstress', 'shepherdess', 'hostess',
    'goddess', 'valkyrie', 'siren', 'dryad', 'nymph', 'banshee', 'succubus', 'matriarch',
    'noblewoman', 'craftswoman', 'townswoman', 'countrywoman', 'horsewoman', 'madwoman',
    'farmwoman', 'feminine',
]);

const EXPLICIT_MALE_NOUNS = new Set([
    'man', 'men', 'male', 'boy', 'boys', 'lad', 'laddie', 'lord', 'lords', 'sir', 'mister', 'mr',
    'gentleman', 'gentlemen', 'gent', 'fellow', 'chap', 'bloke', 'guy', 'husband', 'widower',
    'father', 'dad', 'papa', 'grandfather', 'grandpa', 'gramps', 'uncle', 'brother', 'son',
    'nephew', 'groom', 'king', 'prince', 'emperor', 'duke', 'baron', 'viscount', 'marquess',
    'marquis', 'earl', 'friar', 'abbot', 'patriarch', 'fisherman', 'woodsman', 'watchman',
    'huntsman', 'boatman', 'ferryman', 'stableman', 'tradesman', 'craftsman', 'craftsmen',
    'townsman', 'nobleman', 'horseman', 'highwayman', 'footman', 'guardsman', 'swordsman',
    'bowman', 'marksman', 'barman', 'madman', 'masculine',
]);

const FEMALE_PRONOUNS = new Set(['she', 'her', 'hers', 'herself']);
const MALE_PRONOUNS = new Set(['he', 'him', 'his', 'himself']);

const FEMALE_VISUAL_CUES = new Set(['bodice', 'corset', 'gown', 'kirtle', 'sundress']);
const MALE_VISUAL_CUES = new Set([
    'beard', 'bearded', 'mustache', 'moustache', 'mustachioed', 'goatee',
    'stubble', 'stubbled', 'sideburns', 'muttonchops',
]);

// Unambiguous classic English and fantasy first names (strictly excludes unisex names).
const FEMALE_FIRST_NAMES = new Set([
    'abigail', 'ada', 'agnes', 'alice', 'amelia', 'anna', 'anne', 'annie', 'astrid', 'aurelia',
    'beatrice', 'bertha', 'bess', 'bessie', 'beth', 'betty', 'bonnie', 'bridget', 'brunhilde',
    'camilla', 'catherine', 'celeste', 'charlotte', 'chloe', 'clara', 'constance', 'cora', 'cordelia',
    'daisy', 'diana', 'dorothy', 'edith', 'eleanor', 'elena', 'elizabeth', 'ella', 'elsa', 'emily',
    'emma', 'esmeralda', 'esther', 'eva', 'evelyn', 'fiona', 'flora', 'freya', 'genevieve', 'gertrude',
    'grace', 'greta', 'gretel', 'gwendolyn', 'hannah', 'harriet', 'hattie', 'hazel', 'helen', 'helena',
    'helga', 'hilda', 'holly', 'ida', 'ingrid', 'irene', 'iris', 'isabel', 'isabella', 'isolde', 'ivy',
    'jane', 'jasmine', 'jean', 'jennifer', 'jenny', 'jessica', 'joan', 'josephine', 'judith', 'julia',
    'juliet', 'kate', 'katherine', 'katie', 'laura', 'lilith', 'lillian', 'lily', 'louise', 'lucy',
    'lydia', 'lyra', 'mabel', 'madeline', 'maeve', 'maggie', 'maisie', 'margaret', 'maria', 'marie',
    'martha', 'mary', 'mathilda', 'matilda', 'maude', 'millicent', 'millie', 'mirabel', 'miriam',
    'molly', 'morgana', 'nancy', 'naomi', 'nell', 'nellie', 'nora', 'olivia', 'ophelia', 'patricia',
    'pearl', 'peggy', 'penelope', 'phoebe', 'polly', 'poppy', 'prudence', 'rachel', 'rebecca', 'rosa',
    'rosalind', 'rose', 'rowena', 'ruby', 'ruth', 'sadie', 'sally', 'sara', 'sarah', 'seraphina',
    'sophia', 'sophie', 'stella', 'susan', 'sybil', 'sylvia', 'tabitha', 'tessa', 'tilly', 'valeria',
    'vera', 'victoria', 'violet', 'vivian', 'wendy', 'willa', 'winifred', 'winnie', 'zoe',
]);

const MALE_FIRST_NAMES = new Set([
    'aaron', 'abel', 'abraham', 'adam', 'adrian', 'alaric', 'albert', 'aldric', 'alec', 'alexander',
    'alfred', 'alistair', 'andrew', 'anthony', 'arthur', 'balthazar', 'barnaby', 'bartholomew',
    'benjamin', 'bernard', 'boris', 'bram', 'brandon', 'brian', 'bruno', 'caleb', 'calvin', 'carl',
    'cedric', 'charles', 'christopher', 'clarence', 'claude', 'clifford', 'colin', 'conrad',
    'cornelius', 'cyrus', 'damian', 'daniel', 'darius', 'david', 'dennis', 'derek', 'desmond',
    'donald', 'dorian', 'douglas', 'duncan', 'edgar', 'edmund', 'edward', 'edwin', 'elias', 'elijah',
    'emmett', 'eric', 'ernest', 'ethan', 'eugene', 'ewan', 'ezra', 'felix', 'fergus', 'finn', 'frank',
    'frederick', 'gabriel', 'gareth', 'garrett', 'gavin', 'george', 'gerald', 'gideon', 'gilbert',
    'gordon', 'graham', 'grant', 'gregory', 'harold', 'harrison', 'harry', 'harvey', 'hector', 'henry',
    'herbert', 'herman', 'horace', 'howard', 'hugh', 'hugo', 'humphrey', 'ian', 'igor', 'isaac',
    'ivan', 'jack', 'jacob', 'james', 'jasper', 'jeffrey', 'jeremy', 'jerome', 'joel', 'john',
    'jonah', 'jonathan', 'joseph', 'joshua', 'julian', 'justin', 'karl', 'keith', 'kenneth', 'kevin',
    'lance', 'lawrence', 'leo', 'leon', 'leonard', 'leopold', 'lewis', 'liam', 'lionel', 'lloyd',
    'louis', 'lucas', 'luke', 'luther', 'magnus', 'malcolm', 'marcus', 'martin', 'matthew', 'maurice',
    'maxwell', 'melvin', 'michael', 'miles', 'milo', 'mortimer', 'nathan', 'nathaniel', 'neil',
    'nicholas', 'nigel', 'noah', 'norman', 'oliver', 'orlando', 'oscar', 'oswald', 'oswin', 'otis',
    'otto', 'owen', 'patrick', 'paul', 'percival', 'percy', 'peter', 'philip', 'phillip', 'pierce',
    'quentin', 'ralph', 'randall', 'raymond', 'reginald', 'reuben', 'richard', 'robert', 'roderick',
    'rodney', 'roger', 'roland', 'ronald', 'rupert', 'russell', 'samuel', 'sebastian', 'seth',
    'seymour', 'shane', 'silas', 'simon', 'solomon', 'spencer', 'stanley', 'stephen', 'steven',
    'stewart', 'stuart', 'sullivan', 'sylvester', 'terence', 'theodore', 'thomas', 'timothy',
    'tobias', 'toby', 'travis', 'trevor', 'tristan', 'ulric', 'victor', 'viktor', 'vincent', 'virgil',
    'walter', 'warren', 'wayne', 'wesley', 'wilbur', 'wilfred', 'william', 'winston', 'wyatt',
    'xavier', 'zachary',
]);

const ARCHETYPE_PATTERNS: Record<VoiceArchetype, RegExp> = {
    creature: /\b(goblin|kobold|imp|orc|troll|ogre|gnoll|bugbear|skeleton|zombie|ghoul|demon|devil|dragon|lizardfolk|gremlin|fiend|monster|raspy|skitter)\b/i,
    elder: /\b(elder|elderly|old|aged|ancient|wrinkled|grey[- ]haired|gray[- ]haired|silver[- ]haired|white[- ]haired|sixties|seventies|eighties|grandma|grandpa|grandmother|grandfather|crone|hag|matron|patriarch|weathered)\b/i,
    young: /\b(young|youth|youthful|teen|teenage|boy|girl|lad|lass|child|kid|twenties|apprentice|urchin|bright|eager)\b/i,
    gruff: /\b(gruff|gravelly|burly|grizzled|scarred|blacksmith|smith|guard|militia|mercenary|soldier|bandit|thug|brawler|captain|warrior|farmer|gritty)\b/i,
    noble: /\b(noble|lord|lady|king|queen|prince|princess|duke|duchess|baron|baroness|countess|aristocrat|aristocratic|refined|royal|magistrate|mayor)\b/i,
    mystic: /\b(mystic|wizard|mage|sorcerer|sorceress|witch|oracle|seer|alchemist|cleric|priest|priestess|druid|shaman|sage|scholar|archmage|enchantress|ethereal|otherworldly)\b/i,
};

const VOICE_ARCHETYPE_PATTERNS: Record<VoiceArchetype, RegExp> = {
    creature: /\b(creature|raspy|skitter|scratchy|pinched)\b/i,
    elder: /\b(elder|elderly|60s|70s|sage)\b/i,
    young: /\b(young|bright|early 20s|20s)\b/i,
    gruff: /\b(gruff|gravelly|gritty|raspy|battle[- ]worn)\b/i,
    noble: /\b(noble|aristocratic|refined|authoritative)\b/i,
    mystic: /\b(mystic|airy|serene|otherworldly|sage|scholarly)\b/i,
};

const DIALOGUE_LINE_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*([^*\n:!?]{1,48})(:)?\*\*|__([^_\n:!?]{1,48})(:)?__)/;
const MOOD_TAG_RE = /^\[([a-zA-Z]{2,20})\]/;
const DIR_TAG_RE = /^(?:\*\(([^*\n()]{1,80})(\)\*|\):\*)|_\(([^_\n()]{1,80})(\)_|\):_))/;

/** Strip possessive references ("farmer's", "king's") so they don't project gender onto the subject. */
function stripPossessives(text: string): string {
    return text.replace(/\b[a-z]+['’]s\b/gi, ' ');
}

function tokenizeWords(text: string): string[] {
    return stripPossessives(text)
        .toLowerCase()
        .replace(/[^a-z0-9'\u2019-]+/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .flatMap(w => (w.includes('-') ? [w, ...w.split('-').filter(Boolean)] : [w]));
}

function distinctiveWords(name: string): string[] {
    return name
        .toLowerCase()
        .split(/[^a-z0-9']+/)
        .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Infer gender from an NPC's name (explicit titles/roles first, then unambiguous first names). */
export function inferGenderFromName(name: string): { gender: InferredGender; strength: 'explicit' | 'name' } | null {
    const clean = name.trim();
    if (!clean) return null;
    if (/\bma['’]am\b/i.test(clean)) return { gender: 'female', strength: 'explicit' };

    const stripped = stripPossessives(clean);
    const tokens = tokenizeWords(clean);
    let explicitMale = 0;
    let explicitFemale = 0;

    if (/^(?:the\s+)?count\b/i.test(stripped.trim()) || /\bcount\s+[a-z]{2,}\b/i.test(stripped)) {
        explicitMale += 1;
    }

    for (const token of tokens) {
        if (EXPLICIT_FEMALE_NOUNS.has(token)) explicitFemale += 1;
        else if (EXPLICIT_MALE_NOUNS.has(token)) explicitMale += 1;
    }
    if (explicitFemale > explicitMale) return { gender: 'female', strength: 'explicit' };
    if (explicitMale > explicitFemale) return { gender: 'male', strength: 'explicit' };

    let nameMale = 0;
    let nameFemale = 0;
    for (const token of tokens) {
        if (FEMALE_FIRST_NAMES.has(token)) nameFemale += 1;
        else if (MALE_FIRST_NAMES.has(token)) nameMale += 1;
    }
    if (nameFemale > nameMale) return { gender: 'female', strength: 'name' };
    if (nameMale > nameFemale) return { gender: 'male', strength: 'name' };
    return null;
}

/** Score a single-subject portrait description or focused narrative snippet for gender cues. */
export function inferGenderFromAppearance(text: string): InferredGender | null {
    if (!text?.trim()) return null;
    // Drop negated facial hair phrases ("without a beard", "no mustache").
    const cleaned = text.replace(
        /\b(?:no|without|lacking)\s+(?:a\s+|any\s+)?(?:beard|mustache|moustache|goatee|stubble|facial\s+hair)\b/gi,
        ' ',
    );
    const tokens = tokenizeWords(cleaned);
    let male = 0;
    let female = 0;

    for (const token of tokens) {
        if (EXPLICIT_FEMALE_NOUNS.has(token)) female += 4;
        else if (EXPLICIT_MALE_NOUNS.has(token)) male += 4;
        else if (FEMALE_PRONOUNS.has(token)) female += 3;
        else if (MALE_PRONOUNS.has(token)) male += 3;
        else if (FEMALE_VISUAL_CUES.has(token)) female += 2;
        else if (MALE_VISUAL_CUES.has(token)) male += 2;
    }

    if (male > female) return 'male';
    if (female > male) return 'female';
    return null;
}

interface ParsedDialogueLine {
    speaker: string;
    direction?: string;
}

function parseDialogueLine(line: string): ParsedDialogueLine | null {
    const start = DIALOGUE_LINE_RE.exec(line);
    if (!start) return null;
    const speaker = (start[1] ?? start[3] ?? '').trim();
    if (!speaker) return null;
    let hasColon = Boolean(start[2] ?? start[4]);
    let direction: string | undefined;
    let seenMood = false;
    let rest = line.slice(start[0].length);
    while (true) {
        rest = rest.replace(/^[ \t]+/, '');
        if (!hasColon && rest[0] === ':') { hasColon = true; rest = rest.slice(1); continue; }
        if (!seenMood) {
            const mood = MOOD_TAG_RE.exec(rest);
            if (mood) { seenMood = true; rest = rest.slice(mood[0].length); continue; }
        }
        if (direction === undefined) {
            const dir = DIR_TAG_RE.exec(rest);
            if (dir) {
                const closing = dir[2] ?? dir[4] ?? '';
                if (closing.startsWith('):')) {
                    if (hasColon) return null;
                    hasColon = true;
                }
                direction = (dir[1] ?? dir[3] ?? '').replace(/\s+/g, ' ').trim() || undefined;
                rest = rest.slice(dir[0].length);
                continue;
            }
        }
        break;
    }
    if (!hasColon || (!rest.startsWith('"') && !rest.startsWith('“'))) return null;
    return { speaker, direction };
}

function splitSentences(text: string): string[] {
    return text
        .replace(/\s+/g, ' ')
        .trim()
        .split(/(?<=[.!?]["'”’)\]]?)\s+/)
        .map(s => s.trim())
        .filter(Boolean);
}

function buildNameMatcher(names: readonly string[]): RegExp | null {
    const escaped = [...new Set(
        names
            .map(n => n.trim().toLowerCase())
            .filter(n => n.length >= 2),
    )].map(escapeRegExp);
    if (!escaped.length) return null;
    return new RegExp(`\\b(?:${escaped.join('|')})\\b`, 'i');
}

function speakerMatches(candidate: string, targetLower: string): boolean {
    const lower = candidate.trim().toLowerCase();
    if (!lower) return false;
    if (lower === targetLower) return true;
    const base = lower.replace(/\s+\d+$/, '');
    const targetBase = targetLower.replace(/\s+\d+$/, '');
    return base === targetBase;
}

/**
 * Infer gender for an improvised NPC from DM narration surrounding their
 * dialogue lines and stage directions, avoiding pronouns belonging to PCs or
 * other named NPCs in the scene.
 */
export function inferGenderFromNarration(
    speaker: string,
    narrationText: string,
    opts: { direction?: string; otherNames?: readonly string[] } = {},
): InferredGender | null {
    // 1. Direct stage direction on the current spoken line is always about this speaker.
    if (opts.direction) {
        const fromDir = inferGenderFromAppearance(opts.direction);
        if (fromDir) return fromDir;
    }
    if (!narrationText?.trim()) return null;

    const targetLower = speaker.trim().toLowerCase();
    const targetWords = distinctiveWords(speaker);
    const targetWordRe = buildNameMatcher([speaker, ...targetWords]);

    // Parse lines while skipping fenced code blocks.
    const rawLines = narrationText.split('\n');
    const parsed: ({ kind: 'dialogue'; speaker: string; direction?: string } | { kind: 'narration'; text: string } | { kind: 'blank' })[] = [];
    let inFence = false;
    const otherSpeakerNames = new Set<string>(opts.otherNames ?? []);

    for (const line of rawLines) {
        if (/^[ \t]*```/.test(line)) {
            inFence = !inFence;
            parsed.push({ kind: 'blank' });
            continue;
        }
        if (inFence) {
            parsed.push({ kind: 'blank' });
            continue;
        }
        if (!line.trim()) {
            parsed.push({ kind: 'blank' });
            continue;
        }
        const dlg = parseDialogueLine(line);
        if (dlg) {
            parsed.push({ kind: 'dialogue', ...dlg });
            if (!speakerMatches(dlg.speaker, targetLower)) {
                otherSpeakerNames.add(dlg.speaker);
            }
        } else {
            parsed.push({ kind: 'narration', text: line.trim() });
        }
    }

    // Build a matcher for other characters' names (excluding words belonging to this speaker).
    const speakerTokenSet = new Set([targetLower, ...targetWords]);
    const otherTokens: string[] = [];
    for (const name of otherSpeakerNames) {
        const lower = name.trim().toLowerCase();
        if (!lower || speakerMatches(lower, targetLower)) continue;
        otherTokens.push(lower);
        // Also add single first/distinctive names of other characters (e.g. "Aria", "Maren", "Brin").
        for (const w of distinctiveWords(lower)) {
            if (!speakerTokenSet.has(w)) otherTokens.push(w);
        }
    }
    const otherNameRe = buildNameMatcher(otherTokens);

    const mentionsOther = (sentence: string): boolean => Boolean(otherNameRe?.test(sentence));
    const mentionsTarget = (sentence: string): boolean => Boolean(targetWordRe?.test(sentence));

    // 2. Check own stage directions in the narration for this speaker.
    for (const item of parsed) {
        if (item.kind === 'dialogue' && speakerMatches(item.speaker, targetLower) && item.direction) {
            const g = inferGenderFromAppearance(item.direction);
            if (g) return g;
        }
    }

    // 3. Inspect narration immediately preceding and immediately following this speaker's dialogue lines.
    for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        if (item.kind !== 'dialogue' || !speakerMatches(item.speaker, targetLower)) continue;

        // Collect contiguous narration lines immediately before this dialogue line (skipping blank lines, stopping at another dialogue line).
        const beforeLines: string[] = [];
        for (let j = i - 1; j >= 0 && beforeLines.length < 3; j--) {
            const prev = parsed[j];
            if (prev.kind === 'dialogue') break;
            if (prev.kind === 'narration') beforeLines.unshift(prev.text);
        }

        if (beforeLines.length > 0) {
            const sentences = splitSentences(beforeLines.join(' '));
            // Walk forward to track whether a previous sentence introduced another character (so a following pronoun-only sentence isn't misattributed).
            let lastSubjectWasOther = false;
            const candidateSentences: string[] = [];
            for (const s of sentences) {
                const hasOther = mentionsOther(s);
                const hasTarget = mentionsTarget(s);
                if (hasOther && !hasTarget) {
                    lastSubjectWasOther = true;
                    continue;
                }
                const startsWithPronoun = /^(?:he|she|his|her|they|their)\b/i.test(s);
                if (startsWithPronoun && lastSubjectWasOther && !hasTarget) {
                    continue;
                }
                lastSubjectWasOther = false;
                if (!hasOther) {
                    candidateSentences.push(s);
                } else if (hasTarget) {
                    // Sentence mentions both another character and this speaker: prefer explicit nouns near the speaker rather than ambiguous pronouns.
                    const strippedPronouns = s.replace(/\b(?:he|him|his|himself|she|her|hers|herself)\b/gi, ' ');
                    const explicit = inferGenderFromAppearance(strippedPronouns);
                    if (explicit) return explicit;
                }
            }
            // Prefer the last 1-2 clean sentences closest to the dialogue line.
            for (let k = candidateSentences.length - 1; k >= Math.max(0, candidateSentences.length - 2); k--) {
                const g = inferGenderFromAppearance(candidateSentences[k]);
                if (g) return g;
            }
        }

        // Also check the first sentence of narration immediately following this dialogue line (e.g. "**Stranger**: \"Halt!\"\nShe steps into the light.").
        for (let j = i + 1; j < parsed.length; j++) {
            const next = parsed[j];
            if (next.kind === 'blank') continue;
            if (next.kind === 'dialogue') break;
            const firstSentence = splitSentences(next.text)[0];
            if (firstSentence && !mentionsOther(firstSentence)) {
                const startsWithPronoun = /^(?:he|she|his|her)\b/i.test(firstSentence);
                if (startsWithPronoun || mentionsTarget(firstSentence)) {
                    const g = inferGenderFromAppearance(firstSentence);
                    if (g) return g;
                }
            }
            break;
        }
    }

    // 4. Fallback: scan any narration sentence that explicitly mentions this speaker without naming another character.
    if (targetWordRe) {
        const matchedSentences: string[] = [];
        for (const item of parsed) {
            if (item.kind !== 'narration') continue;
            for (const s of splitSentences(item.text)) {
                if (mentionsTarget(s) && !mentionsOther(s)) matchedSentences.push(s);
            }
        }
        if (matchedSentences.length > 0) {
            const g = inferGenderFromAppearance(matchedSentences.join(' '));
            if (g) return g;
        }
    }

    return null;
}

/** Detect soft vocal archetypes (creature, elder, young, gruff, noble, mystic) from character text. */
export function inferVoiceArchetypes(text: string): VoiceArchetype[] {
    if (!text?.trim()) return [];
    const found: VoiceArchetype[] = [];
    for (const [archetype, pattern] of Object.entries(ARCHETYPE_PATTERNS) as [VoiceArchetype, RegExp][]) {
        if (pattern.test(text)) found.push(archetype);
    }
    return found;
}

/** True when a provider voice's id or description matches a vocal archetype (e.g. Qwen3-TTS VoiceDesign profiles). */
export function voiceMatchesArchetype(voice: TtsVoice, archetype: VoiceArchetype): boolean {
    const haystack = `${voice.id.replace(/[_-]+/g, ' ')} ${voice.description ?? ''}`;
    return VOICE_ARCHETYPE_PATTERNS[archetype].test(haystack);
}

/**
 * Combine all available clues for an improvised NPC into gender + archetype traits.
 * Priority: existing portrait appearance > explicit gendered title/role in name >
 * narration & stage direction cues > unambiguous gendered first name.
 */
export function inferSpeakerVoiceTraits(input: {
    speaker: string;
    portraitAppearance?: string | null;
    direction?: string;
    contextText?: string;
    otherNames?: readonly string[];
}): InferredVoiceTraits {
    const fromPortrait = input.portraitAppearance ? inferGenderFromAppearance(input.portraitAppearance) : null;
    const fromName = inferGenderFromName(input.speaker);
    const fromNarration = !fromPortrait && fromName?.strength !== 'explicit'
        ? inferGenderFromNarration(input.speaker, input.contextText ?? '', {
            direction: input.direction,
            otherNames: input.otherNames,
        })
        : null;

    const gender = fromPortrait
        ?? (fromName?.strength === 'explicit' ? fromName.gender : undefined)
        ?? fromNarration
        ?? fromName?.gender
        ?? undefined;

    const archetypeText = [input.portraitAppearance ?? '', input.speaker, input.direction ?? '']
        .filter(Boolean)
        .join(' ');
    const archetypes = inferVoiceArchetypes(archetypeText);

    return {
        ...(gender ? { gender } : {}),
        archetypes,
    };
}
