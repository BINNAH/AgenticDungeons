import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { DiceRollCard } from '../src/dice/DiceRollCard';
import { dismissDice, finishDice, presentDice, resetDice, useDiceTray } from '../src/dice/presentation';
import { skillRoll } from '../src/dice/rolls';

afterEach(resetDice);

const roll = skillRoll('**Aria** — athletics check (DC 25)\nd20 advantage (Rage): [4, 20] → 20 +2 = **22** vs DC 25\n**FAIL**')!;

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
