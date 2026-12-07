import type { CombatEvent, InitiativePrompt, RecordedThrow } from '../lib/types';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';

/** Presentation only: these numbers have already been rolled by the engine. */
export interface DiceRoll {
    appearance?: DiceAppearance;
    /** Recorded cosmetic throw parameters so replays reproduce the actual roll. */
    throw?: RecordedThrow;
    who: string;
    label: string;
    reason?: string;
    values: number[];
    kept: number;
    /** Indices of all kept dice when more than one die is kept (e.g. 2d6 or 4d6kh3). Defaults to `[kept]`. */
    keptIndices?: number[];
    /** Die sides per rolled value (e.g. 6 for d6). Defaults to 20. */
    sides?: number[];
    modifier?: number;
    total?: number;
    target?: string;
    outcome?: string;
    success?: boolean;
    advantage?: string;
    rollMode?: 'advantage' | 'disadvantage';
}

const CHECK = /^\*\*(.+?)\*\* — (.+?) check \(DC (\d+)\)\s*\nd20(?: (advantage|disadvantage) \(([^)]+)\): \[([^\]]+)\] →|:) (\d+) ([+-]\d+)(?: \+(\d+) \(Guidance\))? = \*\*(-?\d+)\*\* vs DC \d+\s*\n\*\*(PASS|FAIL)\*\*/;
const validFace = (n: number) => Number.isInteger(n) && n >= 1 && n <= 20;

export const keptDice = (roll: DiceRoll): number[] => roll.keptIndices ?? [roll.kept];
export const singleD20 = (roll: DiceRoll): boolean => keptDice(roll).length === 1 && (roll.sides?.[roll.kept] ?? 20) === 20;
export const diceSum = (roll: DiceRoll): number => keptDice(roll).reduce((sum, i) => sum + roll.values[i], 0);
export function diceNotation(roll: DiceRoll): string {
    const groups = new Map<number, number>();
    roll.values.forEach((_, i) => { const sides = roll.sides?.[i] ?? 20; groups.set(sides, (groups.get(sides) ?? 0) + 1); });
    return [...groups].map(([sides, count]) => `${count}d${sides}`).join(' + ');
}

/** Historical events without individual faces stay text-only; never invent damage dice. */
function damageRoll(event: Extract<CombatEvent, { type: 'damage' }>): DiceRoll | null {
    if (!event.subRolls?.length) return null;
    const sides = event.subRolls.map(r => /^1?d(\d+)(?:\s*[+-]\s*\d+)?$/i.exec(r.formula)?.[1]).map(Number);
    const values = event.subRolls.map(r => r.natural);
    if (values.some((v, i) => !Number.isInteger(v) || !Number.isInteger(sides[i]) || sides[i] < 2 || v < 1 || v > sides[i])) return null;
    return { who: event.attacker, label: `${event.spell ? `${event.spell} · ` : ''}Damage · ${event.target}`,
        values, sides, kept: 0, keptIndices: values.map((_, i) => i), total: values.reduce((sum, v) => sum + v, 0),
        outcome: `${event.amount} damage dealt`, ...(event.diceAppearance && { appearance: event.diceAppearance }) };
}

/** Resolve the hit/save first, then show the recorded damage before applying its presentation. */
export function combatDiceRolls(primary: CombatEvent | undefined, events: readonly CombatEvent[], revealedRolls: readonly string[] = []): { event: CombatEvent; roll: DiceRoll }[] {
    const candidates = [...(primary ? [primary] : []), ...events.filter(e => e.type === 'damage' && e !== primary)];
    return candidates.flatMap(event => {
        if (event.playerRollId && revealedRolls.includes(event.playerRollId)) return [];
        const roll = eventRoll(event);
        return roll ? [{ event, roll }] : [];
    });
}

