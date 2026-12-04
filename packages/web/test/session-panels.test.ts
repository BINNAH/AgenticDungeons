import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArenaBackground, CombatPicture, GameState, SceneView } from '../src/lib/types';
import type { Encounter } from '../src/play/encounters';

const state = vi.hoisted(() => ({
    sessionId: 'sess-1' as string | null,
    campaignId: 'camp-1' as string | null,
    campaignName: 'The Goblin Cave',
    scene: null as SceneView | null,
    gameState: null as GameState | null,
    pictures: {} as Record<string, string>,
    portraits: {} as Record<string, string>,
    arenaBackgrounds: {} as Record<string, ArenaBackground>,
    combatPictures: {} as Record<string, CombatPicture>,
    busy: false,
    seated: true,
    say: vi.fn(),
}));

const selectors = vi.hoisted(() => [] as Array<(value: typeof state) => unknown>);

vi.mock('../src/store/play', () => ({
    usePlay: (selector: (value: typeof state) => unknown) => {
        selectors.push(selector);
        return selector(state);
    },
}));

import { BattlesPanel, summarizeEncounter } from '../src/play/BattlesPanel';
import { layoutMapNodes, MapPanel } from '../src/play/MapPanel';
import { NotesPanel } from '../src/play/NotesPanel';
import { ScenePanel } from '../src/play/ScenePanel';

const sampleScene: SceneView = {
    adventure: 'The Goblin Cave',
    location: {
        id: 'millhaven',
        name: 'Millhaven',
        type: 'town',
        description: 'Timber-framed houses cluster around a village well.',
    },
    exits: [
        { id: 'forest_trail', name: 'Forest Trail', visited: true },
        { id: 'old_mill', name: 'Old Mill', visited: false },
    ],
    npcs: [
        { id: 'elder_maren', name: 'Elder Maren', role: 'quest_giver' },
        { id: 'brin_the_smith', name: 'Brin the Smith', role: 'merchant' },
    ],
    pictures: { Millhaven: '/pics/millhaven.png' },
    map: {
        totalLocations: 5,
        locations: [
            {
                id: 'millhaven',
                name: 'Millhaven',
                visited: true,
                type: 'town',
                description: 'Timber-framed houses cluster around a village well.',
                npcs: [{ id: 'elder_maren', name: 'Elder Maren', role: 'quest_giver' }],
            },
            {
                id: 'forest_trail',
                name: 'Forest Trail',
                visited: true,
                type: 'wilderness',
                description: 'A narrow creekside path through dense trees.',
                enemyCount: 2,
            },
            {
                id: 'cave_entrance',
                name: 'Cave Entrance',
                visited: false,
                questMarkers: ['Clear the Goblin Cave'],
            },
        ],
        edges: [
            ['millhaven', 'forest_trail'],
            ['forest_trail', 'cave_entrance'],
        ],
    },
};

const sampleEncounter: Encounter = {
    kind: 'encounter',
    key: 'encounter-tool-1',
    endToolKey: 'tool-2',
    items: [
        { kind: 'tool', key: 'tool-1', name: 'start_combat', args: {}, result: '', isError: false, live: false, timestamp: 1, events: [] },
        { kind: 'tool', key: 'tool-2', name: 'attack', args: {}, result: '', isError: false, live: false, timestamp: 2, events: [] },
    ],
    events: [
        { type: 'combat_start', round: 1 },
        {
            type: 'initiative',
            entries: [
                { name: 'Aria', characterType: 'pc', roll: 15, modifier: 3, total: 18 },
                { name: 'Goblin 1', characterType: 'npc', roll: 12, modifier: 2, total: 14 },
                { name: 'Goblin 2', characterType: 'npc', roll: 8, modifier: 2, total: 10 },
            ],
        },
        {
            type: 'enemy_status',
            enemies: [
                { name: 'Goblin 1', hp: 7, hp_max: 7, ac: 15 },
                { name: 'Goblin 2', hp: 7, hp_max: 7, ac: 15 },
            ],
        },
        { type: 'attack', attacker: 'Aria', target: 'Goblin 1', roll: 20, modifier: 5, total: 25, ac: 15, hit: true, crit: true },
        { type: 'damage', attacker: 'Aria', target: 'Goblin 1', amount: 11, formula: '2d8+3', hp: 0, hp_max: 7, killed: true },
        { type: 'round', number: 2 },
        { type: 'damage', attacker: 'Aria', target: 'Goblin 2', amount: 8, formula: '1d8+3', hp: 0, hp_max: 7, killed: true },
        { type: 'combat_end', reason: 'victory', xp_total: 100, xp_each: 50, survivors: 2 },
    ],
    outcome: { type: 'combat_end', reason: 'victory', xp_total: 100, xp_each: 50, survivors: 2 },
};

