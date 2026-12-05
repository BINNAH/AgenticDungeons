import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Encounter } from '../src/play/encounters';
import { ToolCard } from '../src/play/items';
import type { Item } from '../src/play/transcript';

it('renders combat cards with roll summaries and keeps detailed arithmetic collapsed', () => {
    const item: Extract<Item, { kind: 'tool' }> = {
        kind: 'tool', key: 'attack', name: 'unit_action', args: {}, result: 'hit', isError: false, live: false, timestamp: 1,
        events: [
            { type: 'attack', attacker: 'Aria', target: 'Wolf', roll: 16, modifier: 4, total: 20, ac: 13, hit: true },
            { type: 'damage', attacker: 'Aria', target: 'Wolf', amount: 4, formula: '1d6+2', hp: 7, hp_max: 11 },
        ],
    };
    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('Combat outcomes');
    expect(html).toContain('Aria → Wolf');
    expect(html).toContain('4 damage · 20 vs AC 13');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/Actions &amp; outcomes|1d6|7\/11|Read combat outcomes aloud/);
});

it('renders a Replay battle button on the closing combat log when an encounter replay is attached', () => {
    const item: Extract<Item, { kind: 'tool' }> = {
        kind: 'tool', key: 'finish', name: 'unit_action', args: {}, result: 'won', isError: false, live: false, timestamp: 2,
        events: [{ type: 'combat_end', reason: 'victory', xp_total: 50 }],
    };
    const encounter: Encounter = {
        kind: 'encounter',
        key: 'encounter-finish',
        endToolKey: 'finish',
        items: [item],
        events: item.events,
        outcome: { type: 'combat_end', reason: 'victory', xp_total: 50 },
    };
    const html = renderToStaticMarkup(createElement(ToolCard, {
        item,
        battleAction: { kind: 'replay', encounter, onOpen: vi.fn() },
        battleControlsId: 'battle-stage',
    }));
    expect(html).toContain('Victory');
    expect(html).toContain('+50 XP');
    expect(html).toContain('Replay battle');
    expect(html).toContain('aria-label="Replay battle (victory)"');
    expect(html).toContain('aria-controls="battle-stage"');
});

it('renders a View battle button for an active live fight', () => {
    const item: Extract<Item, { kind: 'tool' }> = {
        kind: 'tool', key: 'round-1', name: 'unit_action', args: {}, result: 'hit', isError: false, live: true, timestamp: 2,
        events: [{ type: 'combat_start', round: 1 }],
    };
    const html = renderToStaticMarkup(createElement(ToolCard, {
        item,
        battleAction: { kind: 'live', onOpen: vi.fn() },
    }));
    expect(html).toContain('Combat begins');
    expect(html).toContain('View battle');
    expect(html).toContain('aria-label="View live battle"');
});