export function skillRoll(result: string | null, appearance?: DiceAppearance, diceThrow?: RecordedThrow): DiceRoll | null {
    const m = result && CHECK.exec(result);
    if (!m) return null;
    const [, who, skill, dc, mode, reason, pair, natural, mod, guidance, total, outcome] = m;
    const values = pair ? pair.split(',').map(Number) : [Number(natural)];
    const kept = values.indexOf(Number(natural));
    if (!values.every(validFace) || values.length > 2 || kept < 0) return null;
    const modifier = Number(mod) + (guidance ? Number(guidance) : 0);
    const attempt = /^Attempt: (.+)$/m.exec(result!)?.[1].trim();
    return { who, label: `${skill} check`, values, kept, modifier, total: Number(total), ...(appearance && { appearance }),
        ...(diceThrow && { throw: diceThrow }),
        ...(attempt && { reason: attempt }),
        target: `DC ${dc}`, outcome: outcome === 'PASS' ? 'Success' : 'Failure', success: outcome === 'PASS',
        ...(reason && { advantage: reason }),
        ...(mode && { rollMode: mode as 'advantage' | 'disadvantage' }) };
}

/** Parse a `saving_throw` tool's save event into an inline dice roll card. */
export function saveRoll(events: readonly CombatEvent[], args?: unknown, diceThrow?: RecordedThrow): DiceRoll | null {
    const event = events.find((e): e is Extract<CombatEvent, { type: 'save' }> => e.type === 'save');
    const roll = eventRoll(event);
    if (!roll) return null;
    const reason = typeof (args as { reason?: unknown } | undefined)?.reason === 'string'
        ? (args as { reason: string }).reason.trim()
        : '';
    const withReason = reason ? { ...roll, label: `${roll.label} · ${reason}` } : roll;
    return diceThrow ? { ...withReason, throw: diceThrow } : withReason;
}

const FREE_GROUP = /^\s+(-?)(\d+)d(\d+)(k[hl]\d+)?:\s*\[([^\]]+)\](?:\s*\(kept:\s*\[([^\]]*)\],\s*dropped:\s*\[([^\]]*)\]\))?\s*=\s*(-?\d+)$/;

/** Parse `roll_dice` tool output (formatted by engine `formatRoll`) into an inline dice card. */
export function freeRoll(result: string | null, args?: unknown, appearance?: DiceAppearance, diceThrow?: RecordedThrow): DiceRoll | null {
    if (!result) return null;
    const lines = result.split('\n');
    let reason: string | undefined;
    let formula: string | undefined;
    let modifier: number | undefined;
    let total: number | undefined;
    const values: number[] = [];
    const sides: number[] = [];
    const keptIndices: number[] = [];
    let groupCount = 0;
    let singleKeepSpec: string | undefined;

    for (const line of lines) {
        if (line.startsWith('Rolling for: ')) {
            reason = line.slice('Rolling for: '.length).trim() || undefined;
            continue;
        }
        if (line.startsWith('Roll: ')) {
            formula = line.slice('Roll: '.length).trim() || undefined;
            continue;
        }
        const modMatch = /^\s+Modifier:\s*([+-]?\d+)$/.exec(line);
        if (modMatch) {
            modifier = Number(modMatch[1]);
            continue;
        }
        const totalMatch = /^Total:\s*(-?\d+)$/.exec(line);
        if (totalMatch) {
            total = Number(totalMatch[1]);
            continue;
        }
        const groupMatch = FREE_GROUP.exec(line);
        if (groupMatch) {
            const [, negative, , sidesRaw, keepSpec, rollsRaw, keptRaw] = groupMatch;
            if (negative === '-') return null;
            const dieSides = Number(sidesRaw);
            const rolls = rollsRaw.split(',').map(s => Number(s.trim()));
            if (!Number.isInteger(dieSides) || dieSides < 2 || !rolls.length || rolls.some(n => !Number.isInteger(n) || n < 1 || n > dieSides)) {
                return null;
            }
            const base = values.length;
            values.push(...rolls);
            for (let i = 0; i < rolls.length; i++) sides.push(dieSides);
            if (keptRaw !== undefined) {
                const remaining = keptRaw.trim() ? keptRaw.split(',').map(s => Number(s.trim())) : [];
                if (remaining.some(n => !Number.isInteger(n))) return null;
                rolls.forEach((v, idx) => {
                    const pos = remaining.indexOf(v);
                    if (pos !== -1) {
                        keptIndices.push(base + idx);
                        remaining.splice(pos, 1);
                    }
                });
            } else {
                for (let i = 0; i < rolls.length; i++) keptIndices.push(base + i);
            }
            groupCount++;
            singleKeepSpec = groupCount === 1 ? keepSpec : undefined;
        }
    }

    if (!formula || total === undefined || !values.length || values.length > 12 || !keptIndices.length) return null;
    const argReason = typeof (args as { reason?: unknown } | undefined)?.reason === 'string'
        ? (args as { reason: string }).reason.trim()
        : '';
    const displayReason = reason || argReason || undefined;
    const hasNonD20 = sides.some(s => s !== 20);
    const rollMode: 'advantage' | 'disadvantage' | undefined =
        groupCount === 1 && !hasNonD20 && values.length === 2 && keptIndices.length === 1
            ? (singleKeepSpec === 'kh1' ? 'advantage' : singleKeepSpec === 'kl1' ? 'disadvantage' : undefined)
            : undefined;
    return {
        who: 'Dungeon Master',
        label: displayReason ? `${displayReason} (${formula})` : formula,
        values,
        kept: keptIndices[0],
        ...(keptIndices.length > 1 && { keptIndices }),
        ...(hasNonD20 && { sides }),
        ...(modifier !== undefined && modifier !== 0 && { modifier }),
        total,
        ...(rollMode && { rollMode }),
        ...(appearance && { appearance }),
        ...(diceThrow && { throw: diceThrow }),
    };
}

