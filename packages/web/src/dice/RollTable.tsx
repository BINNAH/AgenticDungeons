import type { HTMLAttributes, ReactNode } from 'react';
import { CheckTarget } from './CheckTarget';
import { DiceResult, type RollPhase } from './DiceResult';
import { RollChance } from './RollChance';
import type { RollCheck } from './check-chance';
import { diceSum, type DiceRoll } from './rolls';
import './roll-table.css';

/** Targets are presentation only; success always comes from the engine. */
export function rollTarget(roll?: DiceRoll) {
    const match = roll?.target?.match(/^(DC|AC) (-?\d+(?:\.\d+)?)$/);
    if (match) return { dc: Number(match[2]), modifier: roll?.modifier ?? 0, rules: match[1] === 'AC' ? 'attack' as const : 'check' as const };
    if (roll && /^Death sav/i.test(roll.label)) return { dc: 10, modifier: 0, rules: 'death-save' as const };
    return undefined;
}

/** One table for prompts, live throws, battle rolls, and compact transcript results. */
export function RollTable({ children, check, dice = '1d20', roll, phase = 'outcome', compact = false,
    className = '', stageClassName = '', stageProps, showChance = true, showResult = Boolean(roll || check),
}: {
    children: ReactNode;
    check?: RollCheck;
    dice?: string;
    roll?: DiceRoll;
    phase?: RollPhase;
    compact?: boolean;
    className?: string;
    stageClassName?: string;
    stageProps?: HTMLAttributes<HTMLDivElement>;
    showChance?: boolean;
    showResult?: boolean;
}) {
    const target = check ?? rollTarget(roll);
    const settled = phase === 'outcome';
    const total = roll && (roll.total ?? diceSum(roll));
    const verdict = roll?.success === true ? 'SUCCEED' : roll?.success === false ? 'FAILURE' : undefined;
    const rolling = phase === 'rolling';
    return <div className={`roll-table-region${compact ? ' is-compact' : ''}`}>
        <div className={`roll-table${target || verdict ? ' has-target' : ''}${rolling ? ' is-rolling' : ''} ${className}`}>
            <div className="roll-table-target">{target && <CheckTarget {...target} compact />}</div>
            <div {...stageProps} className={`roll-table-dice ${stageClassName}`}>
                {children}
            </div>
            <div className="roll-table-verdict" role="status" aria-live="polite" aria-atomic="true">
                {roll && settled && <strong className={`roll-table-outcome${roll.success === true ? ' is-success' : roll.success === false ? ' is-failure' : ''}`}>
                    {verdict ?? <><span className="roll-table-total-label">Total</span>{total}</>}
                </strong>}
            </div>
        </div>
        {check && showChance && <RollChance check={check} dice={dice} />}
        {showResult && <DiceResult roll={roll} check={check} phase={phase} />}
    </div>;
}
