/**
 * NPC brain — how enemies and AI-controlled allies choose their combat turns.
 *
 * The engine never calls an LLM. It asks an `NpcBrain` for a decision and
 * falls back to a built-in heuristic (a weighted-random attack) when the brain
 * is missing, returns null, or throws.
 *
 * Hosts that want LLM-driven NPCs implement `NpcBrain`. The prompts, system
 * messages, and tool schemas below are exported so every host asks the model
 * the same way: send `ENEMY_SYSTEM_PROMPT` + `buildEnemyPrompt(input)` with
 * `NPC_DECISION_TOOLS`, then pass the tool call to `parseNpcDecision`.
 */
import { Type } from '@sinclair/typebox';
import {
    effectiveFightingStyle, featurePoolId, getClassFeatures, getFeatureMaxUses,
    getFightingStyleDef, passivePerception, SAVE_PROFICIENCIES, SKILLS, skillModifier,
} from '../class-features';
import { canLevelUp, xpForNextLevel } from '../progression';
import { abilityModifier } from '../rules/character';
import { computeEffectiveAc } from '../rules/effects';
import type { AllyChattiness, CampaignCharacter, Enemy, GameState } from '../types';
import type { PublicVoteOption } from '../public-vote';
import type { SrdMonster } from '../srd';
import { getArmor, getSpell, getWeapon } from '../srd';

export const ALLY_CHATTINESS_MODES: readonly AllyChattiness[] = [
    'off',
    'combat_only',
    'addressed',
    'balanced',
    'lively',
];

export const DEFAULT_ALLY_CHATTINESS: AllyChattiness = 'addressed';

export function isAllyChattiness(value: unknown): value is AllyChattiness {
    return typeof value === 'string' && (ALLY_CHATTINESS_MODES as readonly string[]).includes(value);
}

export function effectiveAllyChattiness(state?: Pick<GameState, 'allyChattiness'> | null): AllyChattiness {
    return isAllyChattiness(state?.allyChattiness) ? state.allyChattiness : DEFAULT_ALLY_CHATTINESS;
}

/** Whether AI allies emit spoken combat callouts (Milestone 1). */
export function allyCombatSpeechAllowed(mode: AllyChattiness): boolean {
    return mode !== 'off';
}

/** Whether AI allies respond out of combat when addressed by name (Milestone 2). */
export function allyAddressedChatAllowed(mode: AllyChattiness): boolean {
    return mode === 'addressed' || mode === 'balanced' || mode === 'lively';
}

/** Automatic replies to DM narration are disabled, including for legacy campaign modes. */
export function allyProactiveChatAllowed(_mode: AllyChattiness): boolean {
    return false;
}

/**
 * Minimum completed human DM turns required since the last unprompted chime-in.
 * - `balanced`: 3 (at least 2 quiet human turns between chime-ins)
 * - `lively`: 2 (at least 1 quiet human turn between chime-ins)
 */
export function proactiveCooldownTurns(mode: AllyChattiness): number {
    if (mode === 'lively') return 2;
    if (mode === 'balanced') return 3;
    return Number.POSITIVE_INFINITY;
}

export function isProactiveCooldownReady(mode: AllyChattiness, turnsSinceLastChimeIn: number): boolean {
    return allyProactiveChatAllowed(mode) && turnsSinceLastChimeIn >= proactiveCooldownTurns(mode);
}

export interface NpcDecision {
    action: 'attack' | 'cast' | 'dodge' | 'dash' | 'disengage' | 'skip';
    target?: string;
    actionName?: string;  // monster action name (e.g. "Shortbow")
    spell?: string;       // spell name for cast action
    /** Short tabletop-style spoken declaration by an AI ally before rolling. */
    speech?: string;
    /** Optional 1-3 word acting cue for TTS delivery. */
    tone?: string;
}

export interface EnemyTurnInput {
    enemy: Enemy;
    monster?: SrdMonster;
    livingPCs: CampaignCharacter[];
    allyEnemies: Enemy[];
    round: number;
}

export interface AllyTurnInput {
    character: CampaignCharacter;
    livingEnemies: Enemy[];
    allyPCs: CampaignCharacter[];
    round: number;
}

/** Live game-state slice needed to show an ally's own active status accurately (never DM secrets). */
export type AllyCharacterState = Pick<GameState, 'raging' | 'conditions' | 'concentration' | 'activeEffects' | 'featureUses'>;

export interface AllyContextInput {
    character: CampaignCharacter;
    /** Recent player-visible transcript lines (never DM secrets or hidden notes). */
    recentTranscript: string[];
    /** Optional earlier session summary (from compaction) for long sessions. */
    sessionSummary?: string;
    /** Live character effects/conditions/feature uses for accurate own-sheet display. */
    characterState?: AllyCharacterState;
    locationName?: string;
    exits?: string[];
    npcsHere?: string[];
    lootHere?: string[];
    activeQuests?: string[];
    partyMembers?: string[];
}

export interface AllyChatInput extends AllyContextInput {
    speaker: string;
    message: string;
}

export interface AllyProactiveInput extends AllyContextInput {
    /** The DM narration that just finished. */
    dmMessage: string;
    chattiness: Extract<AllyChattiness, 'balanced' | 'lively'>;
    /** Player-visible notable beats from this turn (crits, fumbles, new location, close calls). */
    recentHighlights?: string[];
}