export function eventRoll(event: CombatEvent | undefined): DiceRoll | null {
    if (!event) return null;
    let result: DiceRoll;
    switch (event.type) {
        case 'damage': return damageRoll(event);
        case 'attack': result = { who: event.attacker, label: event.spell ?? `Attack · ${event.target}`, values: [event.roll], kept: 0,
            modifier: event.modifier, total: event.total, target: `AC ${event.ac}`,
            outcome: event.crit ? 'Critical hit!' : event.hit ? 'Hit' : 'Miss', success: event.hit }; break;
        case 'save': result = { who: event.target, label: `${event.ability.toUpperCase()} save`, values: [event.roll], kept: 0,
            modifier: event.modifier, total: event.total, target: `DC ${event.dc}`, outcome: event.saved ? 'Saved' : 'Failed save', success: event.saved }; break;
        case 'death_save':
            if (event.roll === undefined) return null;
            result = { who: event.name, label: 'Death save', values: [event.roll], kept: 0,
                outcome: event.result === 'nat_20_revive' ? 'Revived!' : event.result === 'nat_1_fail' ? 'Two failures' : event.result === 'success' ? 'Success' : 'Failure',
                success: event.result === 'success' || event.result === 'nat_20_revive' }; break;
        default: return null;
    }
    if (!result.values.every(validFace)) return null;
    if ((event.type === 'attack' || event.type === 'save') && event.rolls?.length === 2
        && event.rolls.every(validFace) && event.rolls.includes(event.roll)) {
        result.values = event.rolls;
        result.kept = event.rolls.indexOf(event.roll);
        result.rollMode = event.rollMode === 'disadvantage' ? 'disadvantage' : 'advantage';
    }
    return { ...result, ...(event.diceAppearance && { appearance: event.diceAppearance }) };
}

export function initiativeDiceRoll(
    entry: InitiativePrompt['entries'][number],
    fallbackAppearance?: DiceAppearance,
): DiceRoll | null {
    if (!entry.result || !validFace(entry.result.roll)) return null;
    const appearance = entry.diceAppearance ?? entry.result.diceAppearance ?? fallbackAppearance;
    return {
        who: entry.name,
        label: 'Initiative',
        values: [entry.result.roll],
        kept: 0,
        modifier: entry.result.modifier,
        total: entry.result.total,
        ...(appearance && { appearance }),
    };
}
