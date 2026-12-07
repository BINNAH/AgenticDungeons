import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { applyBattleEvents, battleBeats, emptyBattle, prepareBattle } from '../src/components/combat/battle';
import { combatLogRows } from '../src/components/combat/combat-log';
import { TacticalGridBoard } from '../src/components/combat/TacticalGridBoard';
import type { CombatEvent } from '../src/lib/types';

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
});
