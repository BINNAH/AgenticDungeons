import type { ActionResult } from '@agentic-dungeons/engine';

/** Local presentation input for a 3D dice throw. Cosmetic only; never affects outcomes. */
export interface RecordedThrowGesture {
    origin: { x: number; y: number };
    direction: { x: number; y: number };
    power: number;
    spin: number;
}

/** Stored cosmetic throw parameters so replays reproduce the actual roll. */
export interface RecordedThrow {
    gesture?: RecordedThrowGesture;
    /** Deterministic PRNG seed for initial die orientation and button-click throws. */
    seed: number;
    /** Optional duration multiplier (0.55–1) used for automatic DM/AI throws. */
    durationScale?: number;
}

const AUTOMATIC_THROW_TOOLS = new Set(['skill_check', 'roll_dice', 'saving_throw']);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function sanitizeGesture(value: unknown): RecordedThrowGesture | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const raw = value as Record<string, unknown>;
    const origin = raw.origin as Record<string, unknown> | undefined;
    const direction = raw.direction as Record<string, unknown> | undefined;
    if (!origin || typeof origin !== 'object' || !direction || typeof direction !== 'object') return undefined;
    if (!finite(origin.x) || !finite(origin.y) || !finite(direction.x) || !finite(direction.y)) return undefined;
    if (!finite(raw.power) || !finite(raw.spin)) return undefined;
    const length = Math.hypot(direction.x, direction.y);
    if (!Number.isFinite(length) || length <= 1e-6) return undefined;
    return {
        origin: { x: round4(clamp(origin.x, 0, 1)), y: round4(clamp(origin.y, 0, 1)) },
        direction: { x: round4(direction.x / length), y: round4(direction.y / length) },
        power: round4(clamp(raw.power, 0, 1)),
        spin: round4(clamp(raw.spin, -1, 1)),
    };
}

/** Validate and clamp client-supplied throw cosmetics; drops invalid or forged fields. */
export function sanitizeRecordedThrow(value: unknown): RecordedThrow | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const raw = value as Record<string, unknown>;
    if (!finite(raw.seed)) return undefined;
    const seed = Math.floor(raw.seed) >>> 0;
    const gesture = sanitizeGesture(raw.gesture);
    const durationScale = finite(raw.durationScale) ? round4(clamp(raw.durationScale, .55, 1)) : undefined;
    return {
        seed,
        ...(gesture ? { gesture } : {}),
        ...(durationScale !== undefined ? { durationScale } : {}),
    };
}

/** Cosmetic automatic throw for DM, AI ally, or away-player rolls. Never uses the engine's dice source. */
export function automaticRecordedThrow(random = Math.random): RecordedThrow {
    const angle = random() * Math.PI * 2;
    const direction = { x: Math.cos(angle), y: Math.sin(angle) };
    const slow = random() ** 2;
    return {
        gesture: {
            origin: { x: round4(.5 - direction.x * .35), y: round4(.5 - direction.y * .35) },
            direction: { x: round4(direction.x), y: round4(direction.y) },
            power: round4(.55 + .45 * (1 - slow)),
            spin: round4(random() * 2 - 1),
        },
        durationScale: round4(.55 + .45 * slow),
        seed: Math.floor(random() * 0x100000000) >>> 0,
    };
}

/** Persist throw cosmetics in tool details so live viewers and saved replays see the actual roll. */
export function withDiceThrow(result: ActionResult, name: string, recorded?: RecordedThrow, random = Math.random): ActionResult {
    const diceThrow = recorded ?? (AUTOMATIC_THROW_TOOLS.has(name) ? automaticRecordedThrow(random) : undefined);
    if (!diceThrow) return result;
    return { ...result, details: { ...result.details, diceThrow } };
}
