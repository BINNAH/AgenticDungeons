/**
 * 2D Tactical Combat Grid renderer — full-bleed zoomable & pannable viewport.
 *
 * Pure visual tabletop board driven by `BattleGridView` + combat events:
 * - Expands to fill the entire combat window while keeping exact square cells.
 * - Desktop: mouse wheel zooms smoothly toward the cursor; click-drag pans;
 *   double-click toggles 2× zoom / fit.
 * - Mobile / touch: single-finger drag pans; two-finger pinch zooms & pans
 *   around the pinch midpoint like a photo viewer; double-tap toggles zoom / fit.
 * - Renders an optional painted top-down backdrop (e.g. Millhaven) OR a
 *   procedural SVG terrain tile map by theme (ready for future AI-generated grids).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { CombatEvent, GridCoord, GridTheme } from '../../lib/types';
import { IconZoomIn, IconZoomOut } from '../icons';
import { cx } from '../ui';
import type { BattleGridView, Fighter } from './battle';
import type { DmSubtitleNotice, GridSpeechBubble } from './grid-chat';
import {
    applyPinchStep, clampTransform, coverGridDimensions, fitGridDimensions, INITIAL_VIEWPORT, MAX_GRID_ZOOM, MIN_GRID_ZOOM,
    panBy, zoomAtPoint, type ViewportBounds, type ViewportTransform,
} from './grid-viewport';
import './tactical-grid.css';

type MoveEvent = Extract<CombatEvent, { type: 'move' }>;
type AoeEvent = Extract<CombatEvent, { type: 'aoe' }>;

interface ThemePalette {
    ground: string;
    groundAlt: string;
    wall: string;
    wallStroke: string;
    obstacle: string;
    difficult: string;
    bridge: string;
    tree: string;
    hearth: string;
}

const THEME_PALETTES: Record<GridTheme, ThemePalette> = {
    village: {
        ground: '#8f7d5b', groundAlt: '#867454', wall: '#4d3b2b', wallStroke: '#2b2017',
        obstacle: '#6b675d', difficult: '#3a7a8a', bridge: '#8c6239', tree: '#3c6b36', hearth: '#e85d04',
    },
    forest: {
        ground: '#5b6d43', groundAlt: '#53653d', wall: '#344126', wallStroke: '#1e2615',
        obstacle: '#6b6558', difficult: '#3c5a4a', bridge: '#7a5837', tree: '#2f5729', hearth: '#e85d04',
    },
    dungeon: {
        ground: '#4a4743', groundAlt: '#43403c', wall: '#22201e', wallStroke: '#121110',
        obstacle: '#6a655e', difficult: '#3b4a52', bridge: '#6b533b', tree: '#56524b', hearth: '#ea580c',
    },
    cave: {
        ground: '#52493f', groundAlt: '#4b433a', wall: '#28231e', wallStroke: '#15120f',
        obstacle: '#6e6459', difficult: '#3b535e', bridge: '#6e5237', tree: '#5d5347', hearth: '#f97316',
    },
    tavern: {
        ground: '#6e5037', groundAlt: '#664a32', wall: '#362417', wallStroke: '#1e130c',
        obstacle: '#8c6239', difficult: '#523b28', bridge: '#7a5837', tree: '#4a3423', hearth: '#f97316',
    },
    road: {
        ground: '#867252', groundAlt: '#7e6b4c', wall: '#3d362c', wallStroke: '#211d17',
        obstacle: '#6c665c', difficult: '#446354', bridge: '#7f5a38', tree: '#355f2e', hearth: '#e85d04',
    },
};

function aoeColors(spellName: string): { fill: string; stroke: string } {
    const s = spellName.toLowerCase();
    if (s.includes('fire') || s.includes('burning') || s.includes('flame')) {
        return { fill: 'rgba(249, 115, 22, 0.42)', stroke: 'rgba(254, 215, 170, 0.92)' };
    }
    if (s.includes('thunder') || s.includes('lightning') || s.includes('shatter')) {
        return { fill: 'rgba(139, 92, 246, 0.42)', stroke: 'rgba(221, 214, 254, 0.92)' };
    }
    if (s.includes('frost') || s.includes('ice') || s.includes('cone of cold')) {
        return { fill: 'rgba(56, 189, 248, 0.42)', stroke: 'rgba(224, 242, 254, 0.92)' };
    }
    if (s.includes('web') || s.includes('entangle') || s.includes('poison') || s.includes('acid')) {
        return { fill: 'rgba(34, 197, 94, 0.38)', stroke: 'rgba(187, 247, 208, 0.9)' };
    }
    return { fill: 'rgba(234, 179, 8, 0.38)', stroke: 'rgba(254, 240, 138, 0.9)' };
}

function coordText(c: GridCoord): string {
    return `${String.fromCharCode(65 + c.x)}${c.y + 1}`;
}

function initialsOf(name: string): string {
    return name.split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() ?? '').join('') || '?';
}

function hpColor(hp: number, max: number): string {
    if (max <= 0) return '#64748b';
    const ratio = hp / max;
    if (ratio > 0.55) return '#4ade80';
    if (ratio > 0.25) return '#fbbf24';
    return '#f87171';
}

export function TacticalGridBoard({
    grid,
    fighters,
    backgroundUrl,
    actor,
    actingName,
    lungingName,
    targetName,
    impact,
    activeMove,
    activeAoe,
    fullscreen = false,
    speechBubbles,
    dmSubtitle,
    dmSubtitleFading = false,
    onOpenChat,
    onDmSubtitleHover,
    portraitOf,
    isMine,
    renderOverhead,
    onAnchor,
    onViewportChange,
}: {
    grid: BattleGridView;
    fighters: Fighter[];
    backgroundUrl?: string | null;
    actor?: string;
    actingName?: string;
    lungingName?: string;
    targetName?: string;
    impact?: boolean;
    activeMove?: MoveEvent;
    activeAoe?: AoeEvent;
    fullscreen?: boolean;
    speechBubbles?: Record<string, GridSpeechBubble>;
    dmSubtitle?: DmSubtitleNotice | null;
    dmSubtitleFading?: boolean;
    onOpenChat?: () => void;
    onDmSubtitleHover?: (hovered: boolean) => void;
    portraitOf: (name: string) => string | null;
    isMine: (name: string) => boolean;
    renderOverhead: (fighter: Fighter) => ReactNode;
    onAnchor: (name: string, node: HTMLDivElement | null) => void;
    onViewportChange?: () => void;
}) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const [viewportSize, setViewportSize] = useState({ width: 960, height: 640 });
    const [transform, setTransform] = useState<ViewportTransform>(INITIAL_VIEWPORT);
    const [gestureActive, setGestureActive] = useState(false);
    const initialCenteredRef = useRef(false);

    // Track active pointers (mouse drag OR multi-touch pan/pinch)
    const pointersRef = useRef(new Map<number, { x: number; y: number }>());
    const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
    const pointerMovedRef = useRef(false);

    // Measure full combat stage viewport dynamically
    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const update = () => {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                setViewportSize(prev =>
                    Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
                        ? prev
                        : { width: rect.width, height: rect.height },
                );
            }
        };
        update();
        if (typeof ResizeObserver === 'undefined') return;
        const obs = new ResizeObserver(update);
        obs.observe(el);
        return () => obs.disconnect();
    }, []);

    const layout = useMemo(() => {
        if (fullscreen) {
            const c = coverGridDimensions(viewportSize.width, viewportSize.height, grid.width, grid.height);
            return {
                boardWidth: c.boardWidth,
                boardHeight: c.boardHeight,
                frameWidth: c.boardWidth,
                frameHeight: c.boardHeight,
                cellPx: c.cellPx,
                containScale: c.containScale,
                minScale: c.minScale,
            };
        }
        const f = fitGridDimensions(viewportSize.width, viewportSize.height, grid.width, grid.height, {
            padX: viewportSize.width < 520 ? 6 : 14,
            padY: viewportSize.height < 420 ? 68 : 88,
            rulerLeft: viewportSize.width < 520 ? 18 : 22,
            rulerTop: viewportSize.width < 520 ? 15 : 18,
        });
        return { ...f, containScale: 1, minScale: MIN_GRID_ZOOM };
    }, [fullscreen, viewportSize.width, viewportSize.height, grid.width, grid.height]);

    const bounds: ViewportBounds = useMemo(() => ({
        viewportWidth: viewportSize.width,
        viewportHeight: viewportSize.height,
        contentWidth: layout.frameWidth,
        contentHeight: layout.frameHeight,
        minScale: layout.minScale,
        maxScale: MAX_GRID_ZOOM,
    }), [viewportSize.width, viewportSize.height, layout.frameWidth, layout.frameHeight, layout.minScale]);

    const boundsRef = useRef(bounds);
    boundsRef.current = bounds;

    // On initial mount in fullscreen cover mode, pan cleanly to center on the active fighter
    // (especially helpful on portrait phones where the map pans horizontally across the village!).
    useEffect(() => {
        if (!fullscreen || initialCenteredRef.current) return;
        if (viewportSize.width <= 0 || viewportSize.height <= 0 || layout.boardWidth <= 0) return;
        const focusPos = (actor && grid.positions[actor]) || Object.values(grid.positions)[0];
        if (!focusPos) return;
        initialCenteredRef.current = true;
        const targetOffsetX = -((focusPos.x + 0.5) / grid.width - 0.5) * layout.boardWidth;
        const targetOffsetY = -((focusPos.y + 0.5) / grid.height - 0.5) * layout.boardHeight;
        setTransform(clampTransform({ scale: 1, x: targetOffsetX, y: targetOffsetY }, bounds));
    }, [fullscreen, viewportSize.width, viewportSize.height, layout.boardWidth, layout.boardHeight, actor, grid.positions, grid.width, grid.height, bounds]);

    // Keep pan clamped if the window resizes
    useEffect(() => {
        setTransform(prev => clampTransform(prev, bounds));
    }, [bounds]);

    // Notify parent (e.g. CombatEvents projectile/lunge measurements) when camera shifts
    useEffect(() => {
        onViewportChange?.();
    }, [transform, viewportSize, onViewportChange]);

    // Convert client coordinates into offset relative to viewport center
    const toLocalCenter = useCallback((clientX: number, clientY: number) => {
        const rect = viewportRef.current?.getBoundingClientRect();
        if (!rect) return { x: 0, y: 0 };
        return {
            x: clientX - rect.left - rect.width / 2,
            y: clientY - rect.top - rect.height / 2,
        };
    }, []);

    // Desktop mouse wheel / trackpad pinch zoom (non-passive so page doesn't scroll)
    useEffect(() => {
        const el = viewportRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const focal = toLocalCenter(e.clientX, e.clientY);
            // Smooth exponential scaling works well for both mouse wheel detents and trackpads
            const sensitivity = e.ctrlKey ? 0.006 : 0.0018;
            const factor = Math.exp(-e.deltaY * sensitivity);
            setGestureActive(true);
            setTransform(prev => zoomAtPoint(prev, prev.scale * factor, focal.x, focal.y, boundsRef.current));
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [toLocalCenter]);

    const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
        // Ignore right/middle mouse clicks and interactive buttons (like Initiative Roll)
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if ((e.target as HTMLElement | null)?.closest('button, a, input, [role="button"]')) return;

        e.currentTarget.setPointerCapture?.(e.pointerId);
        const pt = toLocalCenter(e.clientX, e.clientY);
        pointersRef.current.set(e.pointerId, pt);
        pointerMovedRef.current = false;
        setGestureActive(true);
    }, [toLocalCenter]);

    const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
        if (!pointersRef.current.has(e.pointerId)) return;
        const prevPt = pointersRef.current.get(e.pointerId)!;
        const nextPt = toLocalCenter(e.clientX, e.clientY);

        if (Math.hypot(nextPt.x - prevPt.x, nextPt.y - prevPt.y) > 2) {
            pointerMovedRef.current = true;
        }

        if (pointersRef.current.size === 1) {
            const dx = nextPt.x - prevPt.x;
            const dy = nextPt.y - prevPt.y;
            pointersRef.current.set(e.pointerId, nextPt);
            setTransform(prev => panBy(prev, dx, dy, boundsRef.current));
        } else if (pointersRef.current.size >= 2) {
            // Two-finger photo-style pinch zoom + simultaneous midpoint pan!
            const entries = [...pointersRef.current.entries()];
            const other = entries.find(([id]) => id !== e.pointerId);
            if (other) {
                const otherPt = other[1];
                pointersRef.current.set(e.pointerId, nextPt);
                setTransform(prev => applyPinchStep(prev, prevPt, otherPt, nextPt, otherPt, boundsRef.current));
            }
        }
    }, [toLocalCenter]);

    const handlePointerUpOrCancel = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
        const hadPointer = pointersRef.current.delete(e.pointerId);
        if (pointersRef.current.size === 0) {
            setGestureActive(false);
        }

        // Double-tap support on touch devices (toggles 2× zoom at tap point or resets to Fit)
        if (hadPointer && e.pointerType === 'touch' && !pointerMovedRef.current && pointersRef.current.size === 0) {
            const now = Date.now();
            const pt = toLocalCenter(e.clientX, e.clientY);
            const last = lastTapRef.current;
            if (last && now - last.time < 300 && Math.hypot(pt.x - last.x, pt.y - last.y) < 36) {
                lastTapRef.current = null;
                setGestureActive(false);
                setTransform(prev =>
                    prev.scale > 1.3
                        ? INITIAL_VIEWPORT
                        : zoomAtPoint(prev, 2, pt.x, pt.y, boundsRef.current),
                );
            } else {
                lastTapRef.current = { time: now, x: pt.x, y: pt.y };
            }
        }
    }, [toLocalCenter]);

    const handleDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if ((e.target as HTMLElement | null)?.closest('button, a, input, [role="button"]')) return;
        const pt = toLocalCenter(e.clientX, e.clientY);
        setGestureActive(false);
        setTransform(prev =>
            prev.scale > 1.3
                ? INITIAL_VIEWPORT
                : zoomAtPoint(prev, 2, pt.x, pt.y, boundsRef.current),
        );
    }, [toLocalCenter]);

    const stepZoom = useCallback((deltaMultiplier: number) => {
        setGestureActive(false);
        setTransform(prev => zoomAtPoint(prev, prev.scale * deltaMultiplier, 0, 0, boundsRef.current));
    }, []);

    const toggleFullOrFit = useCallback(() => {
        setGestureActive(false);
        if (fullscreen && layout.containScale < 0.96) {
            setTransform(prev =>
                Math.abs(prev.scale - 1) < 0.08
                    ? { scale: layout.containScale, x: 0, y: 0 }
                    : INITIAL_VIEWPORT,
            );
        } else {
            setTransform(INITIAL_VIEWPORT);
        }
    }, [fullscreen, layout.containScale]);

    const palette = THEME_PALETTES[grid.theme] ?? THEME_PALETTES.village;
    const cols = Array.from({ length: grid.width }, (_, i) => String.fromCharCode(65 + i));
    const rows = Array.from({ length: grid.height }, (_, i) => i + 1);
    const hasBackdrop = !!backgroundUrl;

    const visibleLandmarks = grid.landmarks.filter(
        l => l.id !== 'village_square' && l.id !== 'mill_creek' && l.id !== 'west_road',
    );

    const aoeStyle = activeAoe ? aoeColors(activeAoe.spell) : null;
    const activeFighter = actor ? fighters.find(f => f.name === actor) : undefined;
    const activePos = actor ? grid.positions[actor] : undefined;
    const moveRemaining = grid.movementRemaining ?? activePos?.speed;
    const moveMax = grid.movementMax ?? activePos?.speed ?? 30;
    const zoomPct = Math.round(transform.scale * 100);
    const isTransformed = Math.abs(transform.scale - 1) > 0.02 || Math.abs(transform.x) > 2 || Math.abs(transform.y) > 2;

    return (
        <div
            className={cx('tactical-grid-shell', fullscreen && 'is-fullscreen')}
            role="region"
            aria-label={`Tactical combat grid (${grid.width} by ${grid.height}, 5 feet per square)`}
        >
            {/* Top-center ephemeral DM narration subtitle (fullscreen mode) */}
            {fullscreen && dmSubtitle && (
                <div className="tactical-dm-subtitle-wrap">
                    <button
                        type="button"
                        className={cx('tactical-dm-subtitle', dmSubtitleFading && 'is-fading')}
                        onClick={onOpenChat}
                        onMouseEnter={() => onDmSubtitleHover?.(true)}
                        onMouseLeave={() => onDmSubtitleHover?.(false)}
                        title="Open battle transcript"
                    >
                        <div className="tactical-dm-subtitle-head">
                            <span className="tactical-dm-subtitle-eyebrow">
                                <span className={cx('tactical-dm-dot', dmSubtitle.streaming && 'is-live')} aria-hidden="true" />
                                Dungeon Master
                            </span>
                            <span className="tactical-dm-subtitle-hint">Tap for chat</span>
                        </div>
                        <p className="tactical-dm-subtitle-text">{dmSubtitle.text}</p>
                    </button>
                </div>
            )}

            {/* Full-bleed interactive pan & zoom viewport */}
            <div
                ref={viewportRef}
                className={cx('tactical-grid-viewport', gestureActive && 'is-dragging')}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUpOrCancel}
                onPointerCancel={handlePointerUpOrCancel}
                onDoubleClick={handleDoubleClick}
            >
                <div
                    className={cx('tactical-grid-camera', !gestureActive && 'is-smooth')}
                    style={{
                        transform: `translate3d(${transform.x.toFixed(1)}px, ${transform.y.toFixed(1)}px, 0) scale(${transform.scale.toFixed(4)})`,
                    }}
                >
                    <div
                        className={cx('tactical-grid-frame', fullscreen && 'is-edge-to-edge')}
                        style={{
                            width: `${layout.frameWidth}px`,
                            height: `${layout.frameHeight}px`,
                            '--cell-px': `${layout.cellPx.toFixed(2)}px`,
                        } as CSSProperties}
                    >
                        {!fullscreen && (
                            <>
                                <div className="tactical-grid-corner" aria-hidden="true">5ft</div>
                                <div className="tactical-grid-cols" style={{ gridTemplateColumns: `repeat(${grid.width}, minmax(0, 1fr))` }} aria-hidden="true">
                                    {cols.map(c => <span key={c} className="tactical-axis-label">{c}</span>)}
                                </div>
                                <div className="tactical-grid-rows" style={{ gridTemplateRows: `repeat(${grid.height}, minmax(0, 1fr))` }} aria-hidden="true">
                                    {rows.map(r => <span key={r} className="tactical-axis-label">{r}</span>)}
                                </div>
                            </>
                        )}

                        <div
                            className={cx('tactical-grid-board', fullscreen && 'is-edge-to-edge')}
                            style={{ width: `${layout.boardWidth}px`, height: `${layout.boardHeight}px` }}
                        >
                            <div className="tactical-grid-clip">
                                {hasBackdrop && (
                                    <img src={backgroundUrl} alt="" className="tactical-grid-backdrop" draggable={false} />
                                )}

                                <svg
                                    className="tactical-grid-svg"
                                    viewBox={`0 0 ${grid.width} ${grid.height}`}
                                    preserveAspectRatio="none"
                                    aria-hidden="true"
                                >
                                    {grid.rows.map((rowStr, y) =>
                                        Array.from({ length: grid.width }, (_, x) => {
                                            const tile = rowStr[x] ?? '.';
                                            const key = `${x}-${y}`;
                                            if (hasBackdrop) {
                                                if (tile === '~') {
                                                    return (
                                                        <rect key={key} x={x} y={y} width={1} height={1}
                                                            fill="rgba(56, 189, 248, 0.14)" />
                                                    );
                                                }
                                                if (tile === 'O' || tile === 'T' || tile === 'F') {
                                                    return (
                                                        <rect key={key} x={x + 0.06} y={y + 0.06} width={0.88} height={0.88} rx={0.14}
                                                            fill="none" stroke="rgba(251, 191, 36, 0.28)" strokeWidth={0.04} strokeDasharray="0.12 0.1" />
                                                    );
                                                }
                                                if (tile === '#') {
                                                    return (
                                                        <rect key={key} x={x} y={y} width={1} height={1}
                                                            fill="rgba(12, 9, 7, 0.18)" />
                                                    );
                                                }
                                                return null;
                                            }

                                            const baseFill = (x + y) % 2 === 0 ? palette.ground : palette.groundAlt;
                                            return (
                                                <g key={key}>
                                                    <rect x={x} y={y} width={1} height={1} fill={baseFill} />
                                                    {tile === '#' && (
                                                        <rect x={x + 0.03} y={y + 0.03} width={0.94} height={0.94} rx={0.06}
                                                            fill={palette.wall} stroke={palette.wallStroke} strokeWidth={0.06} />
                                                    )}
                                                    {tile === '~' && (
                                                        <>
                                                            <rect x={x} y={y} width={1} height={1} fill={palette.difficult} opacity={0.85} />
                                                            <path d={`M ${x + 0.15} ${y + 0.35} Q ${x + 0.5} ${y + 0.22} ${x + 0.85} ${y + 0.35}`}
                                                                fill="none" stroke="rgba(224,242,254,0.4)" strokeWidth={0.05} />
                                                            <path d={`M ${x + 0.2} ${y + 0.7} Q ${x + 0.5} ${y + 0.58} ${x + 0.8} ${y + 0.7}`}
                                                                fill="none" stroke="rgba(224,242,254,0.3)" strokeWidth={0.04} />
                                                        </>
                                                    )}
                                                    {tile === '=' && (
                                                        <>
                                                            <rect x={x} y={y} width={1} height={1} fill={palette.bridge} />
                                                            <line x1={x + 0.25} y1={y} x2={x + 0.25} y2={y + 1} stroke="rgba(30,18,8,0.45)" strokeWidth={0.04} />
                                                            <line x1={x + 0.5} y1={y} x2={x + 0.5} y2={y + 1} stroke="rgba(30,18,8,0.45)" strokeWidth={0.04} />
                                                            <line x1={x + 0.75} y1={y} x2={x + 0.75} y2={y + 1} stroke="rgba(30,18,8,0.45)" strokeWidth={0.04} />
                                                        </>
                                                    )}
                                                    {tile === 'O' && (
                                                        <circle cx={x + 0.5} cy={y + 0.5} r={0.36}
                                                            fill={palette.obstacle} stroke="rgba(255,244,214,0.45)" strokeWidth={0.06} />
                                                    )}
                                                    {tile === 'T' && (
                                                        <circle cx={x + 0.5} cy={y + 0.5} r={0.42}
                                                            fill={palette.tree} stroke="rgba(18,38,16,0.75)" strokeWidth={0.07} />
                                                    )}
                                                    {tile === 'F' && (
                                                        <>
                                                            <rect x={x + 0.08} y={y + 0.08} width={0.84} height={0.84} rx={0.14} fill={palette.wall} />
                                                            <circle cx={x + 0.5} cy={y + 0.5} r={0.28} fill={palette.hearth} />
                                                        </>
                                                    )}
                                                </g>
                                            );
                                        }),
                                    )}

                                    {Array.from({ length: grid.width + 1 }, (_, x) => (
                                        <line key={`vx-${x}`} x1={x} y1={0} x2={x} y2={grid.height}
                                            stroke={hasBackdrop ? 'rgba(255, 248, 224, 0.2)' : 'rgba(255, 248, 224, 0.14)'}
                                            strokeWidth={0.025} />
                                    ))}
                                    {Array.from({ length: grid.height + 1 }, (_, y) => (
                                        <line key={`hy-${y}`} x1={0} y1={y} x2={grid.width} y2={y}
                                            stroke={hasBackdrop ? 'rgba(255, 248, 224, 0.2)' : 'rgba(255, 248, 224, 0.14)'}
                                            strokeWidth={0.025} />
                                    ))}

                                    {/* In edge-to-edge fullscreen mode, stamp subtle coordinates right inside each square so they stay readable even when zoomed/panned! */}
                                    {fullscreen && Array.from({ length: grid.height }, (_, y) =>
                                        Array.from({ length: grid.width }, (_, x) => (
                                            <text
                                                key={`lbl-${x}-${y}`}
                                                x={x + 0.08}
                                                y={y + 0.22}
                                                fontSize={0.17}
                                                fontWeight={700}
                                                fill="rgba(255, 248, 224, 0.5)"
                                                style={{ paintOrder: 'stroke', stroke: 'rgba(12, 9, 6, 0.55)', strokeWidth: 0.04 }}
                                            >
                                                {`${cols[x]}${y + 1}`}
                                            </text>
                                        )),
                                    )}

                                    {activeAoe && aoeStyle && (
                                        <g>
                                            {activeAoe.tiles.map(t => (
                                                <rect
                                                    key={`aoe-${t.x}-${t.y}`}
                                                    className="tactical-aoe-tile"
                                                    x={t.x + 0.04}
                                                    y={t.y + 0.04}
                                                    width={0.92}
                                                    height={0.92}
                                                    rx={0.12}
                                                    fill={aoeStyle.fill}
                                                    stroke={aoeStyle.stroke}
                                                    strokeWidth={0.06}
                                                />
                                            ))}
                                            {activeAoe.targetPoint && (
                                                <circle
                                                    cx={activeAoe.targetPoint.x + 0.5}
                                                    cy={activeAoe.targetPoint.y + 0.5}
                                                    r={0.16}
                                                    fill={aoeStyle.stroke}
                                                />
                                            )}
                                        </g>
                                    )}

                                    {activeMove && activeMove.path.length > 1 && (
                                        <g>
                                            <polyline
                                                className="tactical-move-path"
                                                fill="none"
                                                stroke={activeMove.teleport ? '#93c5fd' : '#fbbf24'}
                                                strokeWidth={0.1}
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                points={activeMove.path.map(p => `${p.x + 0.5},${p.y + 0.5}`).join(' ')}
                                            />
                                            {activeMove.path.map((p, idx) => (
                                                <circle
                                                    key={`step-${idx}`}
                                                    cx={p.x + 0.5}
                                                    cy={p.y + 0.5}
                                                    r={idx === activeMove.path.length - 1 ? 0.14 : 0.08}
                                                    fill={activeMove.teleport ? '#bfdbfe' : '#fde68a'}
                                                    opacity={idx === 0 ? 0.55 : 0.9}
                                                />
                                            ))}
                                        </g>
                                    )}
                                </svg>

                                <div className="tactical-grid-landmarks" aria-hidden="true">
                                    {visibleLandmarks.map(l => {
                                        const cxPct = ((l.x + (l.w ?? 1) / 2) / grid.width) * 100;
                                        const cyPct = ((l.y + (l.h ?? 1) / 2) / grid.height) * 100;
                                        return (
                                            <span
                                                key={l.id}
                                                className="tactical-landmark-tag"
                                                style={{ left: `${cxPct}%`, top: `${cyPct}%` }}
                                            >
                                                {l.name}
                                            </span>
                                        );
                                    })}
                                </div>
                            </div>

                            {activeAoe && (
                                <div className="tactical-aoe-banner">
                                    {activeAoe.spell} · {activeAoe.sizeFt} ft {activeAoe.shape}
                                </div>
                            )}

                            <div className="tactical-grid-tokens">
                                {fighters.map(f => {
                                    const pos = grid.positions[f.name];
                                    if (!pos) return null;
                                    const down = f.hp === 0 || !!f.condition;
                                    const active = actor === f.name && !down;
                                    const acting = actingName === f.name;
                                    const lunging = lungingName === f.name;
                                    const isTarget = targetName === f.name;
                                    const leftPct = ((pos.x + 0.5) / grid.width) * 100;
                                    const topPct = ((pos.y + 0.5) / grid.height) * 100;
                                    const portrait = portraitOf(f.name);
                                    const hp = f.hp ?? 0;
                                    const max = f.max ?? 1;
                                    const hpPct = max > 0 ? Math.max(0, Math.min(100, (hp / max) * 100)) : 0;
                                    const statusText = f.condition === 'dead' ? 'Fallen'
                                        : f.condition === 'stable' ? 'Stable'
                                        : down ? 'Down'
                                        : f.statuses?.length ? f.statuses[0]
                                        : f.concentrating ? `✦ ${f.concentrating}`
                                        : undefined;

                                    return (
                                        <div
                                            key={f.name}
                                            className={cx(
                                                'tactical-token',
                                                active && 'is-active',
                                                down && 'is-down',
                                                acting && 'is-acting',
                                                lunging && 'is-lunging',
                                                isTarget && 'is-target',
                                            )}
                                            data-side={f.side}
                                            data-fighter={f.name}
                                            style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                                            title={`${f.name} at ${coordText(pos)} · ${f.hp ?? '?'}/${f.max ?? '?'} HP`}
                                        >
                                            <div className="tactical-token-overhead">
                                                {(() => {
                                                    const combatOverhead = renderOverhead(f);
                                                    if (combatOverhead) return combatOverhead;
                                                    const bubble = speechBubbles?.[f.name];
                                                    if (!bubble) return null;
                                                    return (
                                                        <div key={bubble.key} className={cx('tactical-speech-bubble', `is-${bubble.side}`)} role="status" aria-live="polite">
                                                            <span className="tactical-speech-speaker">{bubble.speaker}</span>
                                                            <span className="tactical-speech-text">{bubble.text}</span>
                                                        </div>
                                                    );
                                                })()}
                                            </div>
                                            <div
                                                className="tactical-token-anchor"
                                                ref={node => onAnchor(f.name, node)}
                                            >
                                                <div className={cx(
                                                    'tactical-token-ring',
                                                    impact && isTarget && 'battle-impact',
                                                )}>
                                                    {portrait
                                                        ? <img src={portrait} alt={f.name} draggable={false} />
                                                        : <span className="tactical-token-initials">{initialsOf(f.name)}</span>}
                                                </div>
                                                {isMine(f.name) && <span className="tactical-token-you">YOU</span>}
                                            </div>
                                            <div className="tactical-token-foot">
                                                <div className="tactical-token-hp">
                                                    <div
                                                        className="tactical-token-hp-fill"
                                                        style={{ width: `${hpPct}%`, backgroundColor: hpColor(hp, max) }}
                                                    />
                                                </div>
                                                <span className="tactical-token-name">
                                                    {f.name}
                                                    <span className="tactical-token-coord">{coordText(pos)}</span>
                                                </span>
                                                {statusText && <span className="tactical-token-status">{statusText}</span>}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Floating zoom & reset controls (works cleanly alongside wheel + pinch) */}
            <div className="tactical-zoom-controls" role="group" aria-label="Grid zoom controls">
                <button
                    type="button"
                    className="tactical-zoom-btn"
                    onClick={() => stepZoom(1 / 1.25)}
                    disabled={transform.scale <= layout.minScale + 0.01}
                    aria-label="Zoom out"
                    title="Zoom out"
                >
                    <IconZoomOut size={14} />
                </button>
                <button
                    type="button"
                    className={cx('tactical-zoom-readout', (isTransformed || (fullscreen && layout.containScale < 0.96)) && 'is-resettable')}
                    onClick={toggleFullOrFit}
                    aria-label={fullscreen && Math.abs(transform.scale - 1) < 0.08 && layout.containScale < 0.96 ? 'Fit entire map' : 'Reset zoom to fullscreen'}
                    title={fullscreen && Math.abs(transform.scale - 1) < 0.08 && layout.containScale < 0.96 ? 'Fit entire map' : 'Fill full screen'}
                >
                    {fullscreen && layout.containScale < 0.96
                        ? (Math.abs(transform.scale - 1) < 0.08 ? 'Fit All' : `${zoomPct}% · Full`)
                        : (isTransformed ? `${zoomPct}% · Fit` : `${zoomPct}%`)}
                </button>
                <button
                    type="button"
                    className="tactical-zoom-btn"
                    onClick={() => stepZoom(1.25)}
                    disabled={transform.scale >= MAX_GRID_ZOOM - 0.01}
                    aria-label="Zoom in"
                    title="Zoom in"
                >
                    <IconZoomIn size={14} />
                </button>
            </div>

            {/* Pinned translucent footer bar (never zooms off-screen) */}
            <div className="tactical-grid-footer">
                <div className="tactical-budget-group">
                    {activeFighter && (
                        <>
                            <span className="font-semibold text-gold">{activeFighter.name}</span>
                            {moveRemaining !== undefined && (
                                <span className={cx('tactical-budget-pill', moveRemaining >= 5 ? 'is-ready' : 'is-spent')}>
                                    Move: {moveRemaining}/{moveMax} ft
                                </span>
                            )}
                            {grid.actionUsed !== undefined && (
                                <span className={cx('tactical-budget-pill', !grid.actionUsed ? 'is-ready' : 'is-spent')}>
                                    Action: {grid.actionUsed ? 'Used' : 'Ready'}
                                </span>
                            )}
                        </>
                    )}
                </div>
                <div className="tactical-legend" aria-hidden="true">
                    <span>1 sq = 5 ft</span>
                    <span>·</span>
                    <span>Creek = 10 ft/sq</span>
                    <span>·</span>
                    <span>Well / Cart / Trees = +2 AC</span>
                    <span className="tactical-legend-hint">· Scroll / pinch to zoom · Drag to pan</span>
                </div>
            </div>
        </div>
    );
}
