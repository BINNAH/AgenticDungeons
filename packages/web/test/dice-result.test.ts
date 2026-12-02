import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { DiceRollCard } from '../src/dice/DiceRollCard';
import { dismissDice, finishDice, presentDice, resetDice, useDiceTray } from '../src/dice/presentation';
import { skillRoll } from '../src/dice/rolls';
import { applyLive, fromTranscript } from '../src/play/transcript';
import { diceBackgrounds, diceThemes } from '../src/dice/themes';

afterEach(resetDice);

const roll = skillRoll('**Aria** — athletics check (DC 25)\nd20 advantage (Rage): [4, 20] → 20 +2 = **22** vs DC 25\n**FAIL**')!;

it('keeps server-supplied character styles in live and reloaded rolls, including instant result cards', () => {
    const appearance = { color: 'ruby', background: 'ocean' } as const;
    const result = '**Aria** — perception check (DC 12)\nd20: 18 +1 = **19** vs DC 12\n**PASS**';
    const live = applyLive([], { type: 'tool_end', id: 'roll', name: 'skill_check', result, isError: false, diceAppearance: appearance });
    const saved = fromTranscript([{ kind: 'tool', name: 'skill_check', args: {}, result, isError: false, timestamp: 1, details: { diceAppearance: appearance } }]);
    for (const item of [live[0], saved[0]]) {
        if (item.kind !== 'tool') throw new Error('Expected a roll');
        const styled = skillRoll(item.result, item.diceAppearance)!;
        expect(styled.appearance).toEqual(appearance);
        const html = renderToStaticMarkup(createElement(DiceRollCard, { roll: styled }));
        expect(html).toContain(`--dice-body:${diceThemes.ruby.body}`);
        expect(html).toContain(`--tray-rail:${diceBackgrounds.ocean.rail}`);
        expect(html).toContain('Rolled 18');
    }
});

it('keeps the chat card and authoritative result after the floating roll is dismissed', async () => {
    const presentation = presentDice(roll);
    const job = useDiceTray.getState().queue[0];
    finishDice(job.id);
    await presentation.done;
    dismissDice(job.id);
    expect(useDiceTray.getState().last).toBeNull();
    const html = renderToStaticMarkup(createElement(DiceRollCard, { roll }));
    expect(html).toContain('Aria');
    expect(html).toContain('athletics check');
    expect(html).toContain('advantage · Rage');
    expect(html).toContain('Rolled 4 and 20; kept 20');
    expect(html).toContain('<strong>22</strong>');
    expect(html).toContain('vs DC 25');
    expect(html).toContain('Failure');
    expect(html).toContain('Natural 20!');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<canvas');
});

it('withholds the chat dice and outcome until the animation finishes', () => {
    const html = renderToStaticMarkup(createElement(DiceRollCard, { roll, holding: true }));
    expect(html).toContain('Rolling in the dice tray');
    expect(html).not.toContain('Rolled 4 and 20');
    expect(html).not.toContain('Failure');
    expect(html).not.toContain('Natural 20');
    expect(html).not.toContain('DC 25');
});

it('does not let dismissal of an earlier result interrupt or hide the next roll', async () => {
    const first = presentDice(roll);
    const a = useDiceTray.getState().queue[0];
    finishDice(a.id);
    await first.done;
    const second = presentDice({ ...roll, values: [7], kept: 0 });
    const b = useDiceTray.getState().queue[0];
    dismissDice(a.id);
    expect(useDiceTray.getState().queue).toEqual([b]);
    finishDice(b.id);
    await second.done;
    dismissDice(a.id);
    expect(useDiceTray.getState().last).toBe(b);
    dismissDice(b.id);
    expect(useDiceTray.getState().last).toBeNull();
});
