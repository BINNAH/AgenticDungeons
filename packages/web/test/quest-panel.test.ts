import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState, QuestEntry } from '../src/lib/types';

const state = vi.hoisted(() => ({
    gameState: null as GameState | null,
}));

const selectors = vi.hoisted(() => [] as Array<(value: typeof state) => unknown>);

vi.mock('../src/store/play', () => ({
    usePlay: (selector: (value: typeof state) => unknown) => {
        selectors.push(selector);
        return selector(state);
    },
}));

import { QuestPanel } from '../src/play/QuestPanel';

beforeEach(() => {
    selectors.length = 0;
    state.gameState = { combat: null, enemies: [], quests: [] };
});

describe('QuestPanel', () => {
    it('shows a helpful empty state before any quests are accepted', () => {
        const html = renderToStaticMarkup(createElement(QuestPanel));
        expect(html).toContain('Active Quests');
        expect(html).toContain('No active quests yet');
        expect(html).not.toContain('Completed &amp; Past');
    });

    it('keeps its store selector referentially stable when quests are undefined', () => {
        state.gameState = { combat: null, enemies: [] };
        const html = renderToStaticMarkup(createElement(QuestPanel));
        expect(html).toContain('No active quests yet');
        expect(selectors.length).toBeGreaterThan(0);
        for (const selector of selectors) {
            expect(Object.is(selector(state), selector(state))).toBe(true);
            state.gameState = null;
            expect(Object.is(selector(state), selector(state))).toBe(true);
        }
    });

    it('renders active quests with objective progress and tucks finished quests behind a collapsed toggle', () => {
        const quests: QuestEntry[] = [
            {
                id: 'clear_the_cave',
                name: 'Clear the Goblin Cave',
                description: 'Drive the goblins out of the cave northeast of Millhaven.',
                status: 'active',
                giver: 'Elder Maren',
                objectives: [
                    { id: 'reach_cave', description: 'Find the goblin cave', done: true },
                    { id: 'clear_den', description: 'Handle the wolves', done: true, note: 'Calmed with Animal Handling' },
                    { id: 'return_to_maren', description: 'Return to Elder Maren', done: false },
                ],
                rewards: { gold: 50, xp: 50, description: '50gp from Elder Maren' },
                acceptedAt: 100,
                updatedAt: 200,
            },
            {
                id: 'lost_cart',
                name: 'Find the Lost Cart',
                description: 'Locate the merchant wagon.',
                status: 'completed',
                giver: 'Brin the Smith',
                objectives: [{ id: 'find', description: 'Find the cart', done: true }],
                outcome: 'Returned the supplies safely.',
                acceptedAt: 50,
                updatedAt: 90,
                completedAt: 90,
            },
            {
                id: 'betrayal',
                name: 'Guard the Mill',
                description: 'Protect the old mill.',
                status: 'failed',
                objectives: [],
                outcome: 'The mill burned down.',
                acceptedAt: 60,
                updatedAt: 80,
                completedAt: 80,
            },
        ];
        state.gameState = { combat: null, enemies: [], quests };

        const html = renderToStaticMarkup(createElement(QuestPanel));
        expect(html).toContain('Active Quests (1)');
        expect(html).toContain('Clear the Goblin Cave');
        expect(html).toContain('From Elder Maren');
        expect(html).toContain('2/3');
        expect(html).toContain('Find the goblin cave');
        expect(html).toContain('Calmed with Animal Handling');
        expect(html).toContain('Return to Elder Maren');
        expect(html).toContain('Reward: 50gp · 50 XP');

        // Completed/failed quests are tucked away by default behind the collapsed archive button
        expect(html).toContain('Completed &amp; Past (2)');
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain('Find the Lost Cart');
        expect(html).not.toContain('Guard the Mill');
    });
});
