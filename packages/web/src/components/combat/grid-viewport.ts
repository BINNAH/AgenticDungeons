/**
 * Pure camera / viewport math for the 2D Tactical Combat Grid.
 *
 * Supports both:
 * - **Fullscreen cover mode** (`coverGridDimensions`): fills 100% of the viewport
 *   edge-to-edge with zero black bars on both desktop and portrait/landscape phones,
 *   while allowing zooming out all the way to `containScale` ("Fit All") or zooming in up to 3.5×.
 * - **Contained mode** (`fitGridDimensions`): fits the entire grid inside a bounded pane.
 */

export interface ViewportTransform {
    /** Zoom multiplier (1 = default cover/fit base size). */
    scale: number;
    /** Horizontal translation in CSS pixels relative to centered position. */
    x: number;
    /** Vertical translation in CSS pixels relative to centered position. */
    y: number;
}

export interface ViewportBounds {
    viewportWidth: number;
    viewportHeight: number;
    contentWidth: number;
    contentHeight: number;
    /** Optional dynamic minimum zoom (e.g. `containScale` on portrait phones so users can pinch out to see the whole map). */
    minScale?: number;
    maxScale?: number;
}

export const MIN_GRID_ZOOM = 0.75;
export const MAX_GRID_ZOOM = 4;

export const INITIAL_VIEWPORT: ViewportTransform = { scale: 1, x: 0, y: 0 };

export function clampScale(scale: number, minScale = MIN_GRID_ZOOM, maxScale = MAX_GRID_ZOOM): number {
    return Math.min(maxScale, Math.max(minScale, scale));
}

/**
 * Clamp pan offsets so any part of the grid can be brought comfortably into view
 * (including out from under floating top/bottom HUD bars) without losing the map off-screen.
 */
export function clampTransform(t: ViewportTransform, bounds: ViewportBounds): ViewportTransform {
    const minScale = bounds.minScale ?? MIN_GRID_ZOOM;
    const maxScale = bounds.maxScale ?? MAX_GRID_ZOOM;
    const scale = clampScale(t.scale, minScale, maxScale);
    const scaledW = bounds.contentWidth * scale;
    const scaledH = bounds.contentHeight * scale;

    // Extra vertical slack lets users pan top/bottom rows clear of the floating HUD and composer.
    const slackX = Math.min(64, bounds.viewportWidth * 0.12);
    const slackY = Math.min(110, bounds.viewportHeight * 0.16);
    const overflowX = Math.max(0, (scaledW - bounds.viewportWidth) / 2);
    const overflowY = Math.max(0, (scaledH - bounds.viewportHeight) / 2);
    const maxX = overflowX > 0 ? overflowX + slackX : Math.min(24, slackX);
    const maxY = overflowY > 0 ? overflowY + slackY : Math.min(24, slackY);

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
    const nextScale = clampScale(nextScaleRaw, bounds.minScale ?? MIN_GRID_ZOOM, bounds.maxScale ?? MAX_GRID_ZOOM);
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
    const nextScale = clampScale(current.scale * scaleFactor, bounds.minScale ?? MIN_GRID_ZOOM, bounds.maxScale ?? MAX_GRID_ZOOM);
    const ratio = nextScale / current.scale;

    const nextX = nextMidX - (prevMidX - current.x) * ratio;
    const nextY = nextMidY - (prevMidY - current.y) * ratio;
    return clampTransform({ scale: nextScale, x: nextX, y: nextY }, bounds);
}

/**
 * Compute edge-to-edge **cover** dimensions for fullscreen mode:
 * fills 100% of the viewport width AND 100% of the viewport height with zero black bars
 * while preserving exact 1:1 square 5 ft grid cells.
 * Also computes `containScale` (zoom level that shows the entire grid at once) and `minScale`.
 */
export function coverGridDimensions(
    viewportWidth: number,
    viewportHeight: number,
    gridWidth: number,
    gridHeight: number,
): { boardWidth: number; boardHeight: number; cellPx: number; containScale: number; minScale: number } {
    const safeW = Math.max(160, viewportWidth);
    const safeH = Math.max(160, viewportHeight);
    const cellPx = Math.max(safeW / gridWidth, safeH / gridHeight);
    const boardWidth = cellPx * gridWidth;
    const boardHeight = cellPx * gridHeight;
    // Scale needed to fit the entire map comfortably inside the viewport (for "Fit All" / pinching out)
    const containW = (safeW - 12) / boardWidth;
    const containH = Math.max(100, safeH - 120) / boardHeight;
    const containScale = Math.min(1, Math.max(0.22, Math.min(containW, containH)));
    const minScale = Math.min(0.85, Math.max(0.2, containScale * 0.92));
    return { boardWidth, boardHeight, cellPx, containScale, minScale };
}

/**
 * Compute the largest board size (in CSS px) that fits cleanly inside a non-fullscreen pane
 * while preserving the exact `gridWidth / gridHeight` square aspect ratio.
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
    const padY = opts.padY ?? 88;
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
