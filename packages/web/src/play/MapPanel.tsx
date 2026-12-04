/** Interactive fog-of-war adventure map with cartographic SVG graph and location inspector. */
import { useEffect, useId, useMemo, useState } from 'react';
import { IconCompass, IconDoor, IconNote, IconPin, IconSkull, IconSparkle, IconZoomIn, IconZoomOut } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { Avatar, Badge, Button, cx } from '../components/ui';
import type { GroundItem, PortraitInfo, SceneMapLocation } from '../lib/types';
import { usePlay } from '../store/play';
import { findEntityPortrait } from './cast';
import { LocationPicture } from './LocationPicture';
import { LOCATION_ICONS } from './ScenePanel';
import './map-panel.css';

export interface MapNodePosition {
    x: number;
    y: number;
    depth: number;
}

export interface MapLayout {
    positions: Record<string, MapNodePosition>;
    width: number;
    height: number;
}

const SWAY_OFFSETS = [0, 42, -46, 38, -40, 44, -34];

/**
 * Compute a deterministic, organic node layout from the visible location graph.
 * Linear trails wind gently like a hand-drawn adventure map; branches fan out cleanly.
 */
export function layoutMapNodes(locations: readonly SceneMapLocation[], edges: readonly [string, string][]): MapLayout {
    if (locations.length === 0) return { positions: {}, width: 340, height: 240 };

    const adj = new Map<string, string[]>();
    for (const loc of locations) adj.set(loc.id, []);
    for (const [a, b] of edges) {
        adj.get(a)?.push(b);
        adj.get(b)?.push(a);
    }

    const depthById = new Map<string, number>();
    let baseDepth = 0;
    for (const seed of locations) {
        if (depthById.has(seed.id)) continue;
        const queue: string[] = [seed.id];
        depthById.set(seed.id, baseDepth);
        let maxInComponent = baseDepth;
        while (queue.length > 0) {
            const cur = queue.shift()!;
            const d = depthById.get(cur)!;
            if (d > maxInComponent) maxInComponent = d;
            for (const next of adj.get(cur) ?? []) {
                if (!depthById.has(next)) {
                    depthById.set(next, d + 1);
                    queue.push(next);
                }
            }
        }
        baseDepth = maxInComponent + 1;
    }

    const layers = new Map<number, SceneMapLocation[]>();
    for (const loc of locations) {
        const d = depthById.get(loc.id) ?? 0;
        const list = layers.get(d) ?? [];
        list.push(loc);
        layers.set(d, list);
    }

    const depths = [...layers.keys()].sort((a, b) => a - b);
    const maxCols = Math.max(1, ...depths.map(d => layers.get(d)!.length));
    const colGap = 148;
    const rowGap = 104;
    const padX = 96;
    const padY = 66;
    const innerWidth = Math.max(220, (maxCols - 1) * colGap + (maxCols === 1 ? 110 : 0));
    const width = Math.max(360, innerWidth + padX * 2);
    const height = Math.max(260, (depths.length - 1) * rowGap + padY * 2 + 26);
    const centerX = width / 2;

    const positions: Record<string, MapNodePosition> = {};
    for (let row = 0; row < depths.length; row++) {
        const d = depths[row];
        const group = layers.get(d)!;
        const y = depths.length === 1 ? height / 2 - 8 : padY + row * rowGap;
        if (group.length === 1) {
            const sway = depths.length > 1 ? SWAY_OFFSETS[row % SWAY_OFFSETS.length] : 0;
            positions[group[0].id] = { x: centerX + sway, y, depth: d };
        } else {
            const span = (group.length - 1) * colGap;
            group.forEach((loc, i) => {
                positions[loc.id] = { x: centerX - span / 2 + i * colGap, y, depth: d };
            });
        }
    }

    return { positions, width, height };
}

function edgePath(a: MapNodePosition, b: MapNodePosition): string {
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Slight perpendicular curve so paths feel hand-drawn rather than rigid straight lines.
    const bend = Math.min(22, len * 0.14) * ((a.depth + b.depth) % 2 === 0 ? 1 : -1);
    const cx = mx - (dy / len) * bend;
    const cy = my + (dx / len) * bend;
    return `M ${a.x} ${a.y} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x} ${b.y}`;
}

function formatGroundItem(item: GroundItem): string {
    if (item.type === 'gold') return `${item.quantity} gp`;
    return item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name;
}