beforeEach(() => {
    selectors.length = 0;
    state.scene = sampleScene;
    state.pictures = { Millhaven: '/pics/millhaven.png' };
    state.portraits = {};
    state.arenaBackgrounds = {};
    state.combatPictures = {};
    state.busy = false;
    state.seated = true;
    state.say.mockReset();
    state.gameState = {
        combat: null,
        enemies: [
            { id: 'e1', name: 'Goblin Scout', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25 },
        ],
        currentLocationId: 'millhaven',
        groundItems: {
            millhaven: [{ index: 'dagger', name: 'Rusty Dagger', type: 'weapon', quantity: 1, where: 'by the well' }],
        },
        notes: [
            { id: 1, text: 'The forge fire is banked for the night.', scene: 'millhaven' },
            { id: 2, text: 'Elder Maren promised 50gp for clearing the cave.' },
            { id: 3, text: 'Wolf tracks lead northeast.', scene: 'forest_trail' },
        ],
    };
});

describe('ScenePanel', () => {
    it('renders the current environment, NPCs, hostiles, ground items, and local notes without a party section', () => {
        const html = renderToStaticMarkup(createElement(ScenePanel, { onOpenMap: () => {}, onOpenNotes: () => {} }));
        expect(html).toContain('Millhaven');
        expect(html).toContain('Timber-framed houses cluster around a village well.');
        expect(html).toContain('Elder Maren');
        expect(html).toContain('Brin the Smith');
        expect(html).toContain('Forest Trail');
        expect(html).toContain('Old Mill');
        expect(html).toContain('Hostiles nearby');
        expect(html).toContain('Goblin Scout');
        expect(html).toContain('On the ground');
        expect(html).toContain('Rusty Dagger');
        expect(html).toContain('by the well');
        expect(html).toContain('Scene notes');
        expect(html).toContain('The forge fire is banked for the night.');
        expect(html).not.toContain('session-table-party');
        expect(html).not.toContain('At the table');
    });

    it('keeps its store selectors referentially stable', () => {
        renderToStaticMarkup(createElement(ScenePanel));
        for (const selector of selectors) {
            expect(Object.is(selector(state), selector(state))).toBe(true);
        }
    });

    it('renders subtle NPC mood badges and attitude tooltips for non-neutral dispositions', () => {
        state.scene = {
            ...sampleScene,
            npcs: [
                { id: 'elder_maren', name: 'Elder Maren', role: 'quest_giver', disposition: 'friendly', attitudeNotes: ['Returned her stolen supplies'] },
                { id: 'brin_the_smith', name: 'Brin the Smith', role: 'merchant', disposition: 'unfriendly', attitudeNotes: ['Threatened him in the square'] },
                { id: 'garrett', name: 'Old Garrett', role: 'scout', disposition: 'allied', attitudeNotes: ['Saved him from the wolves'] },
                { id: 'bandit_chief', name: 'Redbrand', role: 'guard', disposition: 'hostile', hostile: true, attitudeNotes: ['Attacked by the party'] },
                { id: 'villager', name: 'Millhand', role: 'commoner', disposition: 'neutral' },
            ],
        };
        const html = renderToStaticMarkup(createElement(ScenePanel));
        expect(html).toContain('bg-emerald-500/15');
        expect(html).toContain('bg-emerald-500/20');
        expect(html).toContain('bg-amber-500/15');
        expect(html).toContain('bg-red-500/20');
        expect(html).toContain('>friendly<');
        expect(html).toContain('>unfriendly<');
        expect(html).toContain('>allied<');
        expect(html).toContain('>hostile<');
        expect(html).not.toContain('>neutral<');
        expect(html).toContain('title="Friendly: Returned her stolen supplies"');
        expect(html).toContain('title="Unfriendly: Threatened him in the square"');
        expect(html).toContain('title="Allied: Saved him from the wolves"');
        expect(html).toContain('title="Hostile: Attacked by the party"');
    });
});

