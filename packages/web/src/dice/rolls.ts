import type { CombatEvent, InitiativePrompt } from '../lib/types';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';

/** Presentation only: these numbers have already been rolled by the engine. */
export interface DiceRoll {
    appearance?: DiceAppearance;
    who: string;
    label: string;
    values: number[];
    kept: number;
    modifier?: number;
    total?: number;
    target?: string;
    outcome?: string;
    success?: boolean;
    advantage?: string;
    rollMode?: 'advantage' | 'disadvantage';
}

const CHECK = /^\*\*(.+?)\*\* — (.+?) check \(DC (\d+)\)\s*\nd20(?: advantage \(([^)]+)\): \[([^\]]+)\] →|:) (\d+) ([+-]\d+) = \*\*(-?\d+)\*\* vs DC \d+\s*\n\*\*(PASS|FAIL)\*\*/;
const validFace = (n: number) => Number.isInteger(n) && n >= 1 && n <= 20;

export function skillRoll(result: string | null, appearance?: DiceAppearance): DiceRoll | null {
    const m = result && CHECK.exec(result);
    if (!m) return null;
    const [, who, skill, dc, advantage, pair, natural, mod, total, outcome] = m;
    const values = pair ? pair.split(',').map(Number) : [Number(natural)];
    const kept = values.indexOf(Number(natural));
    if (!values.every(validFace) || values.length > 2 || kept < 0) return null;
    return { who, label: `${skill} check`, values, kept, modifier: Number(mod), total: Number(total), ...(appearance && { appearance }),
        target: `DC ${dc}`, outcome: outcome === 'PASS' ? 'Success' : 'Failure', success: outcome === 'PASS', advantage,
        rollMode: advantage ? 'advantage' : undefined };
}

export function eventRoll(event: CombatEvent | undefined): DiceRoll | null {
    if (!event) return null;
    let result: DiceRoll;
    switch (event.type) {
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
