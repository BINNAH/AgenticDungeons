import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { DiceRollCard } from '../src/dice/DiceRollCard';
import { RollCardResult } from '../src/dice/RollCardResult';
import { dismissDice, finishDice, presentDice, resetDice, startDiceHandoff, useDiceTray } from '../src/dice/presentation';
import { freeRoll, saveRoll, skillRoll } from '../src/dice/rolls';
import { ToolCard } from '../src/play/items';
import { applyLive, fromTranscript, type Item } from '../src/play/transcript';
import { diceBackgrounds, diceThemes } from '../src/dice/themes';

afterEach(resetDice);

const roll = skillRoll('**Aria** — athletics check (DC 25)\nd20 advantage (Rage): [4, 20] → 20 +2 = **22** vs DC 25\n**FAIL**')!;

it('starts a shared throw inside its card without revealing the dice, total, or outcome early', () => {
    const html = renderToStaticMarkup(createElement(RollCardResult, { roll, animate: true }));
    expect(html).toContain('dice-tray-canvas');
    expect(html).toContain('Rolling 2d20');
    expect(html).toContain('Skip dice animation');
    expect(html).not.toContain('Rolled 4 and 20');
    expect(html).not.toContain('>22<');
    expect(html).not.toContain('Failure');
    expect(html).not.toContain('is-twenty');
    expect(html).not.toContain('Natural 20');
});

