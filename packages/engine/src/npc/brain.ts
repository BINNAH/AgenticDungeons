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
import type { CampaignCharacter, Enemy } from '../types';
import type { SrdMonster } from '../srd';
import { getSpell } from '../srd';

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

export interface AllyChatInput {
    character: CampaignCharacter;
    speaker: string;
    message: string;
    /** Recent player-visible transcript lines (never DM secrets or hidden notes). */
    recentTranscript: string[];
    locationName?: string;
    npcsHere?: string[];
    partyMembers?: string[];
}

export interface AllyChatReply {
    /** `reply_to_party`: casual table-talk only (no DM turn needed). `reply_and_act`: also hand off to the DM. */
    mode: 'reply_to_party' | 'reply_and_act';
    text: string;
    tone?: string;
}

export interface NpcBrain {
    /** Decide an enemy's turn. Return null to use the engine's fallback attack. */
    decideEnemyAction(input: EnemyTurnInput): Promise<NpcDecision | null>;
    /** Decide an AI-controlled party ally's turn. Return null to use the fallback attack. */
    decideAllyAction(input: AllyTurnInput): Promise<NpcDecision | null>;
    /** Respond out-of-combat when a player directly addresses an AI ally. Return null to stay quiet. */
    respondAsAlly?(input: AllyChatInput): Promise<AllyChatReply | null>;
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
        }),
    },
    {
        name: 'reply_and_act',
        description: 'Reply to the party AND address the DM to take an action, roll a check, cast a spell, or let the DM resolve what the player also asked.',
        parameters: Type.Object({
            text: Type.String({ description: '1-2 short sentences: answer your friend and clearly tell the DM what you want to do or check (e.g. "He seems super shady—DM, can I roll Insight on him?").' }),
            tone: Type.Optional(Type.String({ description: 'Optional 1-3 word voice tone cue (e.g. "suspicious", "helpful", "curious")' })),
        }),
    },
    {
        name: 'stay_quiet',
        description: 'Do not speak (use this if the player only mentioned your name in passing and was talking to the DM, not to you).',
        parameters: Type.Object({}),
    },
];

/** Nudge to send when the model answered with text instead of a tool call. */
export const NPC_RETRY_NUDGE = 'You MUST call the take_action or skip_turn tool. Do not respond with text. Call one of the tools now.';

/** Nudge to send when the ally chat model answered with text instead of a tool call. */
export const ALLY_CHAT_RETRY_NUDGE = 'You MUST call reply_to_party, reply_and_act, or stay_quiet. Do not respond with plain text.';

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
- You MUST call one of the tools — do not output plain text.`;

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

export function buildAllyChatPrompt(input: AllyChatInput): string {
    const { character: char, speaker, message, recentTranscript, locationName, npcsHere, partyMembers } = input;
    const lines: string[] = [];
    const identity = [char.race, char.class].filter(Boolean).join(' ') || 'adventurer';
    lines.push(`YOUR CHARACTER: ${char.name} (level ${char.level || 1} ${identity}, HP ${formatHpPct(char.hp_current ?? char.hp_max ?? 1, char.hp_max ?? 1)})`);
    if (char.backstory?.trim()) {
        const snippet = char.backstory.replace(/\s+/g, ' ').trim();
        lines.push(`BACKGROUND: ${snippet.length > 260 ? `${snippet.slice(0, 257)}...` : snippet}`);
    }
    if (char.stats) {
        const s = char.stats;
        lines.push(`STATS: STR ${s.str}, DEX ${s.dex}, CON ${s.con}, INT ${s.int}, WIS ${s.wis}, CHA ${s.cha}`);
    }
    const ss = char.spell_state;
    if (ss) {
        const ready: string[] = [];
        for (const idx of ss.cantrips) {
            const sp = getSpell(idx);
            if (sp) ready.push(sp.name);
        }
        const known = ss.preparedSpells.length > 0 ? ss.preparedSpells : ss.knownSpells;
        for (const idx of known) {
            const sp = getSpell(idx);
            if (!sp || sp.level === 0) continue;
            const slot = ss.slots[sp.level];
            if (slot && slot.used < slot.max) ready.push(`${sp.name} (${slot.max - slot.used} slots)`);
        }
        if (ready.length) lines.push(`AVAILABLE SPELLS: ${ready.join(', ')}`);
    }
    if (locationName) lines.push(`LOCATION: ${locationName}`);
    if (npcsHere?.length) lines.push(`NPCs HERE: ${npcsHere.join(', ')}`);
    if (partyMembers?.length) lines.push(`PARTY: ${partyMembers.join(', ')}`);

    if (recentTranscript.length > 0) {
        lines.push('');
        lines.push('RECENT TABLE CONVERSATION:');
        lines.push(...recentTranscript);
    }

    lines.push('');
    lines.push(`LATEST MESSAGE FROM ${speaker}:`);
    lines.push(message);
    lines.push('');
    lines.push('Call reply_to_party, reply_and_act, or stay_quiet now.');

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
    return { mode: toolName, text, ...(tone ? { tone } : {}) };
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Find the living, active AI-controlled ally (`auto_combat`) addressed or
 * mentioned earliest by name in a player's message. Matches full name or first
 * name (≥3 chars) on word boundaries.
 */
export function findAddressedAlly(message: string, party: readonly CampaignCharacter[]): CampaignCharacter | null {
    const trimmed = message.trim();
    if (!trimmed) return null;
    const allies = party.filter(c => c.is_active && c.auto_combat && c.died_at == null && (c.hp_current ?? c.hp_max ?? 1) > 0);
    if (allies.length === 0) return null;

    // Count first-name collisions across the whole active party so ambiguous first names require the full name.
    const firstCounts = new Map<string, number>();
    for (const c of party) {
        if (!c.is_active) continue;
        const first = c.name.trim().split(/\s+/)[0]?.toLowerCase();
        if (first) firstCounts.set(first, (firstCounts.get(first) ?? 0) + 1);
    }

    let best: { ally: CampaignCharacter; index: number } | null = null;
    for (const ally of allies) {
        const full = ally.name.trim();
        if (!full) continue;
        const candidates = [full];
        const first = full.split(/\s+/)[0];
        if (first && first.toLowerCase() !== full.toLowerCase() && first.length >= 3 && (firstCounts.get(first.toLowerCase()) ?? 0) === 1) {
            candidates.push(first);
        }
        for (const name of candidates) {
            const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'iu');
            const m = re.exec(trimmed);
            if (m && (best === null || m.index < best.index)) {
                best = { ally, index: m.index };
            }
        }
    }
    return best?.ally ?? null;
}