export const ALLY_EXPRESSIONS = [
    'neutral',
    'laughing',
    'excited',
    'happy',
    'sad',
    'angry',
    'scared',
    'surprised',
    'confused',
    'thoughtful',
    'skeptical',
    'determined',
] as const;

export type AllyExpression = (typeof ALLY_EXPRESSIONS)[number];

export interface AllyChatReply {
    /** `reply_to_party`: casual table-talk only (no DM turn needed). `reply_and_act`: also hand off to the DM. */
    mode: 'reply_to_party' | 'reply_and_act';
    text: string;
    tone?: string;
    /** Optional facial expression for the ally's chat portrait. */
    expression?: AllyExpression;
}

export interface AllyVoteInput extends AllyContextInput {
    question: string;
    context?: string;
    options: PublicVoteOption[];
    allowAbstain: boolean;
}

export interface AllyVoteChoice {
    /** Chosen option id, or null to abstain. */
    optionId: string | null;
    /** Optional brief 1-sentence reason shown publicly with their ballot. */
    reason?: string;
}

export interface NpcBrain {
    /** Decide an enemy's turn. Return null to use the engine's fallback attack. */
    decideEnemyAction(input: EnemyTurnInput): Promise<NpcDecision | null>;
    /** Decide an AI-controlled party ally's turn. Return null to use the fallback attack. */
    decideAllyAction(input: AllyTurnInput): Promise<NpcDecision | null>;
    /** Respond out-of-combat when a player directly addresses an AI ally. Return null to stay quiet. */
    respondAsAlly?(input: AllyChatInput): Promise<AllyChatReply | null>;
    /** Optionally chime in after a human-initiated DM turn finishes. Return null to stay quiet. */
    respondProactivelyAsAlly?(input: AllyProactiveInput): Promise<AllyChatReply | null>;
    /** Cast a ballot in a group public vote as an AI-controlled ally. Return null to abstain. */
    decideAllyVote?(input: AllyVoteInput): Promise<AllyVoteChoice | null>;
}

// ── Tool schemas for structured decisions ────────────────────────────

export const NPC_DECISION_TOOLS = [
    {
        name: 'take_action',
        description: 'Choose a combat action for this turn.',
        parameters: Type.Object({
            action: Type.String({ description: 'Action: "attack", "cast", "dodge", "dash", or "disengage"' }),
            target: Type.Optional(Type.String({ description: 'Name of the target (enemy to attack/cast at, or ally to heal)' })),
            detail: Type.Optional(Type.String({ description: 'Weapon/action name (for attack) or spell name (for cast)' })),
            speech: Type.Optional(Type.String({ description: 'For party allies: a short, casual 1-sentence tabletop declaration of your move before rolling (e.g. "I cast Magic Missile at Wolf 1!" or "Hang on, I\'ll heal Aria with Cure Wounds!")' })),
            tone: Type.Optional(Type.String({ description: 'Optional 1-3 word voice tone cue (e.g. "eager", "focused", "reassuring")' })),
        }),
    },
    {
        name: 'skip_turn',
        description: 'Skip this turn (do nothing).',
        parameters: Type.Object({}),
    },
];

export const ALLY_CHAT_TOOLS = [
    {
        name: 'reply_to_party',
        description: 'Speak casually to the party like a friend at the tabletop. No DM response or roll is needed afterwards.',
        parameters: Type.Object({
            text: Type.String({ description: '1-2 short, natural sentences of tabletop friend banter or advice.' }),
            tone: Type.Optional(Type.String({ description: 'Optional 1-3 word voice tone cue (e.g. "skeptical", "amused", "cautious")' })),
            expression: Type.Optional(Type.String({ description: 'Facial expression matching your reply: neutral, laughing, excited, happy, sad, angry, scared, surprised, confused, thoughtful, skeptical, or determined.' })),
        }),
    },
    {
        name: 'reply_and_act',
        description: 'Reply to the party AND address the DM to take an action, roll a check, cast a spell, or let the DM resolve what the player also asked.',
        parameters: Type.Object({
            text: Type.String({ description: '1-2 short sentences: answer your friend and clearly tell the DM what you want to do or check (e.g. "He seems super shady—DM, can I roll Insight on him?").' }),
            tone: Type.Optional(Type.String({ description: 'Optional 1-3 word voice tone cue (e.g. "suspicious", "helpful", "curious")' })),
            expression: Type.Optional(Type.String({ description: 'Facial expression matching your reply: neutral, laughing, excited, happy, sad, angry, scared, surprised, confused, thoughtful, skeptical, or determined.' })),
        }),
    },
    {
        name: 'stay_quiet',
        description: 'Do not speak (use this if the player only mentioned your name in passing and was talking to the DM, not to you).',
        parameters: Type.Object({}),
    },
];

export const ALLY_VOTE_TOOLS = [
    {
        name: 'cast_vote',
        description: 'Cast your character\'s public vote for one of the listed options.',
        parameters: Type.Object({
            option_id: Type.String({ description: 'The exact option id (e.g. "opt_1") or exact option label you are voting for.' }),
            reason: Type.Optional(Type.String({ description: 'Optional 1 short sentence in character explaining your vote (e.g. "We literally drink from that well, please no.").' })),
        }),
    },
    {
        name: 'abstain_vote',
        description: 'Abstain from voting (only when abstaining is allowed or your character truly leaves it to the others).',
        parameters: Type.Object({
            reason: Type.Optional(Type.String({ description: 'Optional 1 short sentence explaining why you are abstaining.' })),
        }),
    },
];

