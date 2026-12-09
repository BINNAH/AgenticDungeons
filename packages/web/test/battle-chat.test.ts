import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
                location: { pathname: '/', search: '', protocol: 'http:', host: 'localhost:3500' },
                history: { pushState: () => {}, replaceState: () => {} },
            },
        });
    }
});

import { CombatEvents } from '../src/components/combat/CombatEvents';
import type { CombatEvent } from '../src/lib/types';
import {
    buildSlimHistory,
    extractBattleBubbles,
    filterSlimHistory,
    latestBattleDm,
    matchFighterName,
    revealedBattleItems,
    type BattleFighterRef,
} from '../src/play/battle-chat';
import { BattleDmRibbon, BattleHistoryDrawer } from '../src/play/BattleCinemaOverlay';
import type { Item } from '../src/play/transcript';

const fighters: BattleFighterRef[] = [
    { name: 'Lyra', side: 'pc' },
    { name: 'Bram', side: 'ally' },
    { name: 'Goblin Boss', side: 'npc' },
    { name: 'Goblin Scout 1', side: 'npc' },
    { name: 'Goblin Scout 2', side: 'npc' },
];

const sampleItems: Item[] = [
    {
        kind: 'player',
        key: 'p1',
        speaker: 'Lyra',
        text: 'I loose an arrow at the Goblin Boss!',
        portraitUrl: '/portraits/lyra.png',
        playerId: 'me',
        timestamp: 1000,
    },
    {
        kind: 'tool',
        key: 't1',
        name: 'unit_action',
        args: {},
        result: 'Hit',
        isError: false,
        live: true,
        timestamp: 1100,
        events: [
            { type: 'round', number: 2 },
            { type: 'attack', attacker: 'Lyra', target: 'Goblin Boss', roll: 14, modifier: 5, total: 19, ac: 15, hit: true, crit: false },
            { type: 'damage', attacker: 'Lyra', target: 'Goblin Boss', amount: 11, formula: '1d8+3', hp: 16, hp_max: 27, killed: false },
            { type: 'ally_speech', characterId: 'c-bram', name: 'Bram', text: 'Hold the line!' },
        ],
    },
    {
        kind: 'dm',
        key: 'dm1',
        text: 'Your arrow punches through his rusted pauldron.\n\n**Goblin Boss** *(snarling)*: "Pin the archer down!"',
        thinking: '',
        streaming: false,
        timestamp: 1200,
    },
];

describe('matchFighterName', () => {
    it('matches exact names, paired player labels, and unambiguous distinctive names', () => {
        expect(matchFighterName('Lyra', fighters)?.name).toBe('Lyra');
        expect(matchFighterName('lyra & soren', fighters)?.name).toBe('Lyra');
        expect(matchFighterName('Boss', fighters)?.name).toBe('Goblin Boss');
        // Ambiguous between Goblin Scout 1 and Goblin Scout 2 -> null
        expect(matchFighterName('Goblin Scout', fighters)).toBeNull();
    });
});

describe('extractBattleBubbles', () => {
    it('attaches player messages, OOC table chat, NPC DM dialogue, and live ally beats to matching fighters', () => {
        const revealed: Item[] = [
            ...sampleItems,
            {
                kind: 'table_chat',
                key: 'ooc-1',
                id: '1',
                playerId: 'me',
                speaker: 'Lyra',
                portraitUrl: '/portraits/lyra.png',
                text: 'Should we focus the boss?',
                timestamp: 1300,
            },
        ];

        const bubbles = extractBattleBubbles(
            revealed,
            fighters,
            name => name === 'Lyra',
            { type: 'ally_speech', characterId: 'c-bram', name: 'Bram', text: 'Stay behind my shield!' },
        );

        expect(bubbles.get('lyra')).toMatchObject({
            kind: 'ooc',
            tag: 'YOU · OOC',
            text: 'Should we focus the boss?',
        });
        expect(bubbles.get('goblin boss')).toMatchObject({
            kind: 'npc',
            tag: 'Goblin Boss',
            text: 'Pin the archer down!',
        });
        expect(bubbles.get('bram')).toMatchObject({
            kind: 'ally',
            tag: 'AI ally',
            text: 'Stay behind my shield!',
            liveBeat: true,
        });
    });
});

