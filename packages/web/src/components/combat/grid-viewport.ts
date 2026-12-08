/**
 * Pure camera / viewport math for the 2D Tactical Combat Grid.
 *
 * Keeps desktop wheel-zoom (cursor-anchored), click-drag panning,
 * mobile single-finger panning, and two-finger photo-style pinch-zoom
 * deterministic, smooth, and bounded so the board can never get lost off-screen.
 */

export interface ViewportTransform {
    /** Zoom multiplier (1 = fit entire grid in viewport). */
    scale: number;
    /** Horizontal translation in CSS pixels relative to centered fit position. */
    x: number;
    /** Vertical translation in CSS pixels relative to centered fit position. */
    y: number;
}

export interface ViewportBounds {
    viewportWidth: number;
    viewportHeight: number;
    contentWidth: number;
    contentHeight: number;
}

export const MIN_GRID_ZOOM = 0.75;
export const MAX_GRID_ZOOM = 4;

export const INITIAL_VIEWPORT: ViewportTransform = { scale: 1, x: 0, y: 0 };

export function clampScale(scale: number): number {
    return Math.min(MAX_GRID_ZOOM, Math.max(MIN_GRID_ZOOM, scale));
}

/**
 * Clamp pan offsets so the user can always bring any edge of the grid to the
 * center (with generous breathing room) without losing the map off-screen.
 */
export function clampTransform(t: ViewportTransform, bounds: ViewportBounds): ViewportTransform {
    const scale = clampScale(t.scale);
    const scaledW = bounds.contentWidth * scale;
    const scaledH = bounds.contentHeight * scale;
    // Allow panning any edge up to the viewport edge plus a comfortable slack margin.
    const slackX = Math.max(48, bounds.viewportWidth * 0.2);
    const slackY = Math.max(48, bounds.viewportHeight * 0.2);
    const maxX = Math.max(0, (scaledW - bounds.viewportWidth) / 2) + (scale > 1.02 ? slackX : Math.min(24, slackX));
    const maxY = Math.max(0, (scaledH - bounds.viewportHeight) / 2) + (scale > 1.02 ? slackY : Math.min(24, slackY));

    // When zoomed out to <= 1 and barely moved, keep centered cleanly.
    if (scale <= 1 && Math.abs(t.x) < 1 && Math.abs(t.y) < 1) {
        return { scale, x: 0, y: 0 };
    }
    return {
        scale,
        x: Math.max(-maxX, Math.min(maxX, t.x)),
        y: Math.max(-maxY, Math.min(maxY, t.y)),
    };
}

/**
 * Zoom around a focal point `(focalX, focalY)` expressed relative to the viewport center.
 * Keeps the exact map point under the mouse cursor or pinch midpoint fixed on screen!
 */
export function zoomAtPoint(
    current: ViewportTransform,
    nextScaleRaw: number,
    focalX: number,
    focalY: number,
    bounds: ViewportBounds,
): ViewportTransform {
    const nextScale = clampScale(nextScaleRaw);
    if (nextScale === current.scale) return current;
    const ratio = nextScale / current.scale;
    const nextX = focalX - (focalX - current.x) * ratio;
    const nextY = focalY - (focalY - current.y) * ratio;
    return clampTransform({ scale: nextScale, x: nextX, y: nextY }, bounds);
}

/** Pan by pixel delta `(dx, dy)` and clamp within bounds. */
export function panBy(
    current: ViewportTransform,
    dx: number,
    dy: number,
    bounds: ViewportBounds,
): ViewportTransform {
    return clampTransform({ scale: current.scale, x: current.x + dx, y: current.y + dy }, bounds);
}

/**
 * Apply one frame of two-finger pinch-to-zoom + midpoint pan.
 * All coordinates are relative to viewport center.
 */
export function applyPinchStep(
    current: ViewportTransform,
    prevA: { x: number; y: number },
    prevB: { x: number; y: number },
    nextA: { x: number; y: number },
    nextB: { x: number; y: number },
    bounds: ViewportBounds,
): ViewportTransform {
    const prevDist = Math.hypot(prevB.x - prevA.x, prevB.y - prevA.y);
    const nextDist = Math.hypot(nextB.x - nextA.x, nextB.y - nextA.y);
    const prevMidX = (prevA.x + prevB.x) / 2;
    const prevMidY = (prevA.y + prevB.y) / 2;
    const nextMidX = (nextA.x + nextB.x) / 2;
    const nextMidY = (nextA.y + nextB.y) / 2;

    const scaleFactor = prevDist > 4 ? nextDist / prevDist : 1;
    const nextScale = clampScale(current.scale * scaleFactor);
    const ratio = nextScale / current.scale;

    // Keep the point under prevMid anchored at nextMid (simultaneous pinch zoom + 2-finger drag!)
    const nextX = nextMidX - (prevMidX - current.x) * ratio;
    const nextY = nextMidY - (prevMidY - current.y) * ratio;
    return clampTransform({ scale: nextScale, x: nextX, y: nextY }, bounds);
}

/**
 * Compute the largest board size (in CSS px) that fits cleanly inside the viewport
 * while preserving the exact `gridWidth / gridHeight` square aspect ratio and
 * leaving room for the coordinate rulers + floating HUD bars.
 */
export function fitGridDimensions(
    viewportWidth: number,
    viewportHeight: number,
    gridWidth: number,
    gridHeight: number,
    opts: { padX?: number; padY?: number; rulerLeft?: number; rulerTop?: number } = {},
): { boardWidth: number; boardHeight: number; frameWidth: number; frameHeight: number; cellPx: number } {
    const rulerLeft = opts.rulerLeft ?? 22;
    const rulerTop = opts.rulerTop ?? 18;
    const padX = opts.padX ?? 16;
    const padY = opts.padY ?? 88; // breathing room for top HUD & bottom turn-budget bar
    const availW = Math.max(160, viewportWidth - padX * 2 - rulerLeft);
    const availH = Math.max(120, viewportHeight - padY - rulerTop);
    const aspect = gridWidth / gridHeight;

    let boardWidth = availW;
    let boardHeight = boardWidth / aspect;
    if (boardHeight > availH) {
        boardHeight = availH;
        boardWidth = boardHeight * aspect;
    }

    return {
        boardWidth,
        boardHeight,
        frameWidth: boardWidth + rulerLeft,
        frameHeight: boardHeight + rulerTop,
        cellPx: boardWidth / gridWidth,
    };
}