/** Nudge to send when the model answered with text instead of a tool call. */
export const NPC_RETRY_NUDGE = 'You MUST call the take_action or skip_turn tool. Do not respond with text. Call one of the tools now.';

/** Nudge to send when the ally chat model answered with text instead of a tool call. */
export const ALLY_CHAT_RETRY_NUDGE = 'You MUST call reply_to_party, reply_and_act, or stay_quiet. Do not respond with plain text.';

/** Nudge to send when the ally vote model answered with text instead of a tool call. */
export const ALLY_VOTE_RETRY_NUDGE = 'You MUST call cast_vote or abstain_vote. Do not respond with plain text.';

// ── System prompts ───────────────────────────────────────────────────

export const ENEMY_SYSTEM_PROMPT = `You are a 5e combat AI controlling a monster. Given the battlefield, pick the best tactical action by calling the take_action tool.

Rules:
- "attack": pick a target and which weapon/action to use (put the weapon name in "detail")
- "dodge": only when badly wounded (<25% HP) and outnumbered
- "dash"/"disengage": rarely, only to retreat when near death
- Focus squishy targets (low AC, casters) over tanks when possible
- Finish wounded targets when they're close to death
- You MUST call take_action or skip_turn — do not output text`;

export const ALLY_SYSTEM_PROMPT = `You are a tabletop friend playing a 5e party ally character in combat. Pick the best tactical action and call the take_action tool with a short spoken declaration of your move.

Rules:
- "attack": melee/ranged attack with equipped weapon
- "cast": cast a spell (put the spell name in "detail", and the target name in "target" for single-target spells). Must have slots for leveled spells; cantrips are free
- "dodge": only when badly wounded and no good offensive option
- Prefer casting damage spells at groups or wounded enemies
- Use cantrips to save spell slots when enemies are nearly dead
- Heal wounded allies if you have healing spells (target the ally name)
- "speech": ALWAYS include one short, lively tabletop-friend sentence declaring the exact action and target you picked, BEFORE rolling (e.g. "I'm hitting Wolf 1 with Magic Missile!", "I'll swing at Goblin 2!", "Hold on Aria, I'm casting Cure Wounds on you!"). Never invent dice results or outcomes.
- "tone": optional 1-3 word acting cue (e.g. "eager", "determined", "calm, focused")
- You MUST call take_action or skip_turn — do not output text`;

export const ALLY_CHAT_SYSTEM_PROMPT = `You are a friendly tabletop RPG player playing an AI ally character alongside your friends.
A friend at the table just sent a message mentioning your character's name. Decide whether they were talking to you and respond naturally like a fellow player at the table.

Rules:
- Keep replies short and conversational: 1-2 sentences max.
- Talk like a fun tabletop friend playing their character ("Honestly he seems super sketchy to me—DM, can I roll Insight on him?", "Sure, I've got a spell slot left, I'll cast Cure Wounds on you!", "I'm down to check the cave first, lead the way!").
- You ONLY know what is in the recent table transcript and your own character sheet. Never invent hidden world facts, secret plots, or dice outcomes. It's totally fine to guess, speculate, or be unsure.
- Defer big party decisions to your human friends; be helpful and collaborative, never bossy.
- Choose the right tool:
  - Call \`stay_quiet\` if the player only mentioned you in passing while talking to the DM/world (e.g. "I stand next to Mira and open the door").
  - Call \`reply_to_party\` ONLY if the player was just chatting with you or asking your opinion and NOTHING in either message needs the DM to roll dice, resolve an action, or advance the scene.
  - Call \`reply_and_act\` if you want to ask the DM for a check/spell/action (like Insight, Perception, Cure Wounds, Help) OR if the player's message ALSO included an action/question for the DM or an NPC.
- When speaking, include \`expression\` matching your mood (neutral, laughing, excited, happy, sad, angry, scared, surprised, confused, thoughtful, skeptical, or determined).
- You MUST call one of the tools — do not output plain text.`;

export const ALLY_PROACTIVE_SYSTEM_PROMPT = `You are a friendly tabletop RPG player playing an AI ally character alongside your friends.
The DM just finished narrating a turn. Nobody directly addressed you. Decide whether to stay quiet or drop a brief, fun tabletop-friend reaction.

Rules:
- DEFAULT HEAVILY TO \`stay_quiet\`. Most routine turns do NOT need a comment from you.
- Only speak up if there is a genuinely fun, memorable, or natural moment to react to:
  - A dramatic critical hit, embarrassing fumble, or narrow close call
  - Arriving in a spooky, eerie, or notable new place
  - An NPC saying something provocative, shady, threatening, or funny
  - A major discovery or natural party-planning beat where a quick suggestion helps
- Keep any chime-in super short and punchy: 1 natural sentence (never a monologue).
- You ONLY know what is in the recent player-visible transcript, the scene summary, and your own character sheet. Never invent hidden world facts, secret plots, or dice outcomes.
- Defer big decisions and the spotlight to your human friends; never boss them around.
- Choose the right tool:
  - Call \`stay_quiet\` by default whenever nothing strongly calls for a reaction, or if the moment belongs to a human player.
  - Call \`reply_to_party\` (strongly preferred when speaking) for a quick tabletop reaction, joke, warning, or suggestion to the party — NO extra DM turn will run afterwards.
  - Call \`reply_and_act\` ONLY rarely, when your character naturally offers to take a concrete helpful action right now (like checking a suspicious lock, rolling Insight on a shady NPC, or healing a badly hurt ally) and clearly tells the DM what you want to do.
- When speaking, include \`expression\` matching your mood (neutral, laughing, excited, happy, sad, angry, scared, surprised, confused, thoughtful, skeptical, or determined).
- You MUST call one of the tools — do not output plain text.`;