function CompassRose() {
    return (
        <g transform="translate(36, 36)" opacity="0.42" aria-hidden="true">
            <circle r="19" fill="none" stroke="currentColor" strokeWidth="0.8" strokeDasharray="2 3" />
            <path d="M 0 -16 L 3.5 -3.5 L 16 0 L 3.5 3.5 L 0 16 L -3.5 3.5 L -16 0 L -3.5 -3.5 Z" fill="none" stroke="currentColor" strokeWidth="0.9" />
            <path d="M 0 -16 L 2.8 -3.5 L 0 0 Z" fill="currentColor" />
            <text x="0" y="-21" textAnchor="middle" fontSize="8" fontWeight="700" fill="currentColor" letterSpacing="0.08em">N</text>
        </g>
    );
}

function FreeformMapFallback() {
    const campaignName = usePlay(s => s.campaignName);
    const pictures = usePlay(s => s.pictures);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);
    const places = Object.entries(pictures);

    return (
        <div className="space-y-3">
            <section className="map-stage p-5 text-center space-y-2.5">
                <div className="w-11 h-11 mx-auto rounded-full bg-gold/10 border border-gold/30 flex items-center justify-center text-gold">
                    <IconCompass size={22} />
                </div>
                <h3 className="font-display text-lg text-gold">{campaignName || 'Uncharted Realm'}</h3>
                <p className="text-xs text-dim max-w-xs mx-auto leading-relaxed">
                    Freeform adventures don&apos;t have a fixed world graph. Templated adventures automatically chart every village, trail, and dungeon chamber here as you explore.
                </p>
            </section>
            {places.length > 0 && (
                <section className="rounded-2xl bg-surface border border-line p-3.5 space-y-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-dim font-semibold">Places illustrated ({places.length})</div>
                    <div className="grid grid-cols-2 gap-2">
                        {places.map(([name, url]) => (
                            <button key={name} type="button"
                                onClick={() => setLightbox({ key: name, label: name, url })}
                                className="group text-left rounded-xl overflow-hidden border border-line bg-surface2 hover:border-gold/40 transition-colors">
                                <img src={url} alt={name} className="w-full aspect-[7/4] object-cover group-hover:scale-[1.02] transition-transform" />
                                <div className="px-2 py-1.5 text-xs font-medium text-ink truncate">{name}</div>
                            </button>
                        ))}
                    </div>
                </section>
            )}
            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </div>
    );
}

