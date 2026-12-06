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

/** Measure the final flick, not the time spent holding the dice before moving. */
export function readThrow(start: PointerSample, samples: PointerSample[], bounds: ThrowBounds): ThrowGesture | undefined {
    const end = samples.at(-1);
    if (!end || bounds.width <= 0 || bounds.height <= 0) return;
    const dx = end.x - start.x, dy = end.y - start.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 12) return; // A tap or a small touch adjustment is not a throw.
    const recent = samples.find(point => point.time >= end.time - 100) ?? end;
    const dt = Math.max(16, end.time - recent.time);
    const vx = (end.x - recent.x) / dt, vy = (end.y - recent.y) / dt;
    const speed = Math.hypot(vx, vy);
    const direction = speed > .02 ? { x: vx / speed, y: vy / speed } : { x: dx / distance, y: dy / distance };
    return {
        origin: { x: clamp((start.x - bounds.left) / bounds.width, 0, 1), y: clamp((start.y - bounds.top) / bounds.height, 0, 1) },
        direction,
        power: clamp(speed * 240 / Math.max(120, Math.min(bounds.width, bounds.height)) / 2.4, 0, 1),
        spin: clamp((dx * direction.y - dy * direction.x) / distance, -1, 1),
    };
}