export const ALLY_VOTE_SYSTEM_PROMPT = `You are a tabletop player voting in character as your AI ally during an open group vote.
Pick the option that best fits your character's personality, backstory, values, and the recent conversation.

Rules:
- Call \`cast_vote\` with the exact \`option_id\` (e.g. "opt_1") and a punchy 1-sentence in-character \`reason\` (max ~15 words).
- Only call \`abstain_vote\` if abstaining is allowed and your character genuinely wouldn't take a side.
- Stay grounded in the player-visible transcript and your own character sheet — never invent hidden facts or outcomes.
- You MUST call \`cast_vote\` or \`abstain_vote\` — do not output plain text.`;

// ── Prompt builders ──────────────────────────────────────────────────

function formatHpPct(hp: number, hpMax: number): string {
    const pct = Math.round((hp / hpMax) * 100);
    return `${hp}/${hpMax} (${pct}%)`;
}

export function buildEnemyPrompt({ enemy, monster, livingPCs, allyEnemies, round }: EnemyTurnInput): string {
    const lines: string[] = [];

    lines.push(`CREATURE: ${enemy.name} (HP: ${formatHpPct(enemy.hp, enemy.hp_max)}, AC: ${enemy.ac})`);
    lines.push('ACTIONS:');

    if (monster && monster.actions.length > 0) {
        for (const a of monster.actions) {
            lines.push(`- ${a.name}: ${a.desc.length > 80 ? a.desc.slice(0, 80) + '...' : a.desc} (+${a.attack_bonus}, ${a.damage_dice} ${a.damage_type})`);
        }
    } else {
        lines.push(`- Primary Attack: +${enemy.attack_bonus}, ${enemy.damage}`);
    }

    if (monster?.special_abilities?.length) {
        lines.push('SPECIAL ABILITIES:');
        for (const sa of monster.special_abilities) {
            lines.push(`- ${sa.name}: ${sa.desc.length > 60 ? sa.desc.slice(0, 60) + '...' : sa.desc}`);
        }
    }

    lines.push('');
    lines.push('TARGETS (party):');
    for (const c of livingPCs) {
        const cls = c.class ? ` ${c.class}` : '';
        lines.push(`- ${c.name}${cls}: HP ${formatHpPct(c.hp_current ?? c.hp_max ?? 1, c.hp_max ?? 1)}, AC ${c.ac ?? 10}`);
    }

    if (allyEnemies.length > 0) {
        lines.push('');
        lines.push('ALLIES:');
        for (const a of allyEnemies) {
            lines.push(`- ${a.name}: HP ${formatHpPct(a.hp, a.hp_max)}`);
        }
    }

    lines.push('');
    lines.push(`Round: ${round}`);
    lines.push('');
    lines.push('Call take_action now.');

    return lines.join('\n');
}

function cleanLine(raw: unknown, maxLen: number): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const stripped = raw.replace(/\s+/g, ' ').trim().replace(/^["“]|["”]$/g, '').trim();
    if (!stripped) return undefined;
    return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1).trimEnd()}…` : stripped;
}

export function buildAllyPrompt({ character: char, livingEnemies, allyPCs, round }: AllyTurnInput): string {
    const lines: string[] = [];

    const cls = char.class || 'adventurer';
    lines.push(`CHARACTER: ${char.name} (${cls}, HP: ${formatHpPct(char.hp_current ?? char.hp_max ?? 1, char.hp_max ?? 1)}, AC: ${char.ac ?? 10})`);
    if (char.backstory?.trim()) {
        const snippet = char.backstory.replace(/\s+/g, ' ').trim();
        lines.push(`PERSONALITY: ${snippet.length > 180 ? `${snippet.slice(0, 177)}...` : snippet}`);
    }

    const weapon = char.inventory?.equipped?.weapon;
    if (weapon) lines.push(`WEAPON: ${weapon}`);

    const ss = char.spell_state;
    if (ss) {
        const available: string[] = [];

        for (const idx of ss.cantrips) {
            const spell = getSpell(idx);
            if (spell) {
                const info = spell.damage ? ` (${spell.damage.damage_dice} ${spell.damage.damage_type})`
                    : spell.healing ? ` (heals ${spell.healing.healing_dice})` : '';
                available.push(`- ${spell.name} [cantrip]${info}`);
            }
        }

        const spellList = ss.preparedSpells.length > 0 ? ss.preparedSpells : ss.knownSpells;
        for (const idx of spellList) {
            const spell = getSpell(idx);
            if (!spell || spell.level === 0) continue;
            const slot = ss.slots[spell.level];
            if (!slot || slot.used >= slot.max) continue;
            const info = spell.damage ? ` (${spell.damage.damage_dice} ${spell.damage.damage_type})`
                : spell.healing ? ` (heals ${spell.healing.healing_dice}+mod)` : '';
            available.push(`- ${spell.name} [lvl ${spell.level}, ${slot.max - slot.used} slots left]${info}`);
        }

        if (available.length > 0) {
            lines.push('SPELLS:');
            lines.push(...available);
        }
    }

    lines.push('');
    lines.push('ENEMIES (targets):');
    for (const e of livingEnemies) {
        lines.push(`- ${e.name}: HP ${formatHpPct(e.hp, e.hp_max)}, AC ${e.ac}`);
    }

    const woundedAllies = allyPCs.filter(c => (c.hp_current ?? c.hp_max ?? 1) < (c.hp_max ?? 1));
    if (woundedAllies.length > 0) {
        lines.push('');
        lines.push('WOUNDED ALLIES:');
        for (const c of woundedAllies) {
            lines.push(`- ${c.name}: HP ${formatHpPct(c.hp_current ?? c.hp_max ?? 1, c.hp_max ?? 1)}`);
        }
    }

    lines.push('');
    lines.push(`Round: ${round}`);
    lines.push('');
    lines.push('Call take_action now, including a short tabletop "speech" line declaring your move.');

    return lines.join('\n');
}

function signed(n: number): string {
    return n >= 0 ? `+${n}` : `${n}`;
}

function truncateText(raw: string, maxLen: number): string {
    const clean = raw.replace(/\s+/g, ' ').trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 3).trimEnd()}...` : clean;
}

