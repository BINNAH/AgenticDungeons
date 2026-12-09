import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { CampaignPortrait, GameState, PartyMember, PlayerInfo } from '../src/lib/types';

const state = vi.hoisted(() => ({
    party: [] as PartyMember[],
    players: [] as PlayerInfo[],
    portraits: {} as Record<string, string>,
    pictures: {} as Record<string, string>,
    campaignPortraits: [] as CampaignPortrait[],
    gameState: null as GameState | null,
    playerRoll: null,
    publicVote: null,
    combatPictures: {} as Record<string, unknown>,
}));

vi.mock('../src/store/play', () => ({
    usePlay: (selector: (value: typeof state) => unknown) => selector(state),
    myCharacterIds: () => [],
}));

import { formatChallengeRating, parseEnemiesAppear } from '../src/play/EnemiesAppearCard';
import { ToolCard } from '../src/play/items';
import { isStoryTile, type ToolItem } from '../src/play/story-tiles';

function toolItem(name: string, result: string | null, isError = false, args: unknown = {}): ToolItem {
    return { kind: 'tool', key: `${name}-1`, name, result, args, isError, events: [], live: false, timestamp: 1 };
}

beforeEach(() => {
    state.party = [];
    state.players = [];
    state.portraits = {};
    state.pictures = {};
    state.campaignPortraits = [];
    state.gameState = null;
});

it('formats fractional and integer challenge ratings cleanly', () => {
    expect(formatChallengeRating('0.125')).toBe('⅛');
    expect(formatChallengeRating('0.25')).toBe('¼');
    expect(formatChallengeRating('0.5')).toBe('½');
    expect(formatChallengeRating('1/4')).toBe('¼');
    expect(formatChallengeRating('2')).toBe('2');
});

it('parses confirmed spawn_enemies and load_encounter results', () => {
    const twoWolves = parseEnemiesAppear('spawn_enemies', [
        '**Added 2 enemies. 2 enemies now in the scene:**',
        '- Wolf 1: HP 11, AC 13, CR 0.25',
        '- Wolf 2: HP 11, AC 13, CR 0.25',
    ].join('\n'));
    expect(twoWolves).toEqual({
        kind: 'spawn',
        eyebrow: 'Enemies appear',
        summary: '2 enemies entered the scene',
        badge: '2 in scene',
        enemies: [
            { name: 'Wolf 1', hp: 11, hpMax: 11, ac: 13, cr: '0.25' },
            { name: 'Wolf 2', hp: 11, hpMax: 11, ac: 13, cr: '0.25' },
        ],
    });

    const reinforcements = parseEnemiesAppear('spawn_enemies', [
        '**Added 1 enemy. 3 enemies now in the scene:**',
        '- Goblin 1: HP 7, AC 15, CR 0.25',
        '- Wolf 1: HP 11, AC 13, CR 0.25',
        '- Wolf 2: HP 11, AC 13, CR 0.25',
    ].join('\n'));
    expect(reinforcements).toMatchObject({
        summary: 'Added 1 more',
        badge: '3 in scene',
    });
    expect(reinforcements?.enemies).toHaveLength(3);

    const encounter = parseEnemiesAppear('load_encounter', [
        '**Encounter loaded: Goblin Ambush**',
        '',
        'Two goblins crouch behind an overturned cart.',
        '',
        '**Enemies:**',
        '- Goblin 1: HP 7, AC 15, CR 0.25',
        '- Goblin 2: HP 7, AC 15, CR 0.25',
    ].join('\n'));
    expect(encounter).toEqual({
        kind: 'encounter',
        eyebrow: 'Encounter',
        summary: 'Goblin Ambush',
        badge: '2 hostiles',
        description: 'Two goblins crouch behind an overturned cart.',
        enemies: [
            { name: 'Goblin 1', hp: 7, hpMax: 7, ac: 15, cr: '0.25' },
            { name: 'Goblin 2', hp: 7, hpMax: 7, ac: 15, cr: '0.25' },
        ],
    });
});

it('returns null for refusals, encounter lists, or unrecognized output', () => {
    for (const [tool, result] of [
        ['spawn_enemies', "Can't spawn enemies while combat is active."],
        ['spawn_enemies', 'No enemies added; everyone already present is unchanged.\nUnknown statblock names: "Dragonling".'],
        ['load_encounter', 'Available encounters:\n- **goblin_ambush**: Goblin Ambush — Goblin, Goblin'],
        ['load_encounter', 'Unknown encounter "nope". Available: goblin_ambush'],
    ]) {
        expect(parseEnemiesAppear(tool, result)).toBeNull();
    }
});

