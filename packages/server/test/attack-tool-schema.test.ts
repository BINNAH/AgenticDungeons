import { expect, it } from 'vitest';
import { validateToolArguments } from '@mariozechner/pi-ai';
import { unitAction } from '@agentic-dungeons/engine';

function validate(args: Record<string, unknown>) {
    return validateToolArguments(unitAction, { type: 'toolCall', id: 'attack', name: unitAction.name, arguments: args });
}

it.each([undefined, '', ' \t ', null])('rejects attack target %j through the web agent validator', target => {
    // Reproduce the model filling irrelevant fields while omitting the actual target.
    expect(() => validate({ character_name: 'Aria', action_type: 'attack', detail: 'Longsword (coated)', spell_level: 1,
        ...(target === undefined ? {} : { target }),
    })).toThrow(/Validation failed/);
});

it('also requires a target when the attack action is capitalized', () => {
    expect(() => validate({ character_name: 'Aria', action_type: 'Attack' })).toThrow(/Validation failed/);
});

it('accepts an explicit attack target', () => {
    const args = { character_name: 'Aria', action_type: 'attack', target: 'Goblin 1' };
    expect(validate(args)).toEqual(args);
});

it.each(['dodge', 'dash', 'disengage', 'help', 'hide', 'stand_up', 'rage'])('keeps target optional for %s', action_type => {
    const args = { character_name: 'Aria', action_type };
    expect(validate(args)).toEqual(args);
});

it('keeps target optional for self-targeted spells', () => {
    const args = { character_name: 'Bram', action_type: 'cast', detail: 'Shield' };
    expect(validate(args)).toEqual(args);
});