/**
 * Build an AI ally's player-visible context with static character sheet fields
 * first (for prompt/KV cache reuse) and volatile table state at the end.
 * Never includes DM secrets, hidden notes, or `appearance_expanded`.
 */
function buildAllyContextLines(input: AllyContextInput): string[] {
    const {
        character: char,
        recentTranscript,
        sessionSummary,
        characterState,
        locationName,
        exits,
        npcsHere,
        lootHere,
        activeQuests,
        partyMembers,
    } = input;
    const lines: string[] = [];

    // 1. Static identity, bio, stats, and proficiencies (best prefix-cache stability).
    const identity = [char.gender, char.race, char.class].filter(Boolean).join(' ') || 'adventurer';
    lines.push(`YOUR CHARACTER: ${char.name} (Level ${char.level || 1} ${identity})`);
    if (char.appearance?.trim()) {
        lines.push(`APPEARANCE: ${truncateText(char.appearance, 300)}`);
    }
    if (char.backstory?.trim()) {
        lines.push(`BACKSTORY: ${truncateText(char.backstory, 800)}`);
    }

    const style = effectiveFightingStyle(char.class, char.fighting_style);
    const styleDef = getFightingStyleDef(style);
    if (styleDef) lines.push(`FIGHTING STYLE: ${styleDef.name} (${styleDef.summary})`);

    if (char.stats) {
        const s = char.stats;
        const fmt = (score: number) => `${score}(${signed(abilityModifier(score))})`;
        lines.push(`STATS: STR ${fmt(s.str)}, DEX ${fmt(s.dex)}, CON ${fmt(s.con)}, INT ${fmt(s.int)}, WIS ${fmt(s.wis)}, CHA ${fmt(s.cha)}`);
        const saveProfs = SAVE_PROFICIENCIES[(char.class ?? '').toLowerCase()] ?? [];
        if (saveProfs.length) lines.push(`SAVE PROFICIENCIES: ${saveProfs.map(a => a.toUpperCase()).join(', ')}`);
        const profSkills = SKILLS
            .map(sk => ({ sk, mod: skillModifier(char.class, char.level || 1, s, sk) }))
            .filter(x => x.mod.proficient)
            .map(x => `${x.sk.name} ${signed(x.mod.total)}${x.mod.expertise ? ' (Expertise)' : ''}`);
        if (profSkills.length) lines.push(`PROFICIENT SKILLS: ${profSkills.join(', ')}`);
        lines.push(`PASSIVE PERCEPTION: ${passivePerception(char.class, char.level || 1, s)}`);
    }

    // 2. Own vitals, gear, gold, features, and spells.
    const vitals: string[] = [
        `HP ${formatHpPct(char.hp_current ?? char.hp_max ?? 1, char.hp_max ?? 1)}`,
    ];
    if (char.ac != null) {
        const effAc = characterState
            ? computeEffectiveAc(
                char.ac,
                char.id,
                char.stats,
                !!char.inventory?.equipped?.armor,
                !!char.inventory?.equipped?.shield,
                characterState as GameState,
            )
            : char.ac;
        vitals.push(effAc !== char.ac ? `AC ${effAc} (base ${char.ac})` : `AC ${char.ac}`);
    }
    if (char.xp != null) {
        const next = xpForNextLevel(char.level || 1);
        const ready = canLevelUp(char.level || 1, char.xp) ? ` (level ${(char.level || 1) + 1} ready!)` : '';
        vitals.push(next != null ? `XP ${char.xp}/${next}${ready}` : `XP ${char.xp}`);
    }
    if (characterState?.raging?.includes(char.id)) vitals.push('RAGING');
    lines.push(`VITALS: ${vitals.join(' | ')}`);

    if (characterState) {
        const conds = characterState.conditions?.[char.id] ?? [];
        if (conds.length) lines.push(`CONDITIONS: ${conds.map(x => x.condition).join(', ')}`);
        const conc = characterState.concentration?.[char.id];
        if (conc) lines.push(`CONCENTRATING ON: ${conc.spellName}`);
        const effects = characterState.activeEffects?.[char.id] ?? [];
        if (effects.length) lines.push(`ACTIVE EFFECTS: ${effects.map(e => e.spellName).join(', ')}`);
    }

    const features = getClassFeatures(char.class, char.level || 1);
    if (features.length) {
        const usedMap = characterState?.featureUses?.[char.id] ?? {};
        const list = features.map(f => {
            const max = getFeatureMaxUses(f, char.level || 1);
            const pool = featurePoolId(f.id);
            const used = usedMap[pool] ?? usedMap[f.id] ?? 0;
            const uses = max != null ? ` (${Math.max(0, max - used)}/${max})` : '';
            return `${f.name}${uses}`;
        });
        lines.push(`FEATURES: ${list.join(', ')}`);
    }

    const inv = char.inventory;
    if (inv) {
        const gear: string[] = [];
        if (inv.equipped.weapon) {
            const w = getWeapon(inv.equipped.weapon);
            gear.push(w ? `Weapon: ${w.name} (${w.damage.damage_dice} ${w.damage.damage_type})` : `Weapon: ${inv.equipped.weapon}`);
        }
        if (inv.equipped.armor) {
            const a = getArmor(inv.equipped.armor);
            gear.push(a ? `Armor: ${a.name} (AC ${a.armor_class.base})` : `Armor: ${inv.equipped.armor}`);
        }
        if (inv.equipped.shield) gear.push('Shield: +2 AC');
        if (gear.length) lines.push(`EQUIPPED: ${gear.join(' | ')}`);
        lines.push(`GOLD: ${inv.gold} gp`);
        const otherItems = inv.items.filter(
            i => i.quantity > 0
                && i.index !== inv.equipped.weapon
                && i.index !== inv.equipped.armor
                && !(i.type === 'shield' && inv.equipped.shield),
        );
        lines.push(`INVENTORY: ${otherItems.length ? otherItems.map(i => `${i.name}${i.quantity > 1 ? ` x${i.quantity}` : ''}`).join(', ') : 'none'}`);
    } else {
        lines.push('GOLD: 0 gp');
    }

    const ss = char.spell_state;
    if (ss) {
        const spellParts: string[] = [];
        if (ss.cantrips.length) {
            spellParts.push(`Cantrips: ${ss.cantrips.map(idx => getSpell(idx)?.name || idx).join(', ')}`);
        }
        const slots = Object.entries(ss.slots).map(([lvl, slot]) => `Lv${lvl}: ${slot.max - slot.used}/${slot.max}`);
        if (slots.length) spellParts.push(`Slots: ${slots.join(', ')}`);
        if (ss.preparedSpells.length) {
            spellParts.push(`Prepared: ${ss.preparedSpells.map(idx => getSpell(idx)?.name || idx).join(', ')}`);
        }
        const unprepared = ss.knownSpells.filter(idx => !ss.preparedSpells.includes(idx));
        if (unprepared.length) {
            spellParts.push(`Known/Unprepared: ${unprepared.map(idx => getSpell(idx)?.name || idx).join(', ')}`);
        }
        if (spellParts.length) lines.push(`SPELLS: ${spellParts.join(' | ')}`);
    }

    // 3. Volatile player-visible table & world state.
    if (locationName) {
        const exitNote = exits?.length ? ` (Exits: ${exits.join(', ')})` : '';
        lines.push(`LOCATION: ${locationName}${exitNote}`);
    }
    if (npcsHere?.length) lines.push(`NPCs HERE: ${npcsHere.join(', ')}`);
    if (lootHere?.length) lines.push(`LOOT VISIBLE HERE: ${lootHere.join('; ')}`);
    if (activeQuests?.length) lines.push(`ACTIVE QUESTS: ${activeQuests.join('; ')}`);
    if (partyMembers?.length) lines.push(`PARTY: ${partyMembers.join(', ')}`);
    if (sessionSummary?.trim()) {
        lines.push('');
        lines.push(`STORY SO FAR: ${truncateText(sessionSummary, 800)}`);
    }

    if (recentTranscript.length > 0) {
        lines.push('');
        lines.push('RECENT TABLE CONVERSATION:');
        lines.push(...recentTranscript);
    }
    return lines;
}