it('renders both numbered wolf portraits when two wolves share the same portrait URL', () => {
    state.portraits = { wolf: '/portraits/wolf.png' };
    const item = toolItem('spawn_enemies', [
        '**Added 2 enemies. 2 enemies now in the scene:**',
        '- Wolf 1: HP 11, AC 13, CR 0.25',
        '- Wolf 2: HP 11, AC 13, CR 0.25',
    ].join('\n'));
    expect(isStoryTile(item)).toBe(false);

    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('enemies-appear-card');
    expect(html).toContain('count-2');
    expect(html).toContain('Enemies appear');
    expect(html).toContain('2 in scene');
    expect(html).toContain('Wolf 1');
    expect(html).toContain('Wolf 2');
    expect(html).toContain('HP 11 · AC 13');
    expect(html).toContain('CR ¼');
    expect(html.match(/src="\/portraits\/wolf\.png"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="View Wolf 1&#x27;s portrait"');
    expect(html).toContain('aria-label="View Wolf 2&#x27;s portrait"');
});

it('renders fallback cards for enemies without portraits alongside portrait cards', () => {
    state.portraits = { wolf: '/portraits/wolf.png' };
    const item = toolItem('spawn_enemies', [
        '**Added 3 enemies. 3 enemies now in the scene:**',
        '- Wolf 1: HP 11, AC 13, CR 0.25',
        '- Wolf 2: HP 11, AC 13, CR 0.25',
        '- Goblin Boss: HP 21, AC 17, CR 1',
    ].join('\n'));

    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('count-3');
    expect(html).toContain('Goblin Boss');
    expect(html).toContain('HP 21 · AC 17');
    expect(html).toContain('CR 1');
    expect(html).toContain('enemies-appear-fallback');
    expect(html.match(/src="\/portraits\/wolf\.png"/g)).toHaveLength(2);
});

it('renders load_encounter with its encounter description and enemy showcase', () => {
    state.portraits = { goblin: '/portraits/goblin.png' };
    const item = toolItem('load_encounter', [
        '**Encounter loaded: Goblin Ambush**',
        '',
        'Arrows glint from the brush along the road.',
        '',
        '**Enemies:**',
        '- Goblin 1: HP 7, AC 15, CR 0.25',
        '- Goblin 2: HP 7, AC 15, CR 0.25',
    ].join('\n'));

    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('enemies-appear-card');
    expect(html).toContain('Goblin Ambush');
    expect(html).toContain('Arrows glint from the brush along the road.');
    expect(html).toContain('2 hostiles');
    expect(html).toContain('Goblin 1');
    expect(html).toContain('Goblin 2');
    expect(html.match(/src="\/portraits\/goblin\.png"/g)).toHaveLength(2);
});

it('falls back to GenericTool for refused or errored encounter tools', () => {
    const refused = renderToStaticMarkup(createElement(ToolCard, {
        item: toolItem('spawn_enemies', "Can't spawn enemies while combat is active."),
    }));
    expect(refused).not.toContain('enemies-appear-card');
    expect(refused).toContain('border-amber-500/25');

    const failed = renderToStaticMarkup(createElement(ToolCard, {
        item: toolItem('spawn_enemies', 'Unexpected error.', true),
    }));
    expect(failed).not.toContain('enemies-appear-card');
    expect(failed).toContain('border-red-500/25');
});

it('shows every individual enemy portrait on move_to travel cards too', () => {
    state.portraits = { wolf: '/portraits/wolf.png' };
    const item = toolItem('move_to', [
        '## Kennel Cavern',
        '',
        'Heavy chains rattle in the gloom.',
        '',
        '**Enemies appeared:**',
        '- Wolf 1: HP 11, AC 13, CR 0.25',
        '- Wolf 2: HP 11, AC 13, CR 0.25',
    ].join('\n'));

    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('Kennel Cavern');
    expect(html).toContain('Wolf 1');
    expect(html).toContain('Wolf 2');
    expect(html.match(/src="\/portraits\/wolf\.png"/g)).toHaveLength(2);
});
