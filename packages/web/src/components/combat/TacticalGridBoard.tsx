/**
 * 2D Tactical Combat Grid renderer.
 *
 * Pure visual tabletop board driven by `BattleGridView` + combat events:
 * - Renders an optional painted top-down backdrop (e.g. Millhaven) OR a
 *   procedural SVG terrain tile map by theme (ready for future AI-generated grids).
 * - Smoothly animates portrait tokens across 5 ft squares, draws movement trails
 *   and glowing AoE spell shapes, and registers token anchors so projectiles,
 *   spells, melee lunges, and impact bursts fly directly between tokens on the grid.
 */
import type { ReactNode } from 'react';
import type { CombatEvent, GridCoord, GridTheme } from '../../lib/types';
import { cx } from '../ui';
import type { BattleGridView, Fighter } from './battle';
import './tactical-grid.css';

type MoveEvent = Extract<CombatEvent, { type: 'move' }>;
type AoeEvent = Extract<CombatEvent, { type: 'aoe' }>;

export interface TacticalTokenFeedback {
    label: string;
    value?: string;
    die?: number;
    total?: number;
    tone?: 'good' | 'bad' | 'gold';
    node?: ReactNode;
}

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
    portraitOf,
    isMine,
    renderOverhead,
    onAnchor,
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
    portraitOf: (name: string) => string | null;
    isMine: (name: string) => boolean;
    renderOverhead: (fighter: Fighter) => ReactNode;
    onAnchor: (name: string, node: HTMLDivElement | null) => void;
}) {
    const palette = THEME_PALETTES[grid.theme] ?? THEME_PALETTES.village;
    const cols = Array.from({ length: grid.width }, (_, i) => String.fromCharCode(65 + i));
    const rows = Array.from({ length: grid.height }, (_, i) => i + 1);
    const hasBackdrop = !!backgroundUrl;

    // Prominent landmarks to show subtly on the board (skip overly broad ground zones like Village Square / Mill Creek).
    const visibleLandmarks = grid.landmarks.filter(
        l => l.id !== 'village_square' && l.id !== 'mill_creek' && l.id !== 'west_road',
    );

    const aoeStyle = activeAoe ? aoeColors(activeAoe.spell) : null;
    const activeFighter = actor ? fighters.find(f => f.name === actor) : undefined;
    const activePos = actor ? grid.positions[actor] : undefined;
    const moveRemaining = grid.movementRemaining ?? activePos?.speed;
    const moveMax = grid.movementMax ?? activePos?.speed ?? 30;

    return (
        <div className="tactical-grid-shell" role="region" aria-label={`Tactical combat grid (${grid.width} by ${grid.height}, 5 feet per square)`}>
            <div className="tactical-grid-frame">
                <div className="tactical-grid-corner" aria-hidden="true">5ft</div>
                <div className="tactical-grid-cols" style={{ gridTemplateColumns: `repeat(${grid.width}, minmax(0, 1fr))` }} aria-hidden="true">
                    {cols.map(c => <span key={c} className="tactical-axis-label">{c}</span>)}
                </div>
                <div className="tactical-grid-rows" style={{ gridTemplateRows: `repeat(${grid.height}, minmax(0, 1fr))` }} aria-hidden="true">
                    {rows.map(r => <span key={r} className="tactical-axis-label">{r}</span>)}
                </div>

                <div className="tactical-grid-board" style={{ aspectRatio: `${grid.width} / ${grid.height}` }}>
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
                            {/* Terrain tiles: full procedural art when no backdrop, subtle tactical tints over backdrop */}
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

                                    // Procedural top-down tile fallback (for AI-generated dynamic grids!)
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

                            {/* Subtle 5 ft grid lines */}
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

                            {/* AoE spell template overlay */}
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

                            {/* Movement trail overlay */}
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

                        {/* Landmark tags */}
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

                    {/* Portrait tokens layer (unclipped so overhead dice/damage popups never clip!) */}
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
                                        {renderOverhead(f)}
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
                    <span>Well / Cart / Trees = +2 AC cover</span>
                </div>
            </div>
        </div>
    );
}