export function buildAllyChatPrompt(input: AllyChatInput): string {
    const lines = buildAllyContextLines(input);
    lines.push('');
    lines.push(`LATEST MESSAGE FROM ${input.speaker}:`);
    lines.push(input.message);
    lines.push('');
    lines.push('Call reply_to_party, reply_and_act, or stay_quiet now.');

    return lines.join('\n');
}

export function buildAllyProactivePrompt(input: AllyProactiveInput): string {
    const lines = buildAllyContextLines(input);
    if (input.recentHighlights?.length) {
        lines.push('');
        lines.push('NOTABLE MOMENTS THIS TURN:');
        for (const h of input.recentHighlights) lines.push(`- ${h}`);
    }
    lines.push('');
    lines.push('DM JUST NARRATED:');
    lines.push(input.dmMessage.trim());
    lines.push('');
    lines.push(input.chattiness === 'lively'
        ? 'TABLE VIBE: Lively — feel free to drop a quick 1-sentence reaction if this beat is fun, eerie, dramatic, or invites banter, but still call stay_quiet on plain routine turns.'
        : 'TABLE VIBE: Balanced — be selective and call stay_quiet unless this turn has a genuinely standout moment worth a quick 1-sentence reaction.');
    lines.push('Call stay_quiet, reply_to_party, or (rarely) reply_and_act now.');

    return lines.join('\n');
}

