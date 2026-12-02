import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BattleDieBadge, battleDiceTiming, computeDockFlight } from '../src/components/combat/BattleDiceOverlay';
import { diceBackgrounds, diceThemes } from '../src/dice/themes';

describe('battle dice presentation', () => {
    it('gives player rolls a slightly longer hero reveal while keeping other combatants brisk', () => {
        const mineNormal = battleDiceTiming(true, false);
        const otherNormal = battleDiceTiming(false, false);
        expect(mineNormal.throwMs).toBeGreaterThan(otherNormal.throwMs);
        expect(mineNormal.dockDelayMs).toBeGreaterThan(otherNormal.dockDelayMs);
        expect(otherNormal.dockDelayMs).toBeLessThan(1000);
        expect(mineNormal.dockDelayMs).toBeLessThan(1200);

        const mineQuick = battleDiceTiming(true, true);
        const otherQuick = battleDiceTiming(false, true);
        expect(mineQuick.throwMs).toBeLessThan(mineNormal.throwMs);
        expect(otherQuick.throwMs).toBeLessThan(otherNormal.throwMs);
        expect(otherQuick.dockMs).toBeLessThan(otherNormal.dockMs);
    });

    it('computes flight coordinates from the centered tray to the roller overhead slot', () => {
        const layer = { left: 100, top: 50, width: 600, height: 400 };
        const origin = { left: 250, top: 200, width: 300, height: 100 }; // center (300, 200) in layer
        const enemyOverhead = { left: 320, top: 90, width: 80, height: 40 }; // center (260, 60) in layer
        const upFlight = computeDockFlight(layer, origin, enemyOverhead);
        expect(upFlight).toMatchObject({ startX: 300, startY: 200, dx: -40, dy: -140, hasTarget: true });
        expect(upFlight.arcY).toBeLessThan(0);

        const partyOverhead = { left: 180, top: 310, width: 80, height: 40 }; // center (120, 280) in layer
        const downFlight = computeDockFlight(layer, origin, partyOverhead);
        expect(downFlight).toMatchObject({ startX: 300, startY: 200, dx: -180, dy: 80, hasTarget: true });
        expect(downFlight.arcY).toBeLessThan(upFlight.arcY);
    });

    it('clamps off-screen targets inside the viewport and handles missing targets gracefully', () => {
        const layer = { left: 0, top: 0, width: 400, height: 300 };
        const origin = { left: 100, top: 100, width: 200, height: 100 };
        const farRight = { left: 700, top: 20, width: 80, height: 40 };
        const clamped = computeDockFlight(layer, origin, farRight);
        expect(clamped.hasTarget).toBe(true);
        expect(clamped.startX + clamped.dx).toBeLessThanOrEqual(layer.width - 28);

        const missing = computeDockFlight(layer, origin, null);
        expect(missing.hasTarget).toBe(false);
        expect(missing.dx).toBe(0);
    });

    it('renders the faceted d20 overhead badge with character appearance and crit/fumble styling', () => {
        const appearance = { color: 'emerald', background: 'forest' } as const;
        const critHtml = renderToStaticMarkup(createElement(BattleDieBadge, { value: 20, total: 24, appearance, docked: true }));
        expect(critHtml).toContain('is-crit');
        expect(critHtml).toContain('is-docked');
        expect(critHtml).toContain(`--dice-body:${diceThemes.emerald.body}`);
        expect(critHtml).toContain(`--tray-rail:${diceBackgrounds.forest.rail}`);
        expect(critHtml).toContain('>20<');
        expect(critHtml).toContain('= 24');

        const fumbleHtml = renderToStaticMarkup(createElement(BattleDieBadge, { value: 1, total: 5, appearance }));
        expect(fumbleHtml).toContain('is-fumble');
        expect(fumbleHtml).toContain('>1<');
    });
});