export function MapPanel({ onOpenNotes }: { onOpenNotes?: () => void }) {
    const scene = usePlay(s => s.scene);
    const gameState = usePlay(s => s.gameState);
    const pictures = usePlay(s => s.pictures);
    const portraits = usePlay(s => s.portraits);
    const busy = usePlay(s => s.busy);
    const seated = usePlay(s => s.seated);
    const say = usePlay(s => s.say);

    const map = scene?.map;
    const currentId = scene?.location.id ?? null;
    const [selectedId, setSelectedId] = useState<string | null>(currentId);
    const [zoom, setZoom] = useState(1);
    const [lightbox, setLightbox] = useState<PortraitInfo | null>(null);
    const clipPrefix = useId();

    useEffect(() => {
        if (currentId) setSelectedId(currentId);
    }, [currentId]);

    const layout = useMemo(
        () => (map ? layoutMapNodes(map.locations, map.edges) : { positions: {}, width: 360, height: 260 }),
        [map],
    );

    if (!scene || !map) return <FreeformMapFallback />;

    const locById = new Map(map.locations.map(l => [l.id, l]));
    const activeId = (selectedId && locById.has(selectedId)) ? selectedId : scene.location.id;
    const selected = locById.get(activeId) ?? map.locations[0];

    const visitedCount = map.locations.filter(l => l.visited).length;
    const totalCount = Math.max(visitedCount, map.totalLocations);
    const progressPct = totalCount > 0 ? Math.round((visitedCount / totalCount) * 100) : 0;

    const directExitIds = new Set(scene.exits.map(e => e.id));
    const canTravel = !busy && seated && !gameState?.combat?.active && selected && selected.id !== currentId && directExitIds.has(selected.id);

    const groundItems = gameState?.groundItems ?? {};
    const notes = gameState?.notes ?? [];
    const selectedNotes = selected ? notes.filter(n => n.scene === selected.id) : [];
    const selectedGround = selected ? (groundItems[selected.id] ?? []) : [];
    const selectedPicture = selected?.visited ? pictures[selected.name] : undefined;

    const connectedVisitedNames = selected
        ? map.edges
            .filter(([a, b]) => a === selected.id || b === selected.id)
            .map(([a, b]) => (a === selected.id ? b : a))
            .map(id => locById.get(id))
            .filter((l): l is SceneMapLocation => !!l && l.visited)
            .map(l => l.name)
        : [];

    return (
        <div className="space-y-3">
            {/* Exploration Header */}
            <section className="rounded-2xl bg-surface border border-line px-3.5 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-dim font-semibold">{scene.adventure}</div>
                        <div className="text-xs text-ink flex items-center gap-1.5 mt-0.5">
                            <IconPin size={12} className="text-gold shrink-0" />
                            <span className="truncate">Currently at <strong className="text-gold font-medium">{scene.location.name}</strong></span>
                        </div>
                    </div>
                    <Badge tone="amber" className="shrink-0">
                        {visitedCount}/{totalCount} explored
                    </Badge>
                </div>
                <div className="h-1 rounded-full bg-surface2 overflow-hidden" aria-hidden="true">
                    <div className="h-full rounded-full bg-gold/80 transition-all duration-300" style={{ width: `${progressPct}%` }} />
                </div>
            </section>

            {/* Cartographic Map Canvas */}
            <section className="map-stage" aria-label={`Map of ${scene.adventure}`}>
                <div className="map-viewport">
                    <svg
                        className="map-svg"
                        viewBox={`0 0 ${layout.width} ${layout.height}`}
                        style={{ width: `${Math.round(zoom * 100)}%`, minWidth: `${Math.round(layout.width * zoom)}px` }}
                        role="img"
                        aria-label={`Explored map showing ${visitedCount} visited and ${map.locations.length - visitedCount} uncharted locations`}
                    >
                        <defs>
                            <pattern id={`${clipPrefix}-grid`} width="28" height="28" patternUnits="userSpaceOnUse">
                                <circle cx="14" cy="14" r="0.85" fill="rgba(212, 168, 83, 0.14)" />
                            </pattern>
                            {map.locations.map(loc => {
                                const pos = layout.positions[loc.id];
                                if (!pos || !loc.visited || !pictures[loc.name]) return null;
                                return (
                                    <clipPath key={loc.id} id={`${clipPrefix}-clip-${loc.id}`}>
                                        <circle cx={pos.x} cy={pos.y} r="23" />
                                    </clipPath>
                                );
                            })}
                        </defs>

                        {/* Background dot-grid + faint topographic contours */}
                        <rect width={layout.width} height={layout.height} fill={`url(#${clipPrefix}-grid)`} />
                        <ellipse cx={layout.width * 0.5} cy={layout.height * 0.5} rx={layout.width * 0.42} ry={layout.height * 0.36}
                            fill="none" stroke="rgba(212, 168, 83, 0.06)" strokeWidth="1" strokeDasharray="6 8" />
                        <ellipse cx={layout.width * 0.5} cy={layout.height * 0.5} rx={layout.width * 0.28} ry={layout.height * 0.22}
                            fill="none" stroke="rgba(212, 168, 83, 0.05)" strokeWidth="1" />

                        <g className="text-gold">
                            <CompassRose />
                        </g>

                        {/* Trails / Connections */}
                        <g aria-hidden="true">
                            {map.edges.map(([aId, bId]) => {
                                const a = layout.positions[aId];
                                const b = layout.positions[bId];
                                const locA = locById.get(aId);
                                const locB = locById.get(bId);
                                if (!a || !b || !locA || !locB) return null;
                                const bothVisited = locA.visited && locB.visited;
                                const touchesCurrent = aId === currentId || bId === currentId;
                                const d = edgePath(a, b);
                                return (
                                    <g key={`${aId}-${bId}`}>
                                        {touchesCurrent && (
                                            <path d={d} fill="none" stroke="rgba(212, 168, 83, 0.18)" strokeWidth="7" strokeLinecap="round" />
                                        )}
                                        <path
                                            d={d}
                                            fill="none"
                                            stroke={bothVisited ? 'rgba(212, 168, 83, 0.62)' : 'rgba(161, 161, 170, 0.38)'}
                                            strokeWidth={touchesCurrent ? 2.6 : 2}
                                            strokeDasharray={bothVisited ? undefined : '5 5'}
                                            strokeLinecap="round"
                                        />
                                    </g>
                                );
                            })}
                        </g>

                        {/* Location Nodes */}
                        {map.locations.map(loc => {
                            const pos = layout.positions[loc.id];
                            if (!pos) return null;
                            const isCurrent = loc.id === currentId;
                            const isSelected = loc.id === selected?.id;
                            const pic = loc.visited ? pictures[loc.name] : undefined;
                            const hasQuest = !!loc.questMarkers?.length;
                            const hasEnemies = (loc.enemyCount ?? 0) > 0;
                            const hasLoot = loc.visited && (groundItems[loc.id]?.length ?? 0) > 0;
                            const hasNotes = loc.visited && notes.some(n => n.scene === loc.id);
                            const labelWidth = Math.min(132, Math.max(66, loc.name.length * 6.8 + 18));

                            return (
                                <g
                                    key={loc.id}
                                    className="map-node"
                                    role="button"
                                    tabIndex={0}
                                    aria-label={`${loc.name}${isCurrent ? ' (current location)' : ''}${!loc.visited ? ' (unexplored)' : ''}${hasQuest ? ' (quest objective)' : ''}${hasEnemies ? ` (${loc.enemyCount} hostiles)` : ''}`}
                                    aria-pressed={isSelected}
                                    onClick={() => setSelectedId(loc.id)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            setSelectedId(loc.id);
                                        }
                                    }}
                                >
                                    {/* Focus ring */}
                                    <circle className="map-node-focus" cx={pos.x} cy={pos.y} r="32" fill="none" stroke="transparent" opacity="0" />

                                    {/* Current location pulse halo */}
                                    {isCurrent && (
                                        <circle className="map-current-pulse" cx={pos.x} cy={pos.y} r="28"
                                            fill="none" stroke="rgba(212, 168, 83, 0.8)" strokeWidth="2.5" />
                                    )}

                                    {/* Selected halo */}
                                    {isSelected && (
                                        <circle cx={pos.x} cy={pos.y} r="30"
                                            fill="rgba(212, 168, 83, 0.12)"
                                            stroke="rgba(212, 168, 83, 0.78)"
                                            strokeWidth="1.75" />
                                    )}

                                    <g className="map-node-medallion">
                                        {loc.visited ? (
                                            <>
                                                <circle
                                                    cx={pos.x} cy={pos.y} r="24"
                                                    fill="#1c1d24"
                                                    stroke={isCurrent ? '#e6bc6a' : hasEnemies ? '#f87171' : 'rgba(212, 168, 83, 0.55)'}
                                                    strokeWidth={isCurrent ? 2.6 : 1.75}
                                                />
                                                {pic ? (
                                                    <image
                                                        href={pic}
                                                        x={pos.x - 24} y={pos.y - 24}
                                                        width="48" height="48"
                                                        preserveAspectRatio="xMidYMid slice"
                                                        clipPath={`url(#${clipPrefix}-clip-${loc.id})`}
                                                    />
                                                ) : (
                                                    <text x={pos.x} y={pos.y + 6} textAnchor="middle" fontSize="18">
                                                        {LOCATION_ICONS[loc.type ?? ''] ?? '📍'}
                                                    </text>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                <circle
                                                    cx={pos.x} cy={pos.y} r="21"
                                                    fill="#15161c"
                                                    stroke={hasQuest ? 'rgba(212, 168, 83, 0.65)' : 'rgba(161, 161, 170, 0.4)'}
                                                    strokeWidth="1.6"
                                                    strokeDasharray="4 3"
                                                />
                                                <text x={pos.x} y={pos.y + 6} textAnchor="middle" fontSize="16" fontWeight="700"
                                                    fill={hasQuest ? '#e6bc6a' : '#8d909c'}>
                                                    ?
                                                </text>
                                            </>
                                        )}

                                        {/* Quest marker pip (top-right) */}
                                        {hasQuest && (
                                            <g transform={`translate(${pos.x + 19}, ${pos.y - 19})`}>
                                                <circle r="8.5" fill="#d4a853" stroke="#121318" strokeWidth="2" />
                                                <text y="3.5" textAnchor="middle" fontSize="10.5" fontWeight="800" fill="#141316">!</text>
                                            </g>
                                        )}

                                        {/* Hostiles pip (top-left) */}
                                        {hasEnemies && (
                                            <g transform={`translate(${pos.x - 19}, ${pos.y - 19})`}>
                                                <circle r="8.5" fill="#dc2626" stroke="#121318" strokeWidth="2" />
                                                <text y="3.5" textAnchor="middle" fontSize="9.5" fontWeight="800" fill="#fff">{loc.enemyCount}</text>
                                            </g>
                                        )}

                                        {/* Ground items / Notes micro-dots (bottom-right) */}
                                        {hasLoot && (
                                            <circle cx={pos.x + 19} cy={pos.y + 16} r="4.5" fill="#f59e0b" stroke="#121318" strokeWidth="1.5" />
                                        )}
                                        {hasNotes && (
                                            <circle cx={pos.x - 19} cy={pos.y + 16} r="4.5" fill="#38bdf8" stroke="#121318" strokeWidth="1.5" />
                                        )}
                                    </g>

                                    {/* Label pill */}
                                    <g transform={`translate(${pos.x}, ${pos.y + 39})`}>
                                        <rect
                                            x={-labelWidth / 2} y="-10"
                                            width={labelWidth} height="20" rx="6"
                                            fill={isSelected ? 'rgba(38, 60, 81, 0.94)' : 'rgba(16, 17, 22, 0.88)'}
                                            stroke={isCurrent ? 'rgba(212, 168, 83, 0.55)' : 'rgba(255, 255, 255, 0.08)'}
                                            strokeWidth="1"
                                        />
                                        <text y="3.5" textAnchor="middle" fontSize="10.5" fontWeight={isCurrent ? '700' : '500'}
                                            fill={isCurrent ? '#f4d58d' : loc.visited ? '#ece9e1' : '#9ca3af'}>
                                            {loc.name.length > 18 ? `${loc.name.slice(0, 17)}…` : loc.name}
                                        </text>
                                    </g>
                                </g>
                            );
                        })}
                    </svg>
                </div>

                {/* Zoom controls */}
                <div className="map-toolbar" aria-label="Map zoom controls">
                    <button type="button" title="Zoom out" aria-label="Zoom out" disabled={zoom <= 0.8}
                        onClick={() => setZoom(z => Math.max(0.8, Number((z - 0.2).toFixed(2))))}>
                        <IconZoomOut size={14} />
                    </button>
                    <button type="button" title="Reset zoom" aria-label="Reset zoom"
                        onClick={() => setZoom(1)}>
                        {Math.round(zoom * 100)}%
                    </button>
                    <button type="button" title="Zoom in" aria-label="Zoom in" disabled={zoom >= 1.8}
                        onClick={() => setZoom(z => Math.min(1.8, Number((z + 0.2).toFixed(2))))}>
                        <IconZoomIn size={14} />
                    </button>
                </div>
            </section>

            {/* Legend */}
            <div className="map-legend px-1">
                <span className="map-legend-item"><span className="w-2.5 h-2.5 rounded-full bg-gold inline-block" /> You</span>
                <span className="map-legend-item"><span className="w-2.5 h-2.5 rounded-full border border-dashed border-zinc-400 inline-block" /> Unexplored</span>
                <span className="map-legend-item"><span className="w-3.5 h-3.5 rounded-full bg-gold text-[9px] font-bold text-black inline-flex items-center justify-center">!</span> Quest</span>
                <span className="map-legend-item"><span className="w-2.5 h-2.5 rounded-full bg-red-500 inline-block" /> Hostiles</span>
                <span className="map-legend-item"><span className="w-2 h-2 rounded-full bg-amber-400 inline-block" /> Loot</span>
                <span className="map-legend-item"><span className="w-2 h-2 rounded-full bg-sky-400 inline-block" /> Notes</span>
            </div>

            {/* Selected Location Inspector */}
            {selected && (
                <section className="rounded-2xl bg-surface border border-line p-3.5 space-y-3" aria-label={`Details for ${selected.name}`}>
                    {selectedPicture && <LocationPicture name={selected.name} url={selectedPicture} className="anim-fade-in" />}

                    <div className="flex items-start gap-2">
                        <span className="text-lg leading-none mt-0.5" aria-hidden>
                            {selected.visited ? (LOCATION_ICONS[selected.type ?? ''] ?? '📍') : '🗺️'}
                        </span>
                        <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                                <h3 className="font-display text-lg text-gold leading-tight">{selected.name}</h3>
                                {selected.id === currentId && <Badge tone="green">You are here</Badge>}
                                {!selected.visited && <Badge tone="neutral">Unexplored</Badge>}
                                {selected.visited && selected.type && <Badge>{selected.type}</Badge>}
                            </div>
                        </div>
                    </div>

                    {selected.questMarkers && selected.questMarkers.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {selected.questMarkers.map(q => (
                                <span key={q} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/30 text-[11px] text-amber-200">
                                    <IconSparkle size={11} /> Quest: {q}
                                </span>
                            ))}
                        </div>
                    )}

                    {selected.visited ? (
                        <>
                            {selected.description && (
                                <p className="text-xs text-dim leading-relaxed">{selected.description}</p>
                            )}

                            {(selected.enemyCount ?? 0) > 0 && (
                                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-200">
                                    <IconSkull size={14} className="text-red-400 shrink-0" />
                                    <span>
                                        {selected.enemyCount} {selected.enemyCount === 1 ? 'hostile' : 'hostiles'}{' '}
                                        {selected.id === currentId ? 'nearby' : 'left behind here'}
                                    </span>
                                </div>
                            )}

                            {selected.npcs && selected.npcs.length > 0 && (
                                <div>
                                    <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1.5">People here</div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {selected.npcs.map(n => {
                                            const url = n.portraitUrl ?? findEntityPortrait(n.name, portraits);
                                            const role = n.role.replace(/_/g, ' ');
                                            return url ? (
                                                <button key={n.id} type="button"
                                                    onClick={() => setLightbox({ key: n.id, label: `${n.name} · ${role}`, url })}
                                                    className="inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-lg bg-surface2 hover:bg-raised border border-transparent hover:border-gold/30 text-xs transition-colors cursor-zoom-in">
                                                    <Avatar name={n.name} url={url} size="sm" tone={n.hostile ? 'npc' : 'dm'} />
                                                    <span className={n.hostile ? 'text-red-200' : 'text-ink'}>{n.name}</span>
                                                    <span className="text-dim">· {n.hostile ? 'hostile' : role}</span>
                                                </button>
                                            ) : (
                                                <span key={n.id} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-surface2 text-xs">
                                                    <span className={n.hostile ? 'text-red-200' : 'text-ink'}>{n.name}</span>
                                                    <span className="text-dim">· {n.hostile ? 'hostile' : role}</span>
                                                </span>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {selectedGround.length > 0 && (
                                <div>
                                    <div className="text-[10px] uppercase tracking-wider text-dim font-semibold mb-1.5">Items left here</div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {selectedGround.map((item, idx) => (
                                            <span key={`${item.index}-${idx}`} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/10 border border-amber-400/20 text-[11px] text-amber-200">
                                                {formatGroundItem(item)}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {selectedNotes.length > 0 && (
                                <div>
                                    <div className="flex items-center justify-between gap-2 mb-1.5">
                                        <span className="text-[10px] uppercase tracking-wider text-dim font-semibold inline-flex items-center gap-1">
                                            <IconNote size={11} /> Notes here
                                        </span>
                                        {onOpenNotes && (
                                            <button type="button" onClick={onOpenNotes} className="text-[11px] text-gold/85 hover:text-gold">
                                                Open Notes
                                            </button>
                                        )}
                                    </div>
                                    <ul className="space-y-1">
                                        {selectedNotes.map(n => (
                                            <li key={n.id} className="text-xs text-ink/90 flex items-start gap-1.5">
                                                <span className="text-[10px] font-mono text-dim mt-0.5">#{n.id}</span>
                                                <span>{n.text}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </>
                    ) : (
                        <p className="text-xs text-dim leading-relaxed">
                            Uncharted path{connectedVisitedNames.length > 0 ? ` leading from ${connectedVisitedNames.join(', ')}` : ''}. Travel there to uncover what lies ahead.
                        </p>
                    )}

                    {canTravel && (
                        <div className="pt-1">
                            <Button
                                size="sm"
                                tone="amber"
                                className="w-full"
                                onClick={() => say(selected.visited ? `We head back to ${selected.name}.` : `We head toward ${selected.name}.`)}
                            >
                                <IconDoor size={14} />
                                {selected.visited ? `Head to ${selected.name}` : `Explore ${selected.name}`}
                            </Button>
                        </div>
                    )}
                </section>
            )}

            {lightbox && <Lightbox images={[lightbox]} start={0} onClose={() => setLightbox(null)} />}
        </div>
    );
}
