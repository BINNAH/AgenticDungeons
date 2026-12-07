import { checkChance, type RollCheck } from './check-chance';
import { RollChance } from './RollChance';
import { diceSum, keptDice, singleD20, type DiceRoll } from './rolls';

export type RollPhase = 'rolling' | 'die' | 'total' | 'outcome';

/** The authoritative total on a single bar, with a target tick and optional chance of success. */
export function DiceResult({ roll, check, dice = '1d20', phase = 'outcome', showChance = true }: {
    roll?: DiceRoll;
    check?: RollCheck;
    dice?: string;
    phase?: RollPhase;
    showChance?: boolean;
}) {
    const revealed = !!roll && (phase === 'total' || phase === 'outcome');
    const natural = roll ? diceSum(roll) : undefined;
    const total = roll ? (roll.total ?? natural!) : undefined;
    const targetText = roll
        ? (roll.target ?? (/^Death sav/i.test(roll.label) ? 'DC 10' : check ? `DC ${check.dc}` : undefined))
        : (check ? `DC ${check.dc}` : undefined);
    const target = Number(targetText?.match(/^(?:DC|AC) (-?\d+(?:\.\d+)?)$/)?.[1]);
    const hasTarget = Number.isFinite(target);
    const bonusMatch = check?.bonus?.dice.replace(/\s/g, '').match(/^(\d*)d(\d+)$/i);
    const bonusMax = bonusMatch ? Number(bonusMatch[1] || 1) * Number(bonusMatch[2]) : 0;
    const modifier = roll && (revealed || !check)
        ? (roll.modifier ?? total! - natural!)
        : (check?.modifier ?? 0);
    let minimum = 0;
    let maximum = 20;
    if (roll && (revealed || !check)) {
        minimum = Math.min(0, keptDice(roll).length + modifier, revealed ? total! : 0, hasTarget ? target : 0);
        maximum = Math.max(1, keptDice(roll).reduce((sum, i) => sum + (roll.sides?.[i] ?? 20), 0) + modifier, revealed ? total! : 0, hasTarget ? target : 0);
    } else if (check) {
        minimum = Math.min(0, 1 + check.modifier, hasTarget ? target : 0);
        maximum = Math.max(1, 20 + check.modifier + bonusMax, hasTarget ? target : 0);
    }
    const position = (value: number) => (value - minimum) / (maximum - minimum) * 100;
    const clamp = (value: number) => Math.max(0, Math.min(100, value));
    const markerPos = hasTarget ? clamp(position(target)) : undefined;
    const hasBonus = modifier > 0;
    const bonusStart = clamp(position(0));
    const bonusEndValue = revealed ? Math.min(modifier, total!) : modifier;
    const bonusEnd = hasBonus ? clamp(position(bonusEndValue)) : bonusStart;
    const bonusWidth = Math.max(0, bonusEnd - bonusStart);
    const bonusStacked = revealed && hasBonus && total! > modifier && bonusWidth > 0;
    const showBonusDie = !revealed && bonusMax > 0;
    const bonusDieStart = clamp(position(Math.max(0, modifier)));
    const bonusDieWidth = showBonusDie ? Math.max(0, clamp(position(Math.max(0, modifier) + bonusMax)) - bonusDieStart) : 0;
    const hasPenalty = !revealed && modifier < 0;
    const odds = check && showChance && hasTarget ? checkChance(check, dice) : null;
    const special = revealed && roll && singleD20(roll) && (natural === 1 || natural === 20) ? `Natural ${natural}` : undefined;
    const tone = revealed && phase === 'outcome' && roll ? roll.success === true ? ' is-success' : roll.success === false ? ' is-failure' : '' : '';
    const headingLabel = revealed && roll?.success === undefined && phase === 'outcome' && roll.outcome ? roll.outcome : 'Roll result';
    const showPassZone = hasTarget && markerPos! < 100 && (!odds || odds.percent > 0);
    return <div className={`dice-tray-result roll-result${tone}${revealed ? '' : ' is-pending'}${odds ? ' has-chance' : ''}`}>
        <div className="roll-result-heading" aria-live="polite" aria-atomic="true">
            <span>
                {headingLabel}
                {special && <small> · {special}</small>}
                {!revealed && hasBonus && <small className="roll-result-bonus-note"> · +{modifier} bonus{check?.bonus ? ` + ${check.bonus.dice}` : ''}</small>}
                {!revealed && !hasBonus && check?.bonus && <small className="roll-result-bonus-note"> · +{check.bonus.dice} {check.bonus.label}</small>}
                {hasPenalty && <small className="roll-result-penalty">−{Math.abs(modifier)}</small>}
            </span>
            <span>
                {revealed ? <strong>{total}</strong>
                    : <strong className={`roll-result-pending${hasBonus ? ' is-bonus' : ''}`} aria-hidden="true">{hasBonus ? `+${modifier}` : '—'}</strong>}
                {hasTarget && <span className="roll-result-target"> / {targetText}</span>}
            </span>
        </div>
        <div className="roll-result-bar">
            {odds && check && <RollChance check={check} dice={dice} odds={odds} markerPosition={markerPos!} />}
            <div className="roll-result-track" {...(revealed ? {
                role: 'meter' as const,
                'aria-label': 'Roll result',
                'aria-valuemin': minimum,
                'aria-valuemax': maximum,
                'aria-valuenow': total,
                'aria-valuetext': `${total}${hasTarget ? ` against ${targetText}` : ''}${phase === 'outcome' && roll?.outcome ? `; ${roll.outcome}` : ''}`,
            } : { 'aria-hidden': true as const })}>
                <div className="roll-result-clip" aria-hidden="true">
                    {showPassZone && <span className={`roll-result-zone${markerPos === 0 ? ' is-full' : ''}`} style={{ left: `${markerPos}%` }} />}
                    <span className="roll-result-fill" style={{ width: revealed ? `${position(total!)}%` : '0%' }} />
                    {bonusWidth > 0 && <span className={`roll-result-bonus${bonusStacked ? ' is-stacked' : ''}`}
                        style={{ left: `${bonusStart}%`, width: `${bonusWidth}%` }} title={`+${modifier} bonus`} />}
                    {bonusStacked && <span className="roll-result-bonus-seam" style={{ left: `${bonusEnd}%` }} />}
                    {bonusDieWidth > 0 && <span className="roll-result-bonus-die"
                        style={{ left: `${bonusDieStart}%`, width: `${bonusDieWidth}%` }} title={`+${check!.bonus!.dice} ${check!.bonus!.label}`} />}
                </div>
                {hasTarget && <span className="roll-result-marker" style={{ left: `${markerPos}%` }} aria-hidden="true" />}
            </div>
        </div>
    </div>;
}
