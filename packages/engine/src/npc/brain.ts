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

export interface NpcBrain {
    /** Decide an enemy's turn. Return null to use the engine's fallback attack. */
    decideEnemyAction(input: EnemyTurnInput): Promise<NpcDecision | null>;
    /** Decide an AI-controlled party ally's turn. Return null to use the fallback attack. */
    decideAllyAction(input: AllyTurnInput): Promise<NpcDecision | null>;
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
        }),
    },
    {
        name: 'skip_turn',
        description: 'Skip this turn (do nothing).',
        parameters: Type.Object({}),
    },
];

/** Nudge to send when the model answered with text instead of a tool call. */
export const NPC_RETRY_NUDGE = 'You MUST call the take_action or skip_turn tool. Do not respond with text. Call one of the tools now.';

// ── System prompts ───────────────────────────────────────────────────

export const ENEMY_SYSTEM_PROMPT = `You are a 5e combat AI controlling a monster. Given the battlefield, pick the best tactical action by calling the take_action tool.

Rules:
- "attack": pick a target and which weapon/action to use (put the weapon name in "detail")
- "dodge": only when badly wounded (<25% HP) and outnumbered
- "dash"/"disengage": rarely, only to retreat when near death
- Focus squishy targets (low AC, casters) over tanks when possible
- Finish wounded targets when they're close to death
- You MUST call take_action or skip_turn — do not output text`;

export const ALLY_SYSTEM_PROMPT = `You are a 5e combat AI controlling a party ally NPC. Given the battlefield, pick the best tactical action by calling the take_action tool.

Rules:
- "attack": melee/ranged attack with equipped weapon
- "cast": cast a spell (put the spell name in "detail", and the target name in "target" for single-target spells). Must have slots for leveled spells; cantrips are free
- "dodge": only when badly wounded and no good offensive option
- Prefer casting damage spells at groups or wounded enemies
- Use cantrips to save spell slots when enemies are nearly dead
- Heal wounded allies if you have healing spells (target the ally name)
- You MUST call take_action or skip_turn — do not output text`;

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

export function buildAllyPrompt({ character: char, livingEnemies, allyPCs, round }: AllyTurnInput): string {
    const lines: string[] = [];

    const cls = char.class || 'adventurer';
    lines.push(`CHARACTER: ${char.name} (${cls}, HP: ${formatHpPct(char.hp_current ?? char.hp_max ?? 1, char.hp_max ?? 1)}, AC: ${char.ac ?? 10})`);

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
    lines.push('Call take_action now.');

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
    return {
        action: action as NpcDecision['action'],
        target: typeof a.target === 'string' && a.target ? a.target : undefined,
        actionName: action === 'attack' ? detail : undefined,
        spell: action === 'cast' ? detail : undefined,
    };
}
