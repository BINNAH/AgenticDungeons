import type { RollCheck } from './check-chance';
import './check-target.css';

/** Skill checks pass on the total, including natural ones and twenties. */
export function CheckTarget({ dc, modifier, bonus, autoFailReason, compact = false }: RollCheck & { compact?: boolean }) {
    const needed = Math.ceil(dc - modifier);
    const requirement = autoFailReason ? 'Automatically fails'
        : bonus ? `Total ${dc}+ with ${bonus.label}`
        : needed <= 1 ? 'Any d20 roll passes'
        : needed > 20 ? 'Even a 20 falls short' : `Roll ${needed}+ on the d20`;
    return <div className={`dice-check-target${compact ? ' is-compact' : ''}`} aria-label="Roll needed to pass">
        <div className="dice-check-target-dc"><span>To pass</span><strong>DC {dc}</strong></div>
        <div className="dice-check-target-needed"><strong>{requirement}</strong>
            {!compact && <span>{modifier >= 0 ? '+' : '−'}{Math.abs(modifier)} modifier included · total {dc}+ to pass</span>}</div>
    </div>;
}
