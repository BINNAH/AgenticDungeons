import { diceSum, keptDice, singleD20, type DiceRoll } from './rolls';

export type RollPhase = 'rolling' | 'die' | 'total' | 'outcome';

/** The authoritative total on a scale, with a marker for the target when known. */
export function DiceResult({ roll, phase = 'outcome' }: { roll: DiceRoll; phase?: RollPhase }) {
    const revealed = phase === 'total' || phase === 'outcome';
    const natural = diceSum(roll);
    const total = roll.total ?? natural;
    const targetText = roll.target ?? (/^Death sav/i.test(roll.label) ? 'DC 10' : undefined);
    const target = Number(targetText?.match(/^(?:DC|AC) (-?\d+(?:\.\d+)?)$/)?.[1]);
    const hasTarget = Number.isFinite(target);
    const modifier = roll.modifier ?? total - natural;
    const minimum = Math.min(0, keptDice(roll).length + modifier, total, hasTarget ? target : 0);
    const maximum = Math.max(1, keptDice(roll).reduce((sum, i) => sum + (roll.sides?.[i] ?? 20), 0) + modifier, total, hasTarget ? target : 0);
    const position = (value: number) => (value - minimum) / (maximum - minimum) * 100;
    const special = singleD20(roll) && (natural === 1 || natural === 20) ? `Natural ${natural}` : undefined;
    const tone = phase === 'outcome' ? roll.success === true ? ' is-success' : roll.success === false ? ' is-failure' : '' : '';
    return <div className={`dice-tray-result roll-result${tone}`} aria-live="polite" aria-atomic="true">
        {revealed && <>
            <div className="roll-result-heading"><span>{roll.success === undefined && phase === 'outcome' && roll.outcome ? roll.outcome : 'Roll result'}{special && <small> · {special}</small>}</span>
                <span><strong>{total}</strong>{hasTarget && <span className="roll-result-target"> / {targetText}</span>}</span>
            </div>
            <div className="roll-result-track" role="meter" aria-label="Roll result" aria-valuemin={minimum}
                aria-valuemax={maximum} aria-valuenow={total} aria-valuetext={`${total}${hasTarget ? ` against ${targetText}` : ''}${phase === 'outcome' && roll.outcome ? `; ${roll.outcome}` : ''}`}>
                <span className="roll-result-fill" style={{ width: `${position(total)}%` }} />
                {hasTarget && <span className="roll-result-marker" style={{ left: `${position(target)}%` }} aria-hidden="true" />}
            </div>
        </>}
    </div>;
}