it('keeps server-supplied character styles and recorded throws in live and reloaded rolls, including instant result cards', () => {
    const appearance = { color: 'ruby', background: 'ocean' } as const;
    const diceThrow = { seed: 424242, gesture: { origin: { x: 0.25, y: 0.75 }, direction: { x: 1, y: 0 }, power: 0.8, spin: 0.2 } };
    const result = '**Aria** — perception check (DC 12)\nd20: 18 +1 = **19** vs DC 12\n**PASS**\nAttempt: Look for tracks near the well.';
    const live = applyLive([], { type: 'tool_end', id: 'roll', name: 'skill_check', result, isError: false, diceAppearance: appearance, diceThrow });
    const saved = fromTranscript([{ kind: 'tool', name: 'skill_check', args: {}, result, isError: false, timestamp: 1, details: { diceAppearance: appearance, diceThrow } }]);
    for (const item of [live[0], saved[0]]) {
        if (item.kind !== 'tool') throw new Error('Expected a roll');
        const styled = skillRoll(item.result, item.diceAppearance, item.diceThrow)!;
        expect(styled.appearance).toEqual(appearance);
        expect(styled.throw).toEqual(diceThrow);
        expect(styled.reason).toBe('Look for tracks near the well.');
        const html = renderToStaticMarkup(createElement(DiceRollCard, { roll: styled }));
        expect(html).toContain(`--dice-body:${diceThemes.ruby.body}`);
        expect(html).toContain(`--tray-rail:${diceBackgrounds.ocean.rail}`);
        expect(html).toContain('Rolled 18');
        expect(html).toContain('<p class="dice-roll-reason">Look for tracks near the well.</p>');
        expect(html).not.toContain('Let fate decide');
        const compact = renderToStaticMarkup(createElement(DiceRollCard, { roll: styled, holding: true }));
        expect(compact).toContain('Look for tracks near the well.');
        expect(compact).not.toContain('Success');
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
    expect(html).toContain('22 against DC 25');
    expect(html).toContain('>FAILURE<');
    expect(html).toContain('Natural 20');
    expect(html).toContain('role="meter"');
    expect(html).not.toContain('dice-tray-math');
    expect(html).toContain('aria-label="Replay dice roll"');
    expect(html).not.toContain('Skip');
    expect(html).not.toContain('Continue');
    expect(html).not.toContain('<canvas');
});

it('withholds the chat dice and outcome until the animation finishes', () => {
    const html = renderToStaticMarkup(createElement(DiceRollCard, { roll, holding: true }));
    expect(html).toContain('Rolling…');
    expect(html).toContain('dice-roll-status');
    expect(html).not.toContain('dice-tray-heading');
    expect(html).not.toContain('dice-roll-card-table');
    expect(html).not.toContain('Rolled 4 and 20');
    expect(html).not.toContain('Failure');
    expect(html).not.toContain('Natural 20');
    expect(html).toContain('DC 25');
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

it('hands off only a settled result and clears its target when another roll starts', async () => {
    const first = presentDice(roll);
    const a = useDiceTray.getState().queue[0];
    startDiceHandoff(a.id);
    expect(useDiceTray.getState().handoffId).toBeNull();
    finishDice(a.id);
    await first.done;
    startDiceHandoff(a.id);
    expect(useDiceTray.getState().handoffId).toBe(a.id);
    expect(useDiceTray.getState().last).toBe(a);
    const second = presentDice(roll);
    const b = useDiceTray.getState().queue[0];
    expect(useDiceTray.getState().handoffId).toBeNull();
    finishDice(b.id);
    await second.done;
    startDiceHandoff(b.id);
    startDiceHandoff(a.id);
    dismissDice(a.id);
    expect(useDiceTray.getState().handoffId).toBe(b.id);
    dismissDice(b.id);
    expect(useDiceTray.getState()).toMatchObject({ last: null, handoffId: null });
});

it('parses disadvantage and Guidance skill checks into inline DiceRollCards', () => {
    const dis = skillRoll('**Bram** — stealth check (DC 14)\nd20 disadvantage (Chain Mail): [18, 5] → 5 +2 +3 (Guidance) = **10** vs DC 14\n**FAIL** (by 4)');
    expect(dis).toMatchObject({
        who: 'Bram', label: 'stealth check', values: [18, 5], kept: 1, modifier: 5, total: 10,
        target: 'DC 14', outcome: 'Failure', success: false, rollMode: 'disadvantage', advantage: 'Chain Mail',
    });
    expect(dis?.reason).toBeUndefined(); // Older saved checks still render without invented context.
    const html = renderToStaticMarkup(createElement(DiceRollCard, { roll: dis! }));
    expect(html).toContain('disadvantage · Chain Mail');
    expect(html).toContain('Rolled 18 and 5; kept 5');
});

it('renders DM roll_dice results inline with DiceRollCard for single, advantage, and multi-die rolls', () => {
    const d20 = freeRoll('Rolling for: Guard Perception\nRoll: 1d20+2\n  1d20: [20] = 20\n  Modifier: +2\nTotal: 22');
    expect(d20).toMatchObject({ who: 'Dungeon Master', label: 'Guard Perception (1d20+2)', values: [20], kept: 0, modifier: 2, total: 22 });
    const d20Html = renderToStaticMarkup(createElement(DiceRollCard, { roll: d20! }));
    expect(d20Html).toContain('is-twenty');
    expect(d20Html).toContain('Natural 20');

    const multi = freeRoll('Rolling for: Falling rocks\nRoll: 2d6+3\n  2d6: [4, 5] = 9\n  Modifier: +3\nTotal: 12');
    expect(multi).toMatchObject({ who: 'Dungeon Master', values: [4, 5], keptIndices: [0, 1], sides: [6, 6], modifier: 3, total: 12 });
    const multiHtml = renderToStaticMarkup(createElement(DiceRollCard, { roll: multi! }));
    expect(multiHtml).toContain('Dungeon Master');
    expect(multiHtml).toContain('Falling rocks (2d6+3)');
    expect(multiHtml).toContain('>d6<');
    expect(multiHtml).toContain('<strong>12</strong>');
    expect(multiHtml).not.toContain('Natural 20');
    expect(multiHtml).not.toContain('dice-tray-kept');

    const keepHigh = freeRoll('Roll: 4d6kh3\n  4d6kh3: [2, 5, 6, 4] (kept: [6, 5, 4], dropped: [2]) = 15\nTotal: 15');
    expect(keepHigh).toMatchObject({ values: [2, 5, 6, 4], keptIndices: [1, 2, 3], total: 15 });
    const keepHtml = renderToStaticMarkup(createElement(DiceRollCard, { roll: keepHigh! }));
    expect(keepHtml).toContain('kept');

    const item: Extract<Item, { kind: 'tool' }> = {
        kind: 'tool', key: 'dm-1', name: 'roll_dice', args: { formula: '2d6+3', reason: 'Falling rocks' },
        result: 'Rolling for: Falling rocks\nRoll: 2d6+3\n  2d6: [4, 5] = 9\n  Modifier: +3\nTotal: 12',
        isError: false, events: [], live: true, timestamp: 1,
    };
    const cardHtml = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(cardHtml).toContain('dice-roll-card');
    expect(cardHtml).toContain('Falling rocks (2d6+3)');
});

it('renders saving_throw results inline with DiceRollCard and follow-up consequences', () => {
    const item: Extract<Item, { kind: 'tool' }> = {
        kind: 'tool', key: 'save-1', name: 'saving_throw', args: { character_name: 'Bram', ability: 'dex', dc: 15, reason: 'poison dart trap' },
        result: '**Bram** — DEX saving throw (poison dart trap): FAILS.', isError: false, live: true, timestamp: 1,
        events: [
            { type: 'save', target: 'Bram', ability: 'dex', roll: 6, modifier: 2, total: 8, dc: 15, saved: false, diceAppearance: { color: 'ruby', background: 'ocean' } },
            { type: 'damage', attacker: 'poison dart trap', target: 'Bram', amount: 7, formula: '2d6', hp: 5, hp_max: 12 },
            { type: 'text', content: 'Bram is now **poisoned**! (Disadvantage on attacks and ability checks)' },
        ],
    };
    expect(saveRoll(item.events, item.args)).toMatchObject({ who: 'Bram', label: 'DEX save · poison dart trap', values: [6], total: 8, target: 'DC 15', success: false });
    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('dice-roll-card');
    expect(html).toContain('Bram');
    expect(html).toContain('DEX save · poison dart trap');
    expect(html).toContain('Failed save');
    expect(html).toContain('for 7 damage');
    expect(html).toContain('Bram is now poisoned!');
});
