import { expect, it } from 'vitest';
import { automaticThrow, createRecordedThrow, fallbackRecordedThrow, parseRecordedThrow, readThrow, seededRandom, type PointerSample } from '../src/dice/gesture';
import { simulateThrow } from '../src/dice/physics';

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

it('ignores taps, gentle drops, and small finger adjustments', () => {
    const start = point(110, 120, 0);
    expect(readThrow(start, [start, point(114, 125, 50)], bounds)).toBeUndefined();
    expect(readThrow(start, [start], { ...bounds, width: 0 })).toBeUndefined();
    // Dragging and pausing before releasing drops back to rest instead of rolling.
    expect(readThrow(start, [point(230, 120, 2000), point(230, 120, 2500)], bounds)).toBeUndefined();
    // Moving very slowly without a flick also drops back to rest.
    expect(readThrow(start, [point(200, 120, 2000), point(214, 120, 2100)], bounds)).toBeUndefined();
});

it('uses the peak recent flick direction and speed from the release point, independent of time spent holding', () => {
    const start = point(110, 120, 0);
    const fast = readThrow(start, [point(110, 120, 2000), point(230, 120, 2050)], bounds)!;
    const slow = readThrow(start, [point(218, 120, 2000), point(230, 120, 2050)], bounds)!;
    expect(fast.direction).toEqual({ x: 1, y: 0 });
    expect(fast.power).toBe(1);
    expect(slow.power).toBeCloseTo(.1);
    // Origin matches where the player released the grabbed dice, not where they picked them up.
    expect(fast.origin).toEqual({ x: 220 / 600, y: 100 / 240 });
    const reverse = readThrow(start, [point(230, 120, 2000), point(170, 120, 2050)], bounds)!;
    expect(reverse.direction.x).toBe(-1);
    // A brief slowdown right as the button lifts still keeps peak flick velocity.
    const liftOff = readThrow(start, [
        point(110, 120, 2000),
        point(230, 120, 2040),
        point(234, 120, 2070),
        point(234, 120, 2085),
    ], bounds)!;
    expect(liftOff.direction).toEqual({ x: 1, y: 0 });
    expect(liftOff.power).toBe(1);
    // Shaking back and forth and flicking back past the start point throws in the final direction.
    const shakeThenFlick = readThrow(point(200, 120, 0), [
        point(200, 120, 1000),
        point(290, 120, 1030),
        point(205, 120, 1070),
    ], bounds)!;
    expect(shakeThenFlick.direction.x).toBe(-1);
    expect(shakeThenFlick.power).toBeGreaterThan(.5);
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

it('replays the exact same physics trajectory when given a stored gesture and seed', () => {
    const gesture = { origin: { x: 0.22, y: 0.78 }, direction: { x: 0.8, y: -0.6 }, power: 0.85, spin: 0.35 };
    const recorded = createRecordedThrow(gesture, () => 0.42);
    const first = simulateThrow([14], 12, seededRandom(recorded.seed), recorded.gesture, [20]);
    const replay = simulateThrow([14], 12, seededRandom(recorded.seed), recorded.gesture, [20]);
    expect(replay.frames.length).toBe(first.frames.length);
    expect(replay.frames[0].positions[0].toArray()).toEqual(first.frames[0].positions[0].toArray());
    expect(replay.frames.at(-1)!.positions[0].toArray()).toEqual(first.frames.at(-1)!.positions[0].toArray());
    expect(replay.frames.at(-1)!.rotations[0].toArray()).toEqual(first.frames.at(-1)!.rotations[0].toArray());
    expect(replay.orientations[0].toArray()).toEqual(first.orientations[0].toArray());
    expect(parseRecordedThrow(recorded)).toEqual(recorded);
    expect(fallbackRecordedThrow('tool-old')).toEqual(fallbackRecordedThrow('tool-old'));
});
