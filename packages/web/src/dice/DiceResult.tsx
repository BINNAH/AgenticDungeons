import type { RollCheck } from './check-chance';
import { diceSum, keptDice, singleD20, type DiceRoll } from './rolls';

export type RollPhase = 'rolling' | 'die' | 'total' | 'outcome';

/** The authoritative total on a scale, with a marker for the target when known. */
export function DiceResult({ roll, check, phase = 'outcome' }: { roll?: DiceRoll; check?: RollCheck; phase?: RollPhase }) {
    const revealed = !!roll && (phase === 'total' || phase === 'outcome');
    const natural = roll ? diceSum(roll) : undefined;
    const total = roll ? (roll.total ?? natural!) : undefined;
    const targetText = roll
        ? (roll.target ?? (/^Death sav/i.test(roll.label) ? 'DC 10' : check ? `DC ${check.dc}` : undefined))
        : (check ? `DC ${check.dc}` : undefined);
    const target = Number(targetText?.match(/^(?:DC|AC) (-?\d+(?:\.\d+)?)$/)?.[1]);
    const hasTarget = Number.isFinite(target);
    let minimum = 0;
    let maximum = 20;
    if (roll && (revealed || !check)) {
        const modifier = roll.modifier ?? total! - natural!;
        minimum = Math.min(0, keptDice(roll).length + modifier, revealed ? total! : 0, hasTarget ? target : 0);
        maximum = Math.max(1, keptDice(roll).reduce((sum, i) => sum + (roll.sides?.[i] ?? 20), 0) + modifier, revealed ? total! : 0, hasTarget ? target : 0);
    } else if (check) {
        const bonusMatch = check.bonus?.dice.replace(/\s/g, '').match(/^(\d*)d(\d+)$/i);
        const bonusMax = bonusMatch ? Number(bonusMatch[1] || 1) * Number(bonusMatch[2]) : 0;
        minimum = Math.min(0, 1 + check.modifier, hasTarget ? target : 0);
        maximum = Math.max(1, 20 + check.modifier + bonusMax, hasTarget ? target : 0);
    }
    const position = (value: number) => (value - minimum) / (maximum - minimum) * 100;
    const special = revealed && roll && singleD20(roll) && (natural === 1 || natural === 20) ? `Natural ${natural}` : undefined;
    const tone = revealed && phase === 'outcome' && roll ? roll.success === true ? ' is-success' : roll.success === false ? ' is-failure' : '' : '';
    const headingLabel = revealed && roll?.success === undefined && phase === 'outcome' && roll.outcome ? roll.outcome : 'Roll result';
    return <div className={`dice-tray-result roll-result${tone}${revealed ? '' : ' is-pending'}`} aria-live="polite" aria-atomic="true">
        <div className="roll-result-heading">
            <span>{headingLabel}{special && <small> · {special}</small>}</span>
            <span>
                {revealed ? <strong>{total}</strong> : <strong className="roll-result-pending" aria-hidden="true">—</strong>}
                {hasTarget && <span className="roll-result-target"> / {targetText}</span>}
            </span>
        </div>
        <div className="roll-result-track" {...(revealed ? {
            role: 'meter' as const,
            'aria-label': 'Roll result',
            'aria-valuemin': minimum,
            'aria-valuemax': maximum,
            'aria-valuenow': total,
            'aria-valuetext': `${total}${hasTarget ? ` against ${targetText}` : ''}${phase === 'outcome' && roll?.outcome ? `; ${roll.outcome}` : ''}`,
        } : { 'aria-hidden': true as const })}>
            <span className="roll-result-fill" style={{ width: revealed ? `${position(total!)}%` : '0%' }} />
            {hasTarget && <span className="roll-result-marker" style={{ left: `${position(target)}%` }} aria-hidden="true" />}
        </div>
    </div>;
}