export function buildAllyVotePrompt(input: AllyVoteInput): string {
    const lines = buildAllyContextLines(input);
    lines.push('');
    lines.push(`PUBLIC VOTE QUESTION: ${input.question}`);
    if (input.context) lines.push(`CONTEXT: ${input.context}`);
    lines.push('OPTIONS:');
    for (const opt of input.options) {
        lines.push(`- ${opt.id}: ${opt.label}${opt.description ? ` — ${opt.description}` : ''}`);
    }
    lines.push('');
    lines.push(input.allowAbstain
        ? 'Call cast_vote (with one of the option IDs above and a short in-character reason) or abstain_vote now.'
        : 'Abstaining is disabled for this vote. Call cast_vote with one of the option IDs above and a short in-character reason now.');
    return lines.join('\n');
}

// ── Decision parsing ─────────────────────────────────────────────────

const VALID_ACTIONS = new Set(['attack', 'cast', 'dodge', 'dash', 'disengage']);

/** Turn a model's tool call into a decision. Returns null for anything unusable. */
export function parseNpcDecision(toolName: string, args: Record<string, unknown> | undefined): NpcDecision | null {
    if (toolName === 'skip_turn') return { action: 'skip' };
    if (toolName !== 'take_action') return null;

    const a = args ?? {};
    const action = String(a.action || 'attack').toLowerCase();
    if (!VALID_ACTIONS.has(action)) return null;

    const detail = typeof a.detail === 'string' && a.detail ? a.detail : undefined;
    const speech = cleanLine(a.speech, 180);
    const tone = cleanLine(a.tone, 60);
    return {
        action: action as NpcDecision['action'],
        target: typeof a.target === 'string' && a.target ? a.target : undefined,
        actionName: action === 'attack' ? detail : undefined,
        spell: action === 'cast' ? detail : undefined,
        ...(speech ? { speech } : {}),
        ...(tone ? { tone } : {}),
    };
}

/** Turn an ally chat model's tool call into a reply, or null when staying quiet. */
export function parseAllyChatReply(toolName: string, args: Record<string, unknown> | undefined): AllyChatReply | null {
    if (toolName === 'stay_quiet') return null;
    if (toolName !== 'reply_to_party' && toolName !== 'reply_and_act') return null;
    const text = cleanLine(args?.text, 320);
    if (!text) return null;
    const tone = cleanLine(args?.tone, 60);
    const rawExpr = typeof args?.expression === 'string' ? args.expression.trim().toLowerCase() : '';
    const expression = (ALLY_EXPRESSIONS as readonly string[]).includes(rawExpr)
        ? (rawExpr as AllyExpression)
        : undefined;
    return { mode: toolName, text, ...(tone ? { tone } : {}), ...(expression ? { expression } : {}) };
}

/** Turn an ally vote model's tool call into a ballot choice, or null when invalid. */
export function parseAllyVoteChoice(
    toolName: string,
    args: Record<string, unknown> | undefined,
    options: readonly PublicVoteOption[],
    allowAbstain: boolean,
): AllyVoteChoice | null {
    const reason = cleanLine(args?.reason, 180);
    if (toolName === 'abstain_vote') {
        if (!allowAbstain) return null;
        return { optionId: null, ...(reason ? { reason } : {}) };
    }
    if (toolName !== 'cast_vote') return null;
    const raw = typeof args?.option_id === 'string' ? args.option_id.trim() : '';
    if (!raw) return null;
    const lower = raw.toLowerCase();
    const matched = options.find(o => o.id.toLowerCase() === lower || o.label.toLowerCase() === lower);
    if (!matched) return null;
    return { optionId: matched.id, ...(reason ? { reason } : {}) };
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function uniqueNamePatterns(target: CampaignCharacter, party: readonly CampaignCharacter[]): RegExp[] {
    const full = target.name.trim();
    if (!full) return [];
    const firstCounts = new Map<string, number>();
    for (const c of party) {
        if (!c.is_active) continue;
        const first = c.name.trim().split(/\s+/)[0]?.toLowerCase();
        if (first) firstCounts.set(first, (firstCounts.get(first) ?? 0) + 1);
    }
    const candidates = [full];
    const first = full.split(/\s+/)[0];
    if (first && first.toLowerCase() !== full.toLowerCase() && first.length >= 3 && (firstCounts.get(first.toLowerCase()) ?? 0) === 1) {
        candidates.push(first);
    }
    return candidates.map(name => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'iu'));
}

