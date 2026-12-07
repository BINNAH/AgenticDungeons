import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RollTable } from '../src/dice/RollTable';
import { DiceResult } from '../src/dice/DiceResult';
import type { DiceRoll } from '../src/dice/rolls';

const roll: DiceRoll = { who: 'Aria', label: 'Check', values: [3], kept: 0, modifier: 0, total: 3, target: 'DC 17', success: false, outcome: 'Failure' };

it.each([false, true])('keeps target, dice, and a plain verdict in order (compact: %s)', compact => {
    const html = renderToStaticMarkup(createElement(RollTable, { roll, compact, check: { dc: 17, modifier: 0 }, children: 'dice here' }));
    expect(html.indexOf('To pass')).toBeLessThan(html.indexOf('dice here'));
    expect(html.indexOf('dice here')).toBeLessThan(html.indexOf('>FAILURE<'));
    expect(html).toContain('20% chance of success');
    expect(html).toContain('aria-valuenow="3"');
    expect(html).toContain('style="width:15%"');
    expect(html).toContain('style="left:85%"');
    expect(html).not.toContain('dice-tray-math');
});

it.each(['rolling', 'die', 'total'] as const)('withholds the verdict during %s and keeps the result bar open with its target tickline', phase => {
    const html = renderToStaticMarkup(createElement(RollTable, { roll, phase, children: 'dice' }));
    expect(html).toContain('DC 17');
    expect(html).not.toContain('FAILURE');
    expect(html).not.toContain('is-failure');
    expect(html).toContain('roll-result-track');
    expect(html).toContain('style="left:85%"');
    if (phase === 'rolling') expect(html).toContain('is-rolling');
    else expect(html).not.toContain('is-rolling');
    if (phase !== 'total') {
        expect(html).not.toContain('aria-valuenow');
        expect(html).toContain('style="width:0%"');
        expect(html).toContain('roll-result-pending');
    } else {
        expect(html).toContain('aria-valuenow="3"');
        expect(html).toContain('style="width:15%"');
    }
});

it('shows the combined empty roll bar with chance anchored over the DC tickline before rolling', () => {
    const html = renderToStaticMarkup(createElement(RollTable, { check: { dc: 17, modifier: 0 }, dice: '1d20', children: 'ready' }));
    expect(html).toContain('Roll result');
    expect(html).toContain('/ DC 17');
    expect(html).toContain('20% chance of success');
    expect(html).toContain('left:85%;transform:translateX(-85%)');
    expect(html).toContain('roll-result-track');
    expect(html).not.toContain('roll-chance-track');
    expect(html).toContain('style="width:0%"');
    expect(html).toContain('style="left:85%"');
    expect(html).toContain('roll-result-zone');
    expect(html).not.toContain('aria-valuenow');
    expect(html).not.toContain('role="meter"');

    // Impossible DC places the tick and 0% chance at the far right with no pass zone.
    const impossible = renderToStaticMarkup(createElement(RollTable, { check: { dc: 25, modifier: 0 }, dice: '1d20', children: 'ready' }));
    expect(impossible).toContain('0% chance of success');
    expect(impossible).toContain('left:100%;transform:translateX(-100%)');
    expect(impossible).not.toContain('roll-result-zone');
});

it('fills the single bar green on success and red on failure', () => {
    const pass = renderToStaticMarkup(createElement(RollTable, {
        check: { dc: 17, modifier: 0 },
        roll: { ...roll, values: [18], total: 18, success: true, outcome: 'Success' },
        children: 'dice',
    }));
    expect(pass).toContain('roll-result is-success has-chance');
    expect(pass).toContain('style="width:90%"');
    expect(pass).toContain('style="left:85%"');
    expect(pass).toContain('20% chance of success');
    expect(pass).not.toContain('roll-chance-track');

    const fail = renderToStaticMarkup(createElement(RollTable, {
        check: { dc: 17, modifier: 0 },
        roll,
        children: 'dice',
    }));
    expect(fail).toContain('roll-result is-failure has-chance');
    expect(fail).toContain('style="width:15%"');
    expect(fail).toContain('style="left:85%"');
});

it('uses the engine verdict even when a natural 20 falls short of a check DC', () => {
    const html = renderToStaticMarkup(createElement(RollTable, { roll: { ...roll, values: [20], total: 20, target: 'DC 25' }, children: 'dice' }));
    expect(html).toContain('>FAILURE<');
    expect(html).not.toContain('>SUCCEED<');
});

it('honors attack natural-roll rules without applying them to checks', () => {
    const html = renderToStaticMarkup(createElement(RollTable, { roll: { ...roll, values: [20], total: 20, target: 'AC 25', success: true, outcome: 'Critical hit!' }, children: 'dice' }));
    expect(html).toContain('AC 25');
    expect(html).toContain('Natural 20 needed');
    expect(html).toContain('is-success">SUCCEED</strong>');
    const low = renderToStaticMarkup(createElement(RollTable, { roll: { ...roll, modifier: 20, target: 'AC 10' }, children: 'dice' }));
    expect(low).toContain('Roll 2+ on the d20');
});