describe('MapPanel & layoutMapNodes', () => {
    it('lays out linear and branching graphs with unique positions', () => {
        const layout = layoutMapNodes(sampleScene.map!.locations, sampleScene.map!.edges);
        expect(Object.keys(layout.positions)).toEqual(['millhaven', 'forest_trail', 'cave_entrance']);
        expect(layout.positions.millhaven.depth).toBe(0);
        expect(layout.positions.forest_trail.depth).toBe(1);
        expect(layout.positions.cave_entrance.depth).toBe(2);
        expect(layout.positions.millhaven.y).toBeLessThan(layout.positions.forest_trail.y);
        expect(layout.positions.forest_trail.y).toBeLessThan(layout.positions.cave_entrance.y);

        const branching = layoutMapNodes(
            [
                { id: 'a', name: 'A', visited: true },
                { id: 'b', name: 'B', visited: true },
                { id: 'c', name: 'C', visited: false },
            ],
            [['a', 'b'], ['a', 'c']],
        );
        expect(branching.positions.b.y).toBe(branching.positions.c.y);
        expect(branching.positions.b.x).toBeLessThan(branching.positions.c.x);
    });

    it('renders the interactive fog-of-war map with exploration progress and current location details', () => {
        const html = renderToStaticMarkup(createElement(MapPanel));
        expect(html).toContain('2/5 explored');
        expect(html).toContain('Millhaven');
        expect(html).toContain('Forest Trail');
        expect(html).toContain('Cave Entrance');
        expect(html).toContain('You are here');
        expect(html).toContain('aria-label="Map zoom controls"');
    });

    it('renders a freeform fallback when the campaign has no template map', () => {
        state.scene = null;
        const html = renderToStaticMarkup(createElement(MapPanel));
        expect(html).toContain('Freeform adventures');
        expect(html).toContain('Places illustrated (1)');
    });
});

describe('NotesPanel', () => {
    it('groups DM notes by current scene, world-wide, and other locations alongside the personal scratchpad', () => {
        const html = renderToStaticMarkup(createElement(NotesPanel));
        expect(html).toContain('Tracked by DM (3)');
        expect(html).toContain('Here · Millhaven');
        expect(html).toContain('The forge fire is banked for the night.');
        expect(html).toContain('World &amp; Ongoing');
        expect(html).toContain('Elder Maren promised 50gp for clearing the cave.');
        expect(html).toContain('Forest Trail');
        expect(html).toContain('Wolf tracks lead northeast.');
        expect(html).toContain('Your Scratchpad');
    });

    it('shows a clean empty state when no DM notes exist yet', () => {
        state.gameState = { combat: null, enemies: [] };
        const html = renderToStaticMarkup(createElement(NotesPanel));
        expect(html).toContain('No world facts recorded yet');
    });
});

describe('BattlesPanel & summarizeEncounter', () => {
    it('summarizes completed encounter foes, rounds, crits, top striker, and XP', () => {
        const summary = summarizeEncounter(sampleEncounter);
        expect(summary.title).toBe('2× Goblin');
        expect(summary.rounds).toBe(2);
        expect(summary.reason).toBe('victory');
        expect(summary.xpTotal).toBe(100);
        expect(summary.crits).toBe(1);
        expect(summary.defeatedCount).toBe(2);
        expect(summary.topDamager).toEqual({ name: 'Aria', damage: 19 });
    });

    it('renders past battles, totals, replay action, and encountered foes bestiary', () => {
        const html = renderToStaticMarkup(createElement(BattlesPanel, {
            encounters: [sampleEncounter],
            onOpenEncounter: () => {},
        }));
        expect(html).toContain('Past Battles (1)');
        expect(html).toContain('2× Goblin');
        expect(html).toContain('Victory');
        expect(html).toContain('+100 XP');
        expect(html).toContain('Top striker:');
        expect(html).toContain('Aria');
        expect(html).toContain('1 Crit');
        expect(html).toContain('Watch replay');
        expect(html).toContain('Encountered Foes (1)');
    });

    it('renders an empty state when no battles have occurred', () => {
        const html = renderToStaticMarkup(createElement(BattlesPanel, { encounters: [] }));
        expect(html).toContain('No battles yet');
    });

    it('renders a live battle card during active combat', () => {
        state.gameState = {
            enemies: [],
            combat: {
                active: true,
                round: 3,
                initiative: [],
                currentTurn: 0,
                enemies: [{ id: 'w1', name: 'Dire Wolf', hp: 14, hp_max: 22, ac: 14, attack_bonus: 5, damage: '2d6+3', cr: 1 }],
                log: [],
            },
        };
        const html = renderToStaticMarkup(createElement(BattlesPanel, {
            encounters: [],
            onOpenLiveBattle: () => {},
        }));
        expect(html).toContain('Battle in Progress');
        expect(html).toContain('Round 3');
        expect(html).toContain('Dire Wolf');
        expect(html).toContain('Watch live battle');
    });
});
