import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { applyBattleEvents, battleBeats, emptyBattle, prepareBattle } from '../src/components/combat/battle';
import { combatLogRows } from '../src/components/combat/combat-log';
import { TacticalGridBoard } from '../src/components/combat/TacticalGridBoard';
import { cleanSubtitleText, extractGridFloatingChat, matchFighterName } from '../src/components/combat/grid-chat';
import {
    applyPinchStep, coverGridDimensions, fitGridDimensions, INITIAL_VIEWPORT, MAX_GRID_ZOOM, MIN_GRID_ZOOM, panBy, zoomAtPoint,
} from '../src/components/combat/grid-viewport';
import type { CombatEvent } from '../src/lib/types';
import type { Item } from '../src/play/transcript';

const SAMPLE_EVENTS: CombatEvent[] = [
    { type: 'combat_start', round: 1 },
    {
        type: 'grid_init',
        width: 15,
        height: 10,
        theme: 'village',
        background: 'goblin-cave/millhaven-grid.jpg',
        rows: [
            '####.####..~~##',
            '####.####..~~##',
            '####.#F##..~~##',
            '.......OO..~~##',
            '......O....==..',
            '...........==..',
            '.T.O.....T.~~..',
            '.T..O....T.~~..',
            '.###...###.~~..',
            '.###...###.~~..',
        ],
        landmarks: [{ id: 'village_well', name: 'Village Well', x: 6, y: 4, w: 1, h: 1 }],
        tokens: [
            { id: 'aria', name: 'Aria', side: 'pc', x: 5, y: 5, speed: 30 },
            { id: 'brin', name: 'Brin the Smith', side: 'npc', x: 6, y: 3, speed: 30 },
        ],
    },
    {
        type: 'move',
        combatantId: 'aria',
        name: 'Aria',
        path: [{ x: 5, y: 5 }, { x: 5, y: 4 }, { x: 5, y: 3 }],
        costFt: 10,
        remainingFt: 20,
    },
    {
        type: 'aoe',
        caster: 'Aria',
        spell: 'Burning Hands',
        shape: 'cone',
        sizeFt: 15,
        origin: { x: 5, y: 3 },
        targetPoint: { x: 6, y: 3 },
        tiles: [{ x: 6, y: 3 }, { x: 7, y: 3 }],
    },
    {
        type: 'attack',
        attacker: 'Brin the Smith',
        target: 'Aria',
        opportunity: true,
        roll: 16,
        modifier: 5,
        total: 21,
        ac: 18,
        hit: true,
    },
];