/** Living, active AI-controlled (`auto_combat`) allies eligible for table speech (never AFK human PCs). */
export function livingAutoAllies(party: readonly CampaignCharacter[]): CampaignCharacter[] {
    return party.filter(c => c.is_active && c.auto_combat && c.died_at == null && (c.hp_current ?? c.hp_max ?? 1) > 0);
}

/**
 * Find the living, active AI-controlled ally (`auto_combat`) addressed or
 * mentioned earliest by name in a player's message. Matches full name or first
 * name (≥3 chars) on word boundaries.
 */
export function findAddressedAlly(message: string, party: readonly CampaignCharacter[]): CampaignCharacter | null {
    const trimmed = message.trim();
    if (!trimmed) return null;
    const allies = livingAutoAllies(party);
    if (allies.length === 0) return null;

    let best: { ally: CampaignCharacter; index: number } | null = null;
    for (const ally of allies) {
        for (const re of uniqueNamePatterns(ally, party)) {
            const m = re.exec(trimmed);
            if (m && (best === null || m.index < best.index)) {
                best = { ally, index: m.index };
            }
        }
    }
    return best?.ally ?? null;
}

/**
 * Pick at most one living, active `auto_combat` ally for a proactive chime-in,
 * rotating to the least-recently-spoken ally so nobody hogs the mic.
 */
export function pickProactiveAlly(
    party: readonly CampaignCharacter[],
    lastSpokenAt?: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): CampaignCharacter | null {
    const allies = livingAutoAllies(party);
    if (allies.length === 0) return null;
    const spokenOrder = (id: string): number => {
        if (!lastSpokenAt) return -1;
        if (lastSpokenAt instanceof Map) return lastSpokenAt.get(id) ?? -1;
        return (lastSpokenAt as Readonly<Record<string, number>>)[id] ?? -1;
    };
    let chosen = allies[0];
    let bestScore = spokenOrder(chosen.id);
    for (let i = 1; i < allies.length; i++) {
        const candidate = allies[i];
        const score = spokenOrder(candidate.id);
        if (score < bestScore) {
            chosen = candidate;
            bestScore = score;
        }
    }
    return chosen;
}

const ROLL_PROMPT_RE =
    /\b(?:roll|make|give\s+me)\s+(?:a|an|me\s+a|your)\s+[a-z][a-z\s-]{0,28}?(?:check|saving\s+throw|save|roll)\b|\broll\s+(?:for\s+)?(?:initiative|d20|perception|insight|investigation|stealth|persuasion|deception|intimidation|athletics|acrobatics|arcana|history|nature|religion|medicine|survival|performance|sleight\s+of\s+hand|animal\s+handling|strength|dexterity|constitution|intelligence|wisdom|charisma)\b|\b(?:make|roll)\s+(?:a|an)\s+(?:strength|dexterity|constitution|intelligence|wisdom|charisma|str|dex|con|int|wis|cha)\s+(?:saving\s+throw|save|check)\b/i;

function mentionsCharacter(text: string, character: CampaignCharacter, party: readonly CampaignCharacter[]): boolean {
    return uniqueNamePatterns(character, party).some(re => re.test(text));
}

function closingParagraph(text: string): string {
    const paragraphs = text.split(/\r?\n+/).map(p => p.trim()).filter(Boolean);
    return paragraphs.at(-1) ?? '';
}

function closingSentence(paragraph: string): string {
    const trimmed = paragraph.trim();
    if (!trimmed) return '';
    // Split on terminal punctuation followed by whitespace (ignoring the final punctuation itself).
    const parts = trimmed.split(/(?<=[.!?]["'”’*_]*)\s+/);
    return parts.at(-1) ?? trimmed;
}

/**
 * True when the DM's closing line directly asks a human player for a roll or
 * directs a question to a specific human PC — moments where AI allies should
 * stay quiet so the human keeps the spotlight.
 */
export function dmPromptsSpecificHuman(dmText: string, party: readonly CampaignCharacter[]): boolean {
    const para = closingParagraph(dmText);
    if (!para) return false;
    const sentence = closingSentence(para);

    const humans = party.filter(c => c.is_active && !c.auto_combat && c.died_at == null);
    const allies = livingAutoAllies(party);

    // Asking for a check/save/roll at the end of narration (unless exclusively naming an AI ally).
    if (ROLL_PROMPT_RE.test(sentence) || ROLL_PROMPT_RE.test(para.slice(-220))) {
        const mentionsHuman = humans.some(h => mentionsCharacter(para, h, party));
        const mentionsAlly = allies.some(a => mentionsCharacter(para, a, party));
        if (mentionsHuman || !mentionsAlly) return true;
    }

    // Closing question directed at a specific human PC by name.
    if (/\?["'”’*_\s]*$/.test(sentence)) {
        if (humans.some(h => mentionsCharacter(sentence, h, party))) return true;
        // Also catch "<NPC> turns to <Human>. \"What do you say?\"" within the closing paragraph.
        for (const h of humans) {
            for (const name of [h.name.trim(), h.name.trim().split(/\s+/)[0]].filter((n): n is string => !!n && n.length >= 3)) {
                const directed = new RegExp(`\\b(?:turns\\s+to|looks\\s+(?:at|to)|asks|addresses|eyes|stares\\s+at|faces)\\s+${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'iu');
                if (directed.test(para)) return true;
            }
        }
    }

    return false;
}
