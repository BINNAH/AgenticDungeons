import { expect, it } from 'vitest';
import { automaticThrow, readThrow, type PointerSample } from '../src/dice/gesture';

const bounds = { left: 10, top: 20, width: 600, height: 240 };
const point = (x: number, y: number, time: number): PointerSample => ({ x, y, time });

it('varies automatic throw angle and speed with bounded, inward throws biased toward faster rolls', () => {
    const throws = Array.from({ length: 100 }, (_, i) => automaticThrow(() => i / 100));
    for (const { gesture, durationScale } of throws) {
        expect(Math.hypot(gesture.direction.x, gesture.direction.y)).toBeCloseTo(1);
        expect((.5 - gesture.origin.x) * gesture.direction.x + (.5 - gesture.origin.y) * gesture.direction.y).toBeGreaterThan(0);
        expect(gesture.origin.x).toBeGreaterThanOrEqual(.15);
        expect(gesture.origin.x).toBeLessThanOrEqual(.85);
        expect(gesture.origin.y).toBeGreaterThanOrEqual(.15);
        expect(gesture.origin.y).toBeLessThanOrEqual(.85);
        expect(gesture.power).toBeGreaterThanOrEqual(.55);
        expect(gesture.power).toBeLessThanOrEqual(1);
        expect(durationScale).toBeGreaterThanOrEqual(.55);
        expect(durationScale).toBeLessThanOrEqual(1);
    }
    expect(throws.filter(toss => toss.durationScale < .775).length).toBeGreaterThan(65);
    expect(throws[0].gesture.direction.x).toBe(1);
    expect(throws[50].gesture.direction.x).toBe(-1);
});

it('ignores taps and small finger adjustments', () => {
    const start = point(110, 120, 0);
    expect(readThrow(start, [start, point(114, 125, 50)], bounds)).toBeUndefined();
    expect(readThrow(start, [start], { ...bounds, width: 0 })).toBeUndefined();
});

it('uses the final flick direction and speed, independent of time spent holding', () => {
    const start = point(110, 120, 0);
    const fast = readThrow(start, [point(110, 120, 2000), point(230, 120, 2050)], bounds)!;
    const slow = readThrow(start, [point(218, 120, 2000), point(230, 120, 2050)], bounds)!;
    expect(fast.direction).toEqual({ x: 1, y: 0 });
    expect(fast.power).toBe(1);
    expect(slow.power).toBeCloseTo(.1);
    expect(fast.origin).toEqual({ x: 1 / 6, y: 100 / 240 });
    const reverse = readThrow(start, [point(230, 120, 2000), point(170, 120, 2050)], bounds)!;
    expect(reverse.direction.x).toBe(-1);
    const paused = readThrow(start, [point(230, 120, 2000), point(230, 120, 2500)], bounds)!;
    expect(paused.power).toBe(0);
});

it('keeps off-tray releases bounded and maps diagonal and curved swipes to direction and spin', () => {
    const start = point(310, 140, 0);
    const diagonal = readThrow(start, [start, point(1510, 1340, 50)], bounds)!;
    expect(diagonal.power).toBe(1);
    expect(diagonal.direction.x).toBeCloseTo(Math.SQRT1_2);
    expect(diagonal.direction.y).toBeCloseTo(Math.SQRT1_2);
    const curved = readThrow(start, [point(410, 140, 150), point(410, 240, 200)], bounds)!;
    expect(curved.spin).toBeGreaterThan(.5);
    expect(curved.spin).toBeLessThanOrEqual(1);
});

it('scales equivalent swipes for smaller phone trays', () => {
    const desktop = readThrow(point(100, 100, 0), [point(100, 100, 0), point(160, 100, 50)], bounds)!;
    const mobile = readThrow(point(50, 50, 0), [point(50, 50, 0), point(80, 50, 50)], { left: 0, top: 0, width: 300, height: 120 })!;
    expect(mobile.power).toBeCloseTo(desktop.power);
    expect(mobile.direction).toEqual(desktop.direction);
});