it('shows the death-save threshold and keeps neutral rolls free of invented verdicts', () => {
    const death = renderToStaticMarkup(createElement(RollTable, { roll: { ...roll, label: 'Death save', target: undefined }, children: 'dice' }));
    expect(death).toContain('DC 10');
    expect(death).toContain('>FAILURE<');
    const initiative = renderToStaticMarkup(createElement(RollTable, { roll: { ...roll, label: 'Initiative', target: undefined, success: undefined, outcome: undefined }, children: 'dice' }));
    expect(initiative).toContain('Total');
    expect(initiative).not.toContain('To pass');
    expect(initiative).not.toContain('SUCCEED');
});

it('keeps negative totals, impossible targets, and multi-die totals on a bounded scale', () => {
    const negative = renderToStaticMarkup(createElement(DiceResult, { roll: { ...roll, values: [1], modifier: -5, total: -4, target: 'DC 30' } }));
    expect(negative).toContain('aria-valuemin="-4"');
    expect(negative).toContain('aria-valuemax="30"');
    expect(negative).toContain('style="width:0%"');
    const damage = renderToStaticMarkup(createElement(DiceResult, { roll: { who: 'Aria', label: 'Damage', values: [4, 5], sides: [6, 6], kept: 0, keptIndices: [0, 1], total: 12, modifier: 3 } }));
    expect(damage).toContain('aria-valuemax="15"');
    expect(damage).toContain('aria-valuenow="12"');
    expect(damage).toContain('style="width:80%"');
    expect(damage).not.toContain('roll-result-marker');
});

it('pre-fills positive modifiers on the proportional bar and keeps the bonus segment stacked after rolling', () => {
    const preRoll = renderToStaticMarkup(createElement(RollTable, {
        check: { dc: 15, modifier: 5 },
        dice: '1d20 +5',
        children: 'ready',
    }));
    // Scale is 0..25: +5 fills 0..20%, DC 15 sits at 60%, die fill starts at 0%.
    expect(preRoll).toContain('roll-result-bonus');
    expect(preRoll).toContain('style="left:0%;width:20%"');
    expect(preRoll).toContain('style="left:60%"');
    expect(preRoll).toContain('style="width:0%"');
    expect(preRoll).toContain('+5 bonus');
    expect(preRoll).toContain('>+5<');
    expect(preRoll).not.toContain('roll-result-bonus-seam');

    const landed = renderToStaticMarkup(createElement(RollTable, {
        check: { dc: 15, modifier: 5 },
        roll: { who: 'Aria', label: 'Perception check', values: [12], kept: 0, modifier: 5, total: 17, target: 'DC 15', success: true, outcome: 'Success' },
        dice: '1d20 +5',
        children: 'dice',
    }));
    // Total 17/25 = 68%; +5 bonus remains stacked at 0..20% with a divider seam at 20%.
    expect(landed).toContain('roll-result is-success has-chance');
    expect(landed).toContain('style="width:68%"');
    expect(landed).toContain('roll-result-bonus is-stacked');
    expect(landed).toContain('style="left:0%;width:20%"');
    expect(landed).toContain('roll-result-bonus-seam');
    expect(landed).toContain('style="left:20%"');
});

it('previews bonus dice as a dashed extension and flags negative modifiers without pre-filling the bar', () => {
    const guided = renderToStaticMarkup(createElement(DiceResult, {
        check: { dc: 15, modifier: 5, bonus: { label: 'Guidance', dice: '1d4' } },
        dice: '1d20 +5',
    }));
    // Scale is 0..29: +5 bonus is 5/29, +1d4 dashed preview follows it for 4/29.
    expect(guided).toContain('roll-result-bonus');
    expect(guided).toContain('roll-result-bonus-die');
    expect(guided).toContain('+5 bonus + 1d4');

    const penalized = renderToStaticMarkup(createElement(DiceResult, {
        check: { dc: 15, modifier: -2 },
        dice: '1d20 -2',
    }));
    expect(penalized).not.toContain('roll-result-bonus"');
    expect(penalized).toContain('roll-result-penalty');
    expect(penalized).toContain('−2');
    expect(penalized).toContain('>—<');
});

it('resets battle-dice-stage width to auto inside roll-table so negative margins span the full table', () => {
    const css = readFileSync(new URL('../src/dice/roll-table.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.roll-table\s+\.battle-dice-stage\s*\{[^}]*width:\s*auto\b/);
});

it('positions roll card replay and skip controls absolutely so toggling them never shifts card copy', () => {
    const css = readFileSync(new URL('../src/dice/dice-roll-card.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.dice-roll-card\s+\.dice-tray-heading\s*\{[^}]*position:\s*relative\b/);
    expect(css).toMatch(/\.dice-roll-card\s+\.dice-tray-heading\s+button\s*\{[^}]*position:\s*absolute\b/);
});
