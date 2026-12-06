import type { DiceRoll } from './rolls';

/** The same authoritative arithmetic in the temporary tray and saved chat card. */
export function DiceResult({ roll, phase = 'outcome' }: {
    roll: DiceRoll; phase?: 'rolling' | 'die' | 'total' | 'outcome';
}) {
    const keptIndices = roll.keptIndices ?? [roll.kept];
    const singleD20 = keptIndices.length === 1 && (roll.sides?.[roll.kept] ?? 20) === 20;
    const natural = keptIndices.length === 1
        ? roll.values[roll.kept]
        : keptIndices.reduce((sum, idx) => sum + roll.values[idx], 0);
    const droppedSome = keptIndices.length < roll.values.length;
    const total = phase === 'total' || phase === 'outcome';
    return <div className="dice-tray-result" role="status" aria-live="polite" aria-atomic="true">
        {phase !== 'rolling' ? <>
            <span className="dice-tray-natural">{natural}</span>
            {droppedSome && <span className="dice-tray-kept">kept</span>}
            {total && roll.modifier !== undefined && <span className="dice-tray-math">{roll.modifier >= 0 ? '+' : '−'} {Math.abs(roll.modifier)} <span>=</span> <strong>{roll.total}</strong></span>}
            {total && roll.target && <span className="dice-tray-target">vs {roll.target}</span>}
            {phase === 'outcome' && <>
                {roll.outcome && <span className={`dice-tray-outcome ${roll.success === true ? 'is-success' : roll.success === false ? 'is-failure' : ''}`}>{roll.outcome}</span>}
                {singleD20 && (natural === 20 || natural === 1) && <span className="dice-tray-special">Natural {natural}{natural === 20 ? '!' : ''}</span>}
            </>}
        </> : roll.target ? <span className="dice-tray-target">vs {roll.target}</span>
            : <span className="dice-tray-suspense">A little luck goes a long way.</span>}
    </div>;
}
