/**
 * Dice rolling — the only source of randomness in the rules engine.
 *
 * Dice are server-authoritative: the LLM never rolls. Actions call these
 * functions internally so outcomes can't be invented or gamed.
 *
 * Supports:
 *   "2d6+3"       — roll 2 six-sided dice, add 3
 *   "1d20"        — roll 1 twenty-sided die
 *   "4d6kh3"      — roll 4d6, keep highest 3 (ability score rolling)
 *   "4d6kl1"      — roll 4d6, keep lowest 1
 *   "2d8+1d6+5"   — multiple dice groups with modifier
 *   "d20"         — shorthand for 1d20
 *   "d100"        — percentile
 */

interface DiceGroup {
    count: number;
    sides: number;
    keepHighest?: number;
    keepLowest?: number;
}

export interface RollResult {
    formula: string;
    total: number;
    groups: {
        notation: string;
        sides: number;
        rolls: number[];
        kept: number[];
        subtotal: number;
    }[];
    modifier: number;
    reason?: string;
}

/** Returns a float in [0, 1). */
export type RandomSource = () => number;

let random: RandomSource = Math.random;

/**
 * Replace the random source (e.g. a seeded PRNG for tests or replays).
 * Returns a function that restores the previous source.
 */
export function setRandomSource(source: RandomSource): () => void {
    const previous = random;
    random = source;
    return () => { random = previous; };
}

/** Uniform random float in [0, 1) from the current random source. */
export function randomFloat(): number {
    return random();
}

function rollDie(sides: number): number {
    return Math.floor(random() * sides) + 1;
}

function parseDiceFormula(formula: string): { groups: DiceGroup[]; modifier: number } {
    const cleaned = formula.replace(/\s+/g, '').toLowerCase();
    const groups: DiceGroup[] = [];
    let modifier = 0;

    // Split on + or - while keeping the operator
    const tokens = cleaned.split(/(?=[+-])/);

    for (const token of tokens) {
        const t = token.replace(/^\+/, ''); // remove leading +

        // Dice expression: NdS or NdSkh/klN
        const diceMatch = t.match(/^(-?)(\d*)d(\d+)(kh(\d+)|kl(\d+))?$/);
        if (diceMatch) {
            const negative = diceMatch[1] === '-';
            const count = parseInt(diceMatch[2]) || 1;
            const sides = parseInt(diceMatch[3]);
            const keepHighest = diceMatch[5] ? parseInt(diceMatch[5]) : undefined;
            const keepLowest = diceMatch[6] ? parseInt(diceMatch[6]) : undefined;

            if (sides < 1 || sides > 1000 || count < 1 || count > 100) {
                throw new Error(`Invalid dice: ${t}. Max 100 dice with up to 1000 sides.`);
            }

            groups.push({ count: negative ? -count : count, sides, keepHighest, keepLowest });
        } else {
            // Flat modifier
            const num = parseInt(t);
            if (isNaN(num)) throw new Error(`Can't parse "${t}" in formula "${formula}"`);
            modifier += num;
        }
    }

    if (groups.length === 0 && modifier === 0) {
        throw new Error(`No dice found in formula "${formula}"`);
    }

    return { groups, modifier };
}

/** Roll dice using standard notation. Returns structured result. */
export function roll(formula: string, reason?: string): RollResult {
    const { groups, modifier } = parseDiceFormula(formula);
    const result: RollResult = { formula, total: modifier, groups: [], modifier, reason };

    for (const group of groups) {
        const absCount = Math.abs(group.count);
        const negative = group.count < 0;
        const rolls: number[] = [];

        for (let i = 0; i < absCount; i++) {
            rolls.push(rollDie(group.sides));
        }

        let kept = [...rolls];
        if (group.keepHighest && group.keepHighest < rolls.length) {
            kept = [...rolls].sort((a, b) => b - a).slice(0, group.keepHighest);
        } else if (group.keepLowest && group.keepLowest < rolls.length) {
            kept = [...rolls].sort((a, b) => a - b).slice(0, group.keepLowest);
        }

        const subtotal = kept.reduce((sum, v) => sum + v, 0) * (negative ? -1 : 1);

        let notation = `${absCount}d${group.sides}`;
        if (group.keepHighest) notation += `kh${group.keepHighest}`;
        if (group.keepLowest) notation += `kl${group.keepLowest}`;
        if (negative) notation = `-${notation}`;

        result.groups.push({ notation, sides: group.sides, rolls, kept, subtotal });
        result.total += subtotal;
    }

    return result;
}

/** Format a roll result into a human-readable string. */
/** The rolls not kept, counting duplicates: [1, 4, 2, 1] keeping [4, 2, 1] dropped [1]. */
function droppedDice(rolls: number[], kept: number[]): number[] {
    const remaining = [...kept];
    return rolls.filter(v => {
        const i = remaining.indexOf(v);
        if (i === -1) return true;
        remaining.splice(i, 1);
        return false;
    });
}

export function formatRoll(r: RollResult): string {
    const lines: string[] = [];

    if (r.reason) lines.push(`Rolling for: ${r.reason}`);
    lines.push(`Roll: ${r.formula}`);

    for (const g of r.groups) {
        const droppedNote = g.rolls.length !== g.kept.length
            ? ` (kept: [${g.kept.join(', ')}], dropped: [${droppedDice(g.rolls, g.kept).join(', ')}])`
            : '';
        lines.push(`  ${g.notation}: [${g.rolls.join(', ')}]${droppedNote} = ${g.subtotal}`);
    }

    if (r.modifier !== 0) {
        lines.push(`  Modifier: ${r.modifier >= 0 ? '+' : ''}${r.modifier}`);
    }

    lines.push(`Total: ${r.total}`);
    return lines.join('\n');
}
