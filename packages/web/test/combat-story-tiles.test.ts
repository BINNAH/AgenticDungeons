import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { combatOutcomes } from '@agentic-dungeons/engine/combat-outcomes';
import type { CombatEvent } from '../src/lib/types';
import { combatChronicle, combatStoryTiles } from '../src/play/combat-story-tiles';
import { ToolCard } from '../src/play/items';
import { usePlay } from '../src/store/play';
import { useAnimations } from '../src/store/animation';
import type { ToolItem } from '../src/play/story-tiles';

// SSR does not subscribe to Zustand updates. Evaluate selectors against the test state.
vi.mock('../src/store/play', async importOriginal => {
    const actual = await importOriginal<typeof import('../src/store/play')>();
    return { ...actual, usePlay: Object.assign((selector: (state: ReturnType<typeof actual.usePlay.getState>) => unknown) => selector(actual.usePlay.getState()), actual.usePlay) };
});
vi.mock('../src/store/animation', async importOriginal => {
    const actual = await importOriginal<typeof import('../src/store/animation')>();
    return { ...actual, useAnimations: Object.assign((selector: (state: ReturnType<typeof actual.useAnimations.getState>) => unknown) => selector(actual.useAnimations.getState()), actual.useAnimations) };
});

const attack: CombatEvent = { type: 'attack', attacker: 'Aria', target: 'Goblin 1', roll: 20, modifier: 5, total: 25, ac: 15, hit: true, crit: true };
const damage: CombatEvent = { type: 'damage', attacker: 'Aria', target: 'Goblin 1', amount: 12, formula: '2d6+3', hp: 0, hp_max: 7, killed: true };
const tool: ToolItem = { kind: 'tool', key: 'attack-preview', name: 'unit_action', args: { target: 'Wrong target' }, result: 'Attack resolved.', events: [attack, damage], isError: false, live: false, timestamp: 1 };
const previous = usePlay.getState();
afterEach(() => { usePlay.setState(previous); useAnimations.setState({ queue: [] }); });

it('combines an attack and its damage into one card with both confirmed identities', () => {
    const [tile] = combatStoryTiles([attack, damage]);
    expect(tile.model).toMatchObject({ category: 'Attack · Critical hit', title: 'Aria → Goblin 1',
        portrait: 'Aria', targetPortrait: 'Goblin 1', subtitle: '12 damage · 25 vs AC 15 · Slain' });
    expect(tile.details.join(' ')).toContain('2d6+3');
    expect(combatStoryTiles([attack, damage])).toHaveLength(1);
});

it('keeps misses, separate attacks and spell targets distinct without inventing damage', () => {
    const missed: CombatEvent = { ...attack, hit: false, crit: false, roll: 4, total: 9 };
    const events: CombatEvent[] = [missed, { type: 'miss', attacker: 'Aria', target: 'Goblin 1' },
        { ...attack, target: 'Goblin 2', crit: false, spell: 'Fire Bolt' },
        { ...damage, target: 'Goblin 2', spell: 'Fire Bolt' }];
    const tiles = combatStoryTiles(events);
    expect(tiles).toHaveLength(2);
    expect(tiles[0].model).toMatchObject({ category: 'Attack · Miss', subtitle: '9 vs AC 15', targetPortrait: 'Goblin 1' });
    expect(tiles[1].model).toMatchObject({ category: 'Fire Bolt · Hit', targetPortrait: 'Goblin 2' });
});