describe('TacticalGridBoard & grid combat events', () => {
    it('tracks token movement across grid_init and move events and formats move/aoe/OA combat log rows', () => {
        const seeded = prepareBattle(emptyBattle(), SAMPLE_EVENTS, () => 'pc');
        expect(seeded.grid?.positions['Aria']).toMatchObject({ x: 5, y: 5 });

        const finalState = applyBattleEvents(seeded, SAMPLE_EVENTS);
        expect(finalState.grid?.positions['Aria']).toMatchObject({ x: 5, y: 3 });
        expect(finalState.grid?.movementRemaining).toBe(20);

        const beats = battleBeats(SAMPLE_EVENTS);
        expect(beats.some(b => b.move?.name === 'Aria')).toBe(true);
        expect(beats.some(b => b.aoe?.spell === 'Burning Hands')).toBe(true);

        const rows = combatLogRows(SAMPLE_EVENTS);
        expect(rows.some(r => r.action.includes('moves 10 ft to F4'))).toBe(true);
        expect(rows.some(r => r.action.includes('casts Burning Hands (15 ft cone)'))).toBe(true);
        expect(rows.some(r => r.action === 'opportunity attacks')).toBe(true);
    });

    it('renders Millhaven backdrop mode and procedural fallback mode cleanly', () => {
        const state = applyBattleEvents(emptyBattle(), SAMPLE_EVENTS);
        const withBackdrop = renderToStaticMarkup(createElement(TacticalGridBoard, {
            grid: state.grid!,
            fighters: state.fighters,
            backgroundUrl: '/api/campaigns/goblin_cave/assets/goblin-cave/millhaven-grid.jpg',
            actor: 'Aria',
            activeAoe: SAMPLE_EVENTS[3] as Extract<CombatEvent, { type: 'aoe' }>,
            portraitOf: () => null,
            isMine: name => name === 'Aria',
            renderOverhead: () => null,
            onAnchor: () => {},
        }));
        expect(withBackdrop).toContain('millhaven-grid.jpg');
        expect(withBackdrop).toContain('Village Well');
        expect(withBackdrop).toContain('Burning Hands · 15 ft cone');
        expect(withBackdrop).toContain('Move: 20/30 ft');
        expect(withBackdrop).toContain('Grid zoom controls');
        expect(withBackdrop).toContain('100%');

        const procedural = renderToStaticMarkup(createElement(TacticalGridBoard, {
            grid: { ...state.grid!, background: undefined },
            fighters: state.fighters,
            backgroundUrl: null,
            actor: 'Aria',
            portraitOf: () => null,
            isMine: () => false,
            renderOverhead: () => null,
            onAnchor: () => {},
        }));
        expect(procedural).not.toContain('tactical-grid-backdrop');
        expect(procedural).toContain('Aria');
        expect(procedural).toContain('Brin the Smith');
    });

    it('fits the full viewport, covers 100% edge-to-edge on desktop and portrait phone, and handles zoom/pan/pinch', () => {
        // Fullscreen edge-to-edge cover on 1920x1080 desktop: zero black bars on width OR height!
        const desktopCover = coverGridDimensions(1920, 1080, 15, 10);
        expect(desktopCover.boardWidth).toBeGreaterThanOrEqual(1920);
        expect(desktopCover.boardHeight).toBeGreaterThanOrEqual(1080);
        expect(desktopCover.boardWidth / desktopCover.boardHeight).toBeCloseTo(1.5, 4);

        // Fullscreen edge-to-edge cover on 390x844 portrait phone: fills 100% height & width with juicy ~84px cells!
        const phoneCover = coverGridDimensions(390, 844, 15, 10);
        expect(phoneCover.boardWidth).toBeGreaterThanOrEqual(390);
        expect(phoneCover.boardHeight).toBeGreaterThanOrEqual(844);
        expect(phoneCover.cellPx).toBeCloseTo(84.4, 1);
        expect(phoneCover.minScale).toBeLessThan(0.35); // Can pinch all the way out to Fit All!

        // Large desktop contained fit also scales past the old 760px cap
        const fit = fitGridDimensions(1400, 900, 15, 10);
        expect(fit.boardWidth).toBeGreaterThan(1100);
        expect(fit.boardWidth / fit.boardHeight).toBeCloseTo(1.5, 4);
        expect(fit.cellPx).toBeCloseTo(fit.boardWidth / 15, 4);

        const bounds = {
            viewportWidth: 1000,
            viewportHeight: 700,
            contentWidth: 900,
            contentHeight: 600,
        };

        // Cursor-anchored wheel zoom keeps the focal point fixed
        const zoomed = zoomAtPoint(INITIAL_VIEWPORT, 2, 120, -80, bounds);
        expect(zoomed.scale).toBe(2);
        expect(zoomed.x).toBeCloseTo(-120, 4);
        expect(zoomed.y).toBeCloseTo(80, 4);

        // Clamp min and max zoom bounds
        expect(zoomAtPoint(INITIAL_VIEWPORT, 99, 0, 0, bounds).scale).toBe(MAX_GRID_ZOOM);
        expect(zoomAtPoint(INITIAL_VIEWPORT, 0.1, 0, 0, bounds).scale).toBe(MIN_GRID_ZOOM);

        // Panning moves smoothly and clamps within bounds
        const panned = panBy(zoomed, 50, -30, bounds);
        expect(panned.x).toBeCloseTo(-70, 4);
        expect(panned.y).toBeCloseTo(50, 4);

        // Two-finger pinch spreading apart doubles scale while anchoring midpoint
        const pinched = applyPinchStep(
            INITIAL_VIEWPORT,
            { x: -50, y: 0 }, { x: 50, y: 0 },
            { x: -100, y: 20 }, { x: 100, y: 20 },
            bounds,
        );
        expect(pinched.scale).toBeCloseTo(2, 4);
        expect(pinched.x).toBeCloseTo(0, 4);
        expect(pinched.y).toBeCloseTo(20, 4);
    });

    it('extracts overhead speech bubbles and ephemeral DM narration subtitles for fullscreen grid mode', () => {
        const fighters = [
            { name: 'Aria', side: 'pc' as const },
            { name: 'Brin the Smith', side: 'npc' as const },
            { name: 'Bram', side: 'ally' as const },
        ];
        expect(matchFighterName('Brin', fighters.map(f => f.name))).toBe('Brin the Smith');
        expect(cleanSubtitleText('*(hushed, tense)* **Sparks** fly from the anvil.')).toBe('Sparks fly from the anvil.');

        const transcriptItems: Item[] = [
            { kind: 'player', key: 'old', speaker: 'Aria', text: 'Pre-combat hello', portraitUrl: null, playerId: null, timestamp: 1 },
            { kind: 'player', key: 'p1', speaker: 'Aria', text: 'I duck behind the well!', portraitUrl: null, playerId: null, timestamp: 2 },
            {
                kind: 'dm',
                key: 'd1',
                text: '*(tense)* Sparks scatter from the forge.\n**Brin** [angry] *(gruff)*: "Get away from my anvil!"',
                thinking: '',
                streaming: false,
                timestamp: 3,
            },
            {
                kind: 'tool',
                key: 't1',
                name: 'unit_action',
                args: {},
                result: '',
                isError: false,
                events: [{ type: 'ally_speech', characterId: 'bram', name: 'Bram', text: 'I have your back!' }],
                live: true,
                timestamp: 4,
            },
        ];

        const { subtitle, bubbles } = extractGridFloatingChat(transcriptItems, fighters, 1);
        expect(subtitle?.text).toBe('Sparks scatter from the forge.');
        expect(bubbles.find(b => b.fighterName === 'Aria')?.text).toBe('I duck behind the well!');
        expect(bubbles.find(b => b.fighterName === 'Brin the Smith')?.text).toBe('"Get away from my anvil!"');
        expect(bubbles.find(b => b.fighterName === 'Bram')?.text).toBe('“I have your back!”');

        // Fullscreen TacticalGridBoard renders both the top DM subtitle and overhead token bubbles
        const state = applyBattleEvents(emptyBattle(), SAMPLE_EVENTS);
        const bubbleMap = Object.fromEntries(bubbles.map(b => [b.fighterName, b]));
        const html = renderToStaticMarkup(createElement(TacticalGridBoard, {
            grid: state.grid!,
            fighters: state.fighters,
            backgroundUrl: '/api/campaigns/goblin_cave/assets/goblin-cave/millhaven-grid.jpg',
            actor: 'Aria',
            fullscreen: true,
            speechBubbles: bubbleMap,
            dmSubtitle: subtitle,
            portraitOf: () => null,
            isMine: name => name === 'Aria',
            renderOverhead: () => null,
            onAnchor: () => {},
        }));
        expect(html).toContain('tactical-dm-subtitle');
        expect(html).toContain('Sparks scatter from the forge.');
        expect(html).toContain('I duck behind the well!');
        expect(html).toContain('Get away from my anvil!');
    });
});