describe('latestBattleDm & spoiler holdback', () => {
    it('keeps DM narration crisp while on-board fighter dialogue is bubbled, and respects dice holdback', () => {
        const held = revealedBattleItems(sampleItems, [], null, [], ['t1'], 'hidden');
        expect(held.holdAt).toBe(1);
        expect(held.revealedGame.some(i => i.kind === 'dm')).toBe(false);

        const settled = revealedBattleItems(sampleItems, [], null, [], [], 'hidden');
        const ribbon = latestBattleDm({
            revealedGame: settled.revealedGame,
            fighters,
            busy: false,
            dmReveal: null,
            narrationKey: null,
            narrationSpeech: null,
            hasPlayerRoll: false,
            holdAt: settled.holdAt,
            totalItems: sampleItems.length,
            round: 2,
            turnName: 'Lyra',
            isMyTurn: true,
        });

        expect(ribbon).not.toBeNull();
        expect(ribbon!.text).toContain('Your arrow punches through his rusted pauldron.');
        expect(ribbon!.text).not.toContain('Pin the archer down!');
        expect(ribbon!.badge).toBe('Round 2 · Your turn');
    });

    it('surfaces DM thinking and error notices cleanly', () => {
        const errorItems: Item[] = [
            ...sampleItems,
            { kind: 'notice', key: 'err1', tone: 'error', text: 'Model timed out.', timestamp: 1400 },
        ];
        const ribbon = latestBattleDm({
            revealedGame: errorItems,
            fighters,
            busy: true,
            dmReveal: null,
            narrationKey: null,
            narrationSpeech: null,
            hasPlayerRoll: false,
            holdAt: -1,
            totalItems: errorItems.length,
        });
        expect(ribbon?.thinking).toBe(true);
        expect(ribbon?.notice).toEqual({ tone: 'error', text: 'Model timed out.' });
    });
});

describe('buildSlimHistory & filterSlimHistory', () => {
    it('produces slim text-only entries and filters cleanly without empty round headers', () => {
        const entries = buildSlimHistory(sampleItems, name => name === 'Bram' ? 'ally' : 'pc');
        expect(entries.some(e => e.kind === 'pc' && e.speaker === 'Lyra')).toBe(true);
        expect(entries.some(e => e.kind === 'round' && e.text === 'Round 2')).toBe(true);
        expect(entries.some(e => e.kind === 'roll' && e.pill === '11 damage')).toBe(true);
        expect(entries.some(e => e.kind === 'ally' && e.speaker === 'Bram' && e.text === 'Hold the line!')).toBe(true);
        expect(entries.some(e => e.kind === 'dm' && e.text.includes('pauldron'))).toBe(true);
        expect(entries.some(e => e.kind === 'dialogue' && e.speaker === 'Goblin Boss' && e.direction === 'snarling')).toBe(true);

        const rollsOnly = filterSlimHistory(entries, 'rolls');
        expect(rollsOnly.map(e => e.kind)).toEqual(['round', 'roll']);

        const storyOnly = filterSlimHistory(entries, 'story');
        expect(storyOnly.every(e => e.kind !== 'roll')).toBe(true);
    });
});

describe('Cinema UI rendering', () => {
    it('renders the DM subtitle ribbon and an image-free slim history drawer', () => {
        const ribbonHtml = renderToStaticMarkup(createElement(BattleDmRibbon, {
            data: {
                key: 'dm1',
                text: 'Torchlight flickers across the crypt stones.',
                streaming: false,
                thinking: false,
                holding: false,
                badge: 'Round 2 · Your turn',
            },
            historyOpen: false,
            onToggleHistory: vi.fn(),
            historyCount: 4,
        }));
        expect(ribbonHtml).toContain('Dungeon Master');
        expect(ribbonHtml).toContain('Round 2 · Your turn');
        expect(ribbonHtml).toContain('Torchlight flickers across the crypt stones.');
        expect(ribbonHtml).toContain('History (4)');

        const entries = buildSlimHistory(sampleItems, name => name === 'Bram' ? 'ally' : 'pc');
        const drawerHtml = renderToStaticMarkup(createElement(BattleHistoryDrawer, {
            open: true,
            entries,
            onClose: vi.fn(),
            onBackToStory: vi.fn(),
        }));
        expect(drawerHtml).toContain('Battle History');
        expect(drawerHtml).toContain('Chat &amp; DM');
        expect(drawerHtml).toContain('Rolls');
        expect(drawerHtml).toContain('11 damage');
        expect(drawerHtml).toContain('Full story');
        expect(drawerHtml).not.toContain('<img');
    });

    it('renders the HUD history trigger button in CombatEvents when wired', () => {
        const events: CombatEvent[] = [
            { type: 'attack', attacker: 'Lyra', target: 'Goblin Boss', roll: 14, modifier: 5, total: 19, ac: 15, hit: true, crit: false },
            { type: 'damage', attacker: 'Lyra', target: 'Goblin Boss', amount: 11, formula: '1d8+3', hp: 16, hp_max: 27, killed: false },
        ];
        const html = renderToStaticMarkup(createElement(CombatEvents, {
            events,
            cast: { portrait: () => null, side: name => name === 'Lyra' ? 'pc' : 'npc', isMine: name => name === 'Lyra' },
            animate: false,
            logOpen: false,
            onLogOpenChange: vi.fn(),
            onBack: vi.fn(),
            historyOpen: false,
            historyCount: 5,
            onHistoryToggle: vi.fn(),
        }));
        expect(html).toContain('aria-label="Battle history"');
        expect(html).toContain('>History<');
        expect(html).toContain('>5<');
    });
});