it('preserves all major outcomes and ordering, including healing, revival and defeat', () => {
    const events: CombatEvent[] = [
        { type: 'combat_start', round: 1 }, attack, damage,
        { type: 'heal', caster: 'Aria', target: 'Bram', amount: 6, formula: '1d8+3', hp: 6, hp_max: 20 },
        { type: 'dying_end', characterId: 'bram', name: 'Bram', reason: 'healed' },
        { type: 'ally_speech', characterId: 'bram', name: 'Bram', text: 'Still standing!' },
        { type: 'death_save', characterId: 'aria', name: 'Aria', roll: 1, result: 'nat_1_fail', successes: 0, failures: 3 },
        { type: 'character_died', characterId: 'aria', name: 'Aria' },
        { type: 'combat_end', reason: 'tpk' },
    ];
    const before = structuredClone(events);
    const tiles = combatStoryTiles(events);
    expect(tiles.map(tile => tile.key)).toEqual(combatOutcomes(events).map(line => line.key));
    expect(tiles[2].model).toMatchObject({ portrait: 'Aria', targetPortrait: 'Bram', subtitle: '+6 HP · 6/20 HP · Revived' });
    expect(tiles[3].model).toMatchObject({ title: 'Bram', subtitle: '“Still standing!”' });
    expect(tiles[4].model).toMatchObject({ category: 'Death save', title: 'Aria', subtitle: 'has died.', tone: 'danger' });
    expect(tiles.at(-1)?.model).toMatchObject({ title: 'Party defeated', tone: 'danger' });
    expect(events).toEqual(before);
    expect(combatStoryTiles([{ type: 'combat_end', reason: 'victory', xp_total: 101, xp_each: 50 }])[0].model.subtitle).toBe('+50 XP each');
});

it('renders both portraits, falls back for missing portraits, and retains the battle button', () => {
    usePlay.setState({ portraits: { aria: '/aria.webp', goblin: '/goblin.webp' } });
    const render = () => renderToStaticMarkup(createElement(ToolCard, { item: tool, battleAction: { kind: 'live', onOpen() {} } }));
    const html = render();
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).toContain('story-tile-pair');
    expect(html).toContain('Aria → Goblin 1');
    expect(html).not.toContain('Wrong target');
    expect(html).toContain('View live battle');
    usePlay.setState({ portraits: { aria: '/aria.webp' } });
    expect(render().match(/<img /g)).toHaveLength(1);
});

it('holds result tiles until battlefield animation finishes', () => {
    useAnimations.setState({ queue: [tool.key] });
    const html = renderToStaticMarkup(createElement(ToolCard, { item: tool }));
    expect(html).toContain('Playing on the battlefield');
    expect(html).not.toContain('Critical hit');
    expect(html).not.toContain('12 damage');
});

it('shows only one portrait for self-healing', () => {
    usePlay.setState({ portraits: { aria: '/aria.webp' } });
    const item: ToolItem = { ...tool, name: 'use_consumable', events: [{ type: 'heal', caster: 'Aria', target: 'Aria', amount: 5, formula: '2d4+2', hp: 12, hp_max: 12 }] };
    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).not.toContain('story-tile-pair');
});

it('renders complete speech as a static tile without duplicate details or a chevron', () => {
    const events: CombatEvent[] = [
        { type: 'ally_speech', characterId: 'bram', name: 'Bram', text: 'Stand firm!' },
        { type: 'text', content: 'Bram says: "Stand firm!"' },
    ];
    expect(combatStoryTiles(events)[0].details).toEqual([]);
    const html = renderToStaticMarkup(createElement(ToolCard, { item: { ...tool, events } }));
    expect(html.match(/Stand firm!/g)).toHaveLength(1);
    expect(html).not.toContain('<button');
    expect(html).not.toContain('story-tile-chevron');
    expect(html).not.toContain('aria-expanded');
});

it('keeps fully summarized text actions static but retains additional consequences', () => {
    const dodge = 'Aria takes the Dodge action. Attacks against Aria have disadvantage until next turn.';
    expect(combatStoryTiles([{ type: 'text', content: dodge }])[0].details).toEqual([]);
    expect(combatStoryTiles([{ type: 'text', content: `${dodge} Aria is no longer poisoned.` }])[0].details).toHaveLength(1);
    expect(combatStoryTiles([{ type: 'text', content: 'Aria holds their action.' }])[0].details).toEqual([]);
});

