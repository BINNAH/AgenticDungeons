import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ToolCard } from '../src/play/items';
import type { Item } from '../src/play/transcript';

it('renders plain outcome lines in chat with no expandable combat log or arithmetic', () => {
    const item: Extract<Item, { kind: 'tool' }> = {
        kind: 'tool', key: 'attack', name: 'unit_action', args: {}, result: 'hit', isError: false, live: false, timestamp: 1,
        events: [
            { type: 'attack', attacker: 'Aria', target: 'Wolf', roll: 16, modifier: 4, total: 20, ac: 13, hit: true },
            { type: 'damage', attacker: 'Aria', target: 'Wolf', amount: 4, formula: '1d6+2', hp: 7, hp_max: 11 },
        ],
    };
    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('Combat outcomes');
    expect(html).toContain('Aria</strong>');
    expect(html).toContain('hits Wolf for 4 damage!');
    expect(html).not.toMatch(/<details|<summary|Actions &amp; outcomes|vs AC|1d6|7\/11/);
});
