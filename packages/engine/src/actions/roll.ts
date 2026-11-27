/**
 * roll_dice: free dice for anything no other action covers.
 */
import { Type } from '@sinclair/typebox';
import { formatRoll, roll } from '../dice';
import { defineAction, textResult } from './types';

export const rollDice = defineAction({
    name: 'roll_dice',
    label: 'Roll Dice',
    description: 'Roll dice for anything no other tool covers (random tables, a wandering monster check). Attacks, spells, saves, and skill checks have their own tools.',
    parameters: Type.Object({
        formula: Type.String({ description: 'Dice notation, e.g. "1d20", "2d6+3", "4d6kh3" (keep highest 3)' }),
        reason: Type.Optional(Type.String({ description: 'What the roll is for' })),
    }),
    async execute(_ctx, params) {
        try {
            return textResult(formatRoll(roll(params.formula, params.reason)));
        } catch (err) {
            const why = err instanceof Error ? `${err.message}. ` : '';
            return textResult(`${why}Use dice notation like 1d20, 2d6+3, or 4d6kh3 (keep the highest 3).`);
        }
    },
});