it('builds a unified chronicle lifting start/end out of rows and merging ally battle cries onto their immediate strike', () => {
    const events: CombatEvent[] = [
        { type: 'combat_start', round: 1 },
        { type: 'ally_speech', characterId: 'rk', name: 'RogueKid', text: 'Time to dance!' },
        { type: 'attack', attacker: 'RogueKid', target: 'Goblin', roll: 10, modifier: 5, total: 15, ac: 15, hit: true },
        { type: 'damage', attacker: 'RogueKid', target: 'Goblin', amount: 12, formula: '1d8+4', hp: 0, hp_max: 7, killed: true },
        { type: 'combat_end', reason: 'victory', xp_total: 40, xp_each: 10 },
    ];
    const chronicle = combatChronicle(events);
    expect(chronicle.headerLabel).toBe('Combat begins · Round 1');
    expect(chronicle.rows).toHaveLength(1);
    expect(chronicle.rows[0]).toMatchObject({
        title: 'RogueKid → Goblin',
        badge: 'Slain',
        subtitle: '12 damage · 15 vs AC 15',
        quote: 'Time to dance!',
    });
    expect(chronicle.ending).toMatchObject({
        reason: 'victory',
        title: 'Victory',
        subtitle: '+10 XP each',
    });
    expect(chronicle.ending?.details).toHaveLength(1);
});

it('keeps ally speech standalone when followed by a different actor and tracks round numbers', () => {
    const events: CombatEvent[] = [
        { type: 'round', number: 2 },
        { type: 'ally_speech', characterId: 'bram', name: 'Bram', text: 'Watch your left!' },
        attack,
        damage,
    ];
    const chronicle = combatChronicle(events);
    expect(chronicle.headerLabel).toBe('Combat · Round 2');
    expect(chronicle.rows).toHaveLength(2);
    expect(chronicle.rows[0]).toMatchObject({ kind: 'speech', title: 'Bram', quote: 'Watch your left!' });
    expect(chronicle.rows[1]).toMatchObject({ kind: 'action', title: 'Aria → Goblin 1', badge: 'Crit · Slain' });
    expect(chronicle.rows[1].quote).toBeUndefined();
});

it('embeds opening artwork as the unified card banner without a duplicate header bar', () => {
    usePlay.setState({
        combatPictures: {
            'skirmish-1': {
                toolCallId: 'skirmish-1',
                eventIndex: 0,
                kind: 'opening',
                caption: 'The encounter begins',
                status: 'ready',
                url: '/api/combat/opening.png',
            },
        },
    });
    const events: CombatEvent[] = [
        { type: 'combat_start', round: 1 },
        attack,
        damage,
        { type: 'combat_end', reason: 'victory', xp_each: 10 },
    ];
    const html = renderToStaticMarkup(createElement(ToolCard, {
        item: { ...tool, key: 'skirmish-1', events },
        battleAction: {
            kind: 'replay',
            encounter: { kind: 'encounter', key: 'e1', endToolKey: 'skirmish-1', items: [], events, outcome: { type: 'combat_end', reason: 'victory', xp_each: 10 } },
            onOpen() {},
        },
    }));
    expect(html).toContain('combat-chronicle');
    expect(html).toContain('combat-chronicle-banner');
    expect(html).toContain('The encounter begins');
    expect(html).toContain('Combat begins · Round 1');
    expect(html).not.toContain('combat-chronicle-header');
    expect(html).toContain('Victory');
    expect(html).toContain('Replay battle');
});

it('embeds highlight artwork at the bottom of the unified card after settlement and hides it while animating', () => {
    usePlay.setState({
        combatPictures: {
            [tool.key]: {
                toolCallId: tool.key,
                eventIndex: 1,
                kind: 'finisher',
                caption: 'Aria defeats Goblin 1',
                status: 'ready',
                url: '/api/combat/finisher.png',
            },
        },
    });
    const settled = renderToStaticMarkup(createElement(ToolCard, { item: tool }));
    expect(settled).toContain('combat-chronicle-banner is-bottom');
    expect(settled).toContain('Aria defeats Goblin 1');
    useAnimations.setState({ queue: [tool.key] });
    const live = renderToStaticMarkup(createElement(ToolCard, { item: tool }));
    expect(live).not.toContain('Aria defeats Goblin 1');
});
