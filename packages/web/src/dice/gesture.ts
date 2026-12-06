/** Local presentation input. It never supplies or changes the result of a roll. */
export interface ThrowGesture {
    origin: { x: number; y: number };
    direction: { x: number; y: number };
    power: number;
    spin: number;
}
export interface PointerSample { x: number; y: number; time: number }
export interface ThrowBounds { left: number; top: number; width: number; height: number }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const FLICK_WINDOW_MS = 110;
const MIN_SEGMENT_MS = 24;
const MIN_POWER = .08;

/** Presentation only: brisk automatic throws from varying sides of the table. */
export function automaticThrow(random = Math.random): { gesture: ThrowGesture; durationScale: number } {
    const angle = random() * Math.PI * 2;
    const direction = { x: Math.cos(angle), y: Math.sin(angle) };
    const slow = random() ** 2; // Most throws land near the fast end of the range.
    return {
        gesture: {
            origin: { x: .5 - direction.x * .35, y: .5 - direction.y * .35 },
            direction,
            power: .55 + .45 * (1 - slow),
            spin: random() * 2 - 1,
        },
        durationScale: .55 + .45 * slow,
    };
}

/** Measure the peak recent flick right before release; slow drops and taps cancel. */
export function readThrow(start: PointerSample, samples: PointerSample[], bounds: ThrowBounds): ThrowGesture | undefined {
    const end = samples.at(-1);
    if (!end || bounds.width <= 0 || bounds.height <= 0) return;
    const recent = samples.filter(point => point.time >= end.time - FLICK_WINDOW_MS);
    if (recent.length < 2) return;

    // Anchor the final travel direction on the latest meaningful motion so a shake
    // followed by a flick throws in the final direction, not an earlier opposite stroke.
    let finalDx = 0, finalDy = 0, finalDist = 0;
    for (let i = recent.length - 2; i >= 0; i--) {
        const dx = end.x - recent[i].x, dy = end.y - recent[i].y;
        const dist = Math.hypot(dx, dy);
        if (dist >= 6) { finalDx = dx; finalDy = dy; finalDist = dist; break; }
    }
    if (!finalDist) return;
    const finalDir = { x: finalDx / finalDist, y: finalDy / finalDist };

    const scale = Math.max(120, Math.min(bounds.width, bounds.height));
    const minDistance = Math.max(10, scale * .05);
    let best: { speed: number; dirX: number; dirY: number } | undefined;
    const consider = (a: PointerSample, b: PointerSample) => {
        const dx = b.x - a.x, dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minDistance) return;
        const dirX = dx / dist, dirY = dy / dist;
        if (dirX * finalDir.x + dirY * finalDir.y <= .35) return;
        const speed = dist / Math.max(16, b.time - a.time);
        if (!best || speed > best.speed) best = { speed, dirX, dirY };
    };

    consider(recent[0], end);
    for (let i = 0; i < recent.length - 1; i++) {
        let j = i + 1;
        while (j < recent.length - 1 && recent[j].time - recent[i].time < MIN_SEGMENT_MS) j++;
        consider(recent[i], recent[j]);
    }
    if (!best) return;

    const power = clamp(best.speed * 240 / scale / 2.4, 0, 1);
    if (power < MIN_POWER) return;

    const direction = { x: best.dirX, y: best.dirY };
    const curveStart = samples.length > 2 ? samples[0] : (end.time - start.time <= 300 ? start : samples[0]);
    const cdx = end.x - curveStart.x, cdy = end.y - curveStart.y;
    const cdist = Math.hypot(cdx, cdy);
    return {
        origin: { x: clamp((end.x - bounds.left) / bounds.width, 0, 1), y: clamp((end.y - bounds.top) / bounds.height, 0, 1) },
        direction,
        power,
        spin: cdist > 1 ? clamp((cdx * direction.y - cdy * direction.x) / cdist, -1, 1) : 0,
    };
}
