import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BattleDiceFrame } from '../src/components/combat/BattleDiceFrame';
import { BattleDieBadge, battleDiceTiming, computeDockFlight, formatBattleRollSummary, requiredRollFor } from '../src/components/combat/BattleDiceOverlay';
import { diceBackgrounds, diceThemes } from '../src/dice/themes';
import { useSettings } from '../src/store/settings';

describe('battle dice presentation', () => {
    it('holds the final outcome for four seconds even when throws use quick playback', () => {
        const mineNormal = battleDiceTiming(true, false);
        const otherNormal = battleDiceTiming(false, false);
        expect(mineNormal.throwMs).toBeGreaterThan(otherNormal.throwMs);
        expect(mineNormal.holdMs).toBe(4000);
        expect(otherNormal.holdMs).toBe(4000);
        expect(mineNormal.dockDelayMs).toBe(mineNormal.outcomeDelayMs + mineNormal.holdMs);
        expect(otherNormal.dockDelayMs).toBe(otherNormal.outcomeDelayMs + otherNormal.holdMs);

        const mineQuick = battleDiceTiming(true, true);
        const otherQuick = battleDiceTiming(false, true);
        expect(mineQuick.throwMs).toBeLessThan(mineNormal.throwMs);
        expect(otherQuick.throwMs).toBeLessThan(otherNormal.throwMs);
        expect(mineQuick.holdMs).toBe(4000);
        expect(otherQuick.holdMs).toBe(4000);
        expect(mineQuick.dockDelayMs).toBe(mineQuick.outcomeDelayMs + mineQuick.holdMs);
        expect(otherQuick.dockDelayMs).toBe(otherQuick.outcomeDelayMs + otherQuick.holdMs);
    });

    it('computes 5e-accurate required rolls for attacks, saving throws, and death saves', () => {
        const base = { who: 'Wolf 2', label: 'Attack', values: [12], kept: 0 };
        expect(requiredRollFor({ ...base, target: 'AC 14', modifier: 4 }, 'melee')).toEqual({
            badge: 'Need 10+',
            detail: 'on d20 · AC 14 (+4)',
        });
        // Nat 1 always misses on attack rolls, so minimum required d20 is 2+.
        expect(requiredRollFor({ ...base, target: 'AC 10', modifier: 12 }, 'melee')).toEqual({
            badge: 'Need 2+',
            detail: 'on d20 · AC 10 (+12)',
        });
        // Nat 20 always hits on attack rolls.
        expect(requiredRollFor({ ...base, target: 'AC 26', modifier: 3 }, 'ranged')).toEqual({
            badge: 'Need Nat 20',
            detail: 'AC 26 (+3)',
        });
        // Saving throws pass/fail strictly by total vs DC.
        expect(requiredRollFor({ ...base, target: 'DC 13', modifier: -1 }, 'save')).toEqual({
            badge: 'Need 14+',
            detail: 'on d20 · DC 13 (−1)',
        });
        expect(requiredRollFor({ ...base, target: 'DC 8', modifier: 9 }, 'save')).toEqual({
            badge: 'Any roll',
            detail: 'DC 8 (+9)',
        });
        expect(requiredRollFor({ ...base, target: 'DC 25', modifier: 2 }, 'save')).toEqual({
            badge: 'DC 25',
            detail: 'Cannot reach (+2)',
            impossible: true,
        });
        expect(requiredRollFor({ ...base, target: undefined }, 'death_save')).toEqual({
            badge: 'Need 10+',
            detail: 'on d20 · 20 revives',
        });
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

    it('formats a clean two-level battle roll summary across reveal phases', () => {
        const miss = { who: 'Wolf 2', label: 'Attack', values: [12], kept: 0, modifier: 4, total: 16, target: 'AC 18', outcome: 'Miss', success: false };
        expect(formatBattleRollSummary(miss, 'die')).toEqual({ headline: '12', breakdown: 'd20 rolled 12' });
        expect(formatBattleRollSummary(miss, 'total')).toEqual({ headline: '16', outcome: undefined, breakdown: '12 + 4 · vs AC 18' });
        expect(formatBattleRollSummary(miss, 'outcome')).toEqual({ headline: '16', outcome: 'Miss', breakdown: '12 + 4 · vs AC 18' });

        const critAdv = { who: 'Aria', label: 'Attack', values: [4, 20], kept: 1, modifier: 5, total: 25, target: 'AC 15', outcome: 'Critical hit!', success: true };
        expect(formatBattleRollSummary(critAdv, 'outcome')).toEqual({
            headline: '25',
            outcome: 'Critical hit!',
            breakdown: 'Natural 20 · 20 (4, 20) + 5 · vs AC 15',
        });
    });

    it('marks handed-off battle dice frames as continuations to suppress the entrance animation', () => {
        const appearance = { color: 'ivory', background: 'velvet' } as const;
        const matchup = {
            actionLabel: 'Initiative',
            kind: 'save' as const,
            left: { name: 'Aria', side: 'pc' as const, portrait: null, down: false, mine: true, rolling: true },
        };
        const fresh = renderToStaticMarkup(createElement(BattleDiceFrame, { matchup, mine: true, appearance, footer: null, children: null }));
        const continued = renderToStaticMarkup(createElement(BattleDiceFrame, { matchup, mine: true, appearance, continuation: true, footer: null, children: null }));
        expect(fresh).not.toContain('is-continuation');
        expect(continued).toContain('battle-dice-card is-mine is-solo is-continuation');
    });

    it('defaults battle roll pacing to auto and still allows manual confirmation', () => {
        const previous = useSettings.getState().battleRollAdvance;
        try {
            expect(previous).toBe('auto');
            useSettings.getState().set({ battleRollAdvance: 'auto' });
            expect(useSettings.getState().battleRollAdvance).toBe('auto');
            useSettings.getState().set({ battleRollAdvance: 'confirm' });
            expect(useSettings.getState().battleRollAdvance).toBe('confirm');
        } finally {
            useSettings.getState().set({ battleRollAdvance: previous });
        }
    });
});
