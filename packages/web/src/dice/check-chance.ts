import type { PlayerRollPrompt } from '../lib/types';

export type RollCheck = NonNullable<PlayerRollPrompt['check']>;

/** Exact odds for the engine's total-based checks/saves; no dice are drawn. */
export function checkChance(check: RollCheck, dice: string) {
    if (!Number.isFinite(check.dc) || !Number.isFinite(check.modifier)) return null;
    const mode = check.rollMode ?? (/\bdisadvantage\b/i.test(dice) ? 'disadvantage'
        : /\badvantage\b/i.test(dice) ? 'advantage' : 'normal');
    if (check.autoFailReason) return { percent: 0, successes: 0, outcomes: 20, mode };

    // Guidance and Bless currently add one die. Don't invent odds for unknown formulas.
    const bonusMatch = check.bonus?.dice.replace(/\s/g, '').match(/^1?d([1-9]\d{0,2}|1000)$/i);
    if (check.bonus && !bonusMatch) return null;
    const bonusSides = bonusMatch ? Number(bonusMatch[1]) : 0;
    const outcomes = (mode === 'normal' ? 20 : 400) * (bonusSides || 1);
    let successes = 0;
    for (let bonus = bonusSides ? 1 : 0; bonus <= bonusSides; bonus++) {
        const faces = Math.max(0, Math.min(20, 21 - Math.ceil(check.dc - check.modifier - bonus)));
        successes += mode === 'advantage' ? 400 - (20 - faces) ** 2
            : mode === 'disadvantage' ? faces ** 2 : faces;
    }
    return { percent: successes / outcomes * 100, successes, outcomes, mode };
}
