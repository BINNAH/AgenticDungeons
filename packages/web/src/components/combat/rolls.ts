/**
 * Dice rolls pulled out of combat events, for the roll pop-up.
 */
import type { CombatEvent } from '../../lib/types';

export interface DiceRoll {
    id: string;
    who: string;
    side: 'pc' | 'npc' | 'ally';
    kind: 'attack' | 'damage' | 'initiative' | 'save' | 'death_save' | 'heal';
    /** Shown under the name: "ATTACK vs Goblin", "DEX SAVE". */
    purpose: string;
    sides: number;
    count: number;
    /** What the dice show (the sum, for several dice). */
    natural: number;
    modifier: number;
    modLabel?: string;
    total: number;
    dc?: number;
    dcLabel?: 'AC' | 'DC';
    target?: string;
    /** Individual dice for multi-dice damage. */
    dice?: number[];
    outcome?: { text: string; tone: 'gold' | 'good' | 'bad' | 'dim' };
}

type Ev<T extends CombatEvent['type']> = Extract<CombatEvent, { type: T }>;

let n = 0;
const id = (p: string) => `${p}-${++n}`;

function diceOf(formula: string): { sides: number; count: number } {
    const m = formula.match(/(\d*)d(\d+)/);
    return { count: Number(m?.[1] || 1), sides: Number(m?.[2] || 6) };
}

export function initiativeRoll(e: Ev<'initiative'>['entries'][number]): DiceRoll {
    return {
        id: id('init'), who: e.name, side: e.characterType, kind: 'initiative', purpose: 'Initiative',
        sides: 20, count: 1, natural: e.roll, modifier: e.modifier, modLabel: 'DEX', total: e.total,
    };
}

export function attackRoll(e: Ev<'attack'>, side: DiceRoll['side']): DiceRoll {
    return {
        id: id('atk'), who: e.attacker, side, kind: 'attack',
        purpose: e.spell ? `${e.spell} → ${e.target}` : `Attack → ${e.target}`,
        sides: 20, count: 1, natural: e.roll, modifier: e.modifier, total: e.total,
        dc: e.ac, dcLabel: 'AC', target: e.target,
        outcome: e.crit ? { text: 'Critical hit!', tone: 'gold' }
            : e.fumble ? { text: 'Critical miss!', tone: 'bad' }
                : e.hit ? { text: 'Hit!', tone: 'good' } : { text: 'Miss', tone: 'dim' },
    };
}

export function damageRoll(e: Ev<'damage'>, side: DiceRoll['side']): DiceRoll {
    const { sides, count } = diceOf(e.formula);
    const dice = e.subRolls && e.subRolls.length > 1 ? e.subRolls.map(r => r.natural) : undefined;
    return {
        id: id('dmg'), who: e.attacker, side, kind: 'damage', purpose: `Damage → ${e.target}`,
        sides, count, natural: dice ? dice.reduce((a, b) => a + b, 0) : e.amount, modifier: 0, total: e.amount,
        target: e.target, dice,
        outcome: e.killed ? { text: 'Slain!', tone: 'bad' } : undefined,
    };
}

export function healRoll(e: Ev<'heal'>, side: DiceRoll['side']): DiceRoll {
    const { sides, count } = diceOf(e.formula);
    return {
        id: id('heal'), who: e.caster, side, kind: 'heal', purpose: `Healing → ${e.target}`,
        sides, count, natural: e.amount, modifier: 0, total: e.amount, target: e.target,
    };
}

export function saveRoll(e: Ev<'save'>, side: DiceRoll['side']): DiceRoll {
    return {
        id: id('save'), who: e.target, side, kind: 'save', purpose: `${e.ability.toUpperCase()} save`,
        sides: 20, count: 1, natural: e.roll, modifier: e.modifier, modLabel: e.ability.toUpperCase(), total: e.total,
        dc: e.dc, dcLabel: 'DC',
        outcome: e.saved ? { text: 'Saved', tone: 'good' } : { text: 'Failed', tone: 'bad' },
    };
}

export function deathSaveRoll(e: Ev<'death_save'> & { roll: number }): DiceRoll {
    const outcome: DiceRoll['outcome'] =
        e.result === 'nat_20_revive' ? { text: 'Back on their feet!', tone: 'gold' }
            : e.result === 'success' ? { text: 'Success', tone: 'good' }
                : e.result === 'nat_1_fail' ? { text: 'Two failures!', tone: 'bad' }
                    : { text: 'Failure', tone: 'bad' };
    return {
        id: id('death'), who: e.name, side: 'pc', kind: 'death_save', purpose: 'Death saving throw',
        sides: 20, count: 1, natural: e.roll, modifier: 0, total: e.roll, dc: 10, dcLabel: 'DC', outcome,
    };
}
