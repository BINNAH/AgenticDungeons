import type { RecordedThrow } from '../lib/types';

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
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const FLICK_WINDOW_MS = 110;
const MIN_SEGMENT_MS = 24;
const MIN_POWER = .08;

/** Small deterministic PRNG (Mulberry32) so replays reproduce the same physics tumble. */
export function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function randomThrowSeed(random = Math.random): number {
    return Math.floor(random() * 0x100000000) >>> 0;
}

function hashIdentity(identity: string): number {
    let hash = 2166136261;
    for (const char of identity) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    return hash;
}

function normalizeGesture(gesture: ThrowGesture): ThrowGesture {
    const length = Math.hypot(gesture.direction.x, gesture.direction.y);
    const dirX = length > 1e-6 ? gesture.direction.x / length : 1;
    const dirY = length > 1e-6 ? gesture.direction.y / length : 0;
    return {
        origin: { x: round4(clamp(gesture.origin.x, 0, 1)), y: round4(clamp(gesture.origin.y, 0, 1)) },
        direction: { x: round4(dirX), y: round4(dirY) },
        power: round4(clamp(gesture.power, 0, 1)),
        spin: round4(clamp(gesture.spin, -1, 1)),
    };
}

/** Package a player's flick (or button-click toss) with a deterministic seed for replay. */
export function createRecordedThrow(gesture?: ThrowGesture, random = Math.random): RecordedThrow {
    return {
        seed: randomThrowSeed(random),
        ...(gesture ? { gesture: normalizeGesture(gesture) } : {}),
    };
}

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

/** Automatic throw packaged with a deterministic seed so replays reproduce it. */
export function createAutomaticThrow(random = Math.random): RecordedThrow {
    const { gesture, durationScale } = automaticThrow(random);
    return {
        gesture: normalizeGesture(gesture),
        durationScale: round4(durationScale),
        seed: randomThrowSeed(random),
    };
}

/** Stable fallback for older saved rolls that predate stored throw metadata. */
export function fallbackRecordedThrow(identity: string): RecordedThrow {
    return createAutomaticThrow(seededRandom(hashIdentity(identity)));
}

/** Validate a stored throw from transcript history or live server messages. */
export function parseRecordedThrow(value: unknown): RecordedThrow | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const raw = value as Record<string, unknown>;
    if (!finite(raw.seed)) return undefined;
    const seed = Math.floor(raw.seed) >>> 0;
    let gesture: ThrowGesture | undefined;
    if (raw.gesture && typeof raw.gesture === 'object') {
        const g = raw.gesture as Record<string, unknown>;
        const origin = g.origin as Record<string, unknown> | undefined;
        const direction = g.direction as Record<string, unknown> | undefined;
        if (origin && typeof origin === 'object' && direction && typeof direction === 'object'
            && finite(origin.x) && finite(origin.y) && finite(direction.x) && finite(direction.y)
            && finite(g.power) && finite(g.spin) && Math.hypot(direction.x, direction.y) > 1e-6) {
            gesture = normalizeGesture({
                origin: { x: origin.x, y: origin.y },
                direction: { x: direction.x, y: direction.y },
                power: g.power,
                spin: g.spin,
            });
        }
    }
    const durationScale = finite(raw.durationScale) ? round4(clamp(raw.durationScale, .55, 1)) : undefined;
    return {
        seed,
        ...(gesture ? { gesture } : {}),
        ...(durationScale !== undefined ? { durationScale } : {}),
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
