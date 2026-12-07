/**
 * 2D Tactical Combat Grid — pure 5e spatial rules.
 *
 * Every square is 5 feet (official 5e Chebyshev diagonal distance).
 * Works identically for handcrafted campaign templates (e.g. Millhaven)
 * and dynamically generated grids: terrain, cover, line of sight, A*
 * pathfinding, opportunity attack triggers, weapon/spell ranges, and
 * AoE spell templates are all derived purely from `BattleGridState`.
 */
import type { AoeShape } from '../events';
import { getArmor, getMonster, getWeapon, type SrdMonsterAction } from '../srd';
import type {
    BattleGridState, BattleGridTemplate, CampaignCharacter, CombatState,
    Enemy, GameState, GridCoord, GridLandmark, GridTile,
} from '../types';
import { getActiveEffects, hasCondition, isIncapacitated } from './effects';

export type CombatantSide = 'pc' | 'ally' | 'npc';
export type CoverLevel = 'none' | 'half' | 'three_quarters';

// ── Coordinates & Tiles ──────────────────────────────────────────────

export function formatCoord(c: GridCoord): string {
    const col = String.fromCharCode(65 + c.x);
    return `${col}${c.y + 1}`;
}

export function parseCoord(raw: string): GridCoord | null {
    const m = raw.trim().match(/^([a-z])(\d{1,2})$/i);
    if (!m) return null;
    const x = m[1].toUpperCase().charCodeAt(0) - 65;
    const y = Number(m[2]) - 1;
    if (x < 0 || y < 0) return null;
    return { x, y };
}

export function coordEq(a: GridCoord, b: GridCoord): boolean {
    return a.x === b.x && a.y === b.y;
}

export function inBounds(grid: Pick<BattleGridState, 'width' | 'height'>, c: GridCoord): boolean {
    return c.x >= 0 && c.y >= 0 && c.x < grid.width && c.y < grid.height;
}

export function tileAt(grid: Pick<BattleGridState, 'width' | 'height' | 'rows'>, x: number, y: number): GridTile {
    if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) return '#';
    const ch = grid.rows[y]?.[x];
    if (ch === '#' || ch === 'O' || ch === '~' || ch === '=' || ch === 'T' || ch === 'F') return ch;
    return '.';
}

export function isTileWalkable(tile: GridTile): boolean {
    return tile === '.' || tile === '~' || tile === '=';
}

export function isTileDifficult(tile: GridTile): boolean {
    return tile === '~';
}

export function doesTileBlockLos(tile: GridTile): boolean {
    return tile === '#';
}

export function doesTileGrantCover(tile: GridTile): boolean {
    return tile === 'O' || tile === 'T' || tile === 'F';
}

/** 5e PHB grid distance in feet (Chebyshev: 1 square = 5 ft including diagonals). */
export function gridDistanceFt(a: GridCoord, b: GridCoord): number {
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * 5;
}

export function isFriendlySide(a: CombatantSide, b: CombatantSide): boolean {
    return (a === 'npc') === (b === 'npc');
}

// ── Speed Calculations ───────────────────────────────────────────────

export function getBaseCharacterSpeed(char: Pick<CampaignCharacter, 'race' | 'class' | 'level' | 'inventory'>): number {
    const race = (char.race ?? '').toLowerCase();
    let speed = 30;
    if (race.includes('dwarf') || race.includes('halfling') || race.includes('gnome')) {
        speed = 25;
    } else if (race.includes('wood elf')) {
        speed = 35;
    }
    // Barbarian L5+ Fast Movement (+10 ft while not wearing heavy armor)
    if ((char.class ?? '').toLowerCase() === 'barbarian' && (char.level || 1) >= 5) {
        const armorIdx = char.inventory?.equipped?.armor;
        const heavy = armorIdx ? getArmor(armorIdx)?.armor_category === 'Heavy' : false;
        if (!heavy) speed += 10;
    }
    return speed;
}

function applySpeedModifiers(baseSpeed: number, combatantId: string, state: GameState): number {
    if (
        hasCondition(state, combatantId, 'grappled')
        || hasCondition(state, combatantId, 'restrained')
        || hasCondition(state, combatantId, 'paralyzed')
        || hasCondition(state, combatantId, 'stunned')
        || hasCondition(state, combatantId, 'petrified')
        || hasCondition(state, combatantId, 'unconscious')
    ) {
        return 0;
    }
    let speed = baseSpeed;
    const effects = getActiveEffects(state, combatantId);
    for (const eff of effects) {
        if (eff.spell === 'fly') speed = Math.max(speed, 60);
        if (eff.spell === 'ray-of-frost' || eff.slowedNote?.includes('-10')) speed = Math.max(0, speed - 10);
    }
    if (effects.some(e => e.spell === 'haste')) speed *= 2;
    return speed;
}

export function getCharacterSpeed(char: CampaignCharacter, state: GameState): number {
    return applySpeedModifiers(getBaseCharacterSpeed(char), char.id, state);
}

export function getEnemySpeed(enemy: Enemy, state: GameState): number {
    const monster = enemy.srd_index ? getMonster(enemy.srd_index) : undefined;
    const base = monster?.speed?.walk ?? monster?.speed?.fly ?? monster?.speed?.swim ?? 30;
    return applySpeedModifiers(base, enemy.id, state);
}

export function getCombatantSpeed(
    combatantId: string,
    characters: CampaignCharacter[],
    combat: CombatState,
    state: GameState,
): number {
    const char = characters.find(c => c.id === combatantId);
    if (char) return getCharacterSpeed(char, state);
    const enemy = combat.enemies.find(e => e.id === combatantId);
    if (enemy) return getEnemySpeed(enemy, state);
    return combat.grid?.tokens[combatantId]?.speed ?? 30;
}

// ── Occupancy & Placement ────────────────────────────────────────────

export interface LivingCombatantMap {
    livingIds: Set<string>;
    sides: Map<string, CombatantSide>;
    names: Map<string, string>;
}

export function buildLivingCombatantMap(
    combat: CombatState,
    characters: CampaignCharacter[],
): LivingCombatantMap {
    const livingIds = new Set<string>();
    const sides = new Map<string, CombatantSide>();
    const names = new Map<string, string>();
    for (const entry of combat.initiative) {
        sides.set(entry.id, entry.type);
        names.set(entry.id, entry.name);
        if (entry.type === 'npc') {
            const enemy = combat.enemies.find(e => e.id === entry.id);
            if (enemy && enemy.hp > 0) livingIds.add(entry.id);
        } else {
            const char = characters.find(c => c.id === entry.id);
            if (char && char.died_at == null && (char.hp_current ?? char.hp_max ?? 1) > 0) {
                livingIds.add(entry.id);
            }
        }
    }
    return { livingIds, sides, names };
}

export function occupantAt(
    grid: BattleGridState,
    coord: GridCoord,
    livingIds: Set<string>,
    ignoreId?: string,
): string | null {
    for (const [id, pos] of Object.entries(grid.tokens)) {
        if (id === ignoreId || !livingIds.has(id)) continue;
        if (pos.x === coord.x && pos.y === coord.y) return id;
    }
    return null;
}

export function findNearestOpenTile(
    grid: Pick<BattleGridState, 'width' | 'height' | 'rows'>,
    anchor: GridCoord,
    occupied: Set<string>,
    requireAdjacent = false,
): GridCoord | null {
    const key = (c: GridCoord) => `${c.x},${c.y}`;
    const maxRadius = requireAdjacent ? 1 : Math.max(grid.width, grid.height);
    const candidates: GridCoord[] = [];
    for (let r = requireAdjacent ? 1 : 0; r <= maxRadius; r++) {
        for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
                const c = { x: anchor.x + dx, y: anchor.y + dy };
                if (!inBounds(grid, c)) continue;
                if (!isTileWalkable(tileAt(grid, c.x, c.y))) continue;
                if (occupied.has(key(c))) continue;
                candidates.push(c);
            }
        }
        if (candidates.length > 0) {
            // Prefer non-difficult terrain, then Euclidean closeness.
            candidates.sort((a, b) => {
                const da = isTileDifficult(tileAt(grid, a.x, a.y)) ? 1 : 0;
                const db = isTileDifficult(tileAt(grid, b.x, b.y)) ? 1 : 0;
                if (da !== db) return da - db;
                const distA = (a.x - anchor.x) ** 2 + (a.y - anchor.y) ** 2;
                const distB = (b.x - anchor.x) ** 2 + (b.y - anchor.y) ** 2;
                return distA - distB;
            });
            return candidates[0];
        }
    }
    return null;
}

/**
 * Initialize live `BattleGridState` from a template at combat start.
 * If combat was initiated by an out-of-combat melee attack (`opener`), the
 * initiating character starts adjacent to their target (they walked up to strike).
 */
export function initBattleGrid(
    template: BattleGridTemplate,
    characters: CampaignCharacter[],
    enemies: Enemy[],
    state: GameState,
    opener?: { attackerId: string; targetId: string; melee: boolean },
): BattleGridState {
    const grid: BattleGridState = {
        width: template.width,
        height: template.height,
        rows: [...template.rows],
        theme: template.theme,
        ...(template.background ? { background: template.background } : {}),
        landmarks: template.landmarks.map(l => ({ ...l })),
        tokens: {},
    };
    const occupied = new Set<string>();
    const claim = (preferred: GridCoord, fallback: GridCoord): GridCoord => {
        const chosen = findNearestOpenTile(grid, preferred, occupied)
            ?? findNearestOpenTile(grid, fallback, occupied)
            ?? { x: 0, y: 0 };
        occupied.add(`${chosen.x},${chosen.y}`);
        return chosen;
    };

    // Place enemies first (named NPC anchors take priority so NPCs start at their stations).
    const enemyDefault = template.spawns.enemies[0] ?? { x: Math.floor(grid.width * 0.7), y: Math.floor(grid.height / 2) };
    enemies.forEach((enemy, i) => {
        const npcAnchor = enemy.npcId ? template.spawns.npcs?.[enemy.npcId] : undefined;
        const preferred = npcAnchor ?? template.spawns.enemies[i] ?? enemyDefault;
        const pos = claim(preferred, enemyDefault);
        grid.tokens[enemy.id] = { x: pos.x, y: pos.y, speed: getEnemySpeed(enemy, state) };
    });

    // Place party members.
    const partyDefault = template.spawns.party[0] ?? { x: 2, y: Math.floor(grid.height / 2) };
    characters.forEach((char, i) => {
        if (char.died_at != null) return;
        let preferred = template.spawns.party[i] ?? partyDefault;
        if (opener?.melee && opener.attackerId === char.id && grid.tokens[opener.targetId]) {
            const targetPos = grid.tokens[opener.targetId];
            const adj = findNearestOpenTile(grid, targetPos, occupied, true);
            if (adj) preferred = adj;
        }
        const pos = claim(preferred, partyDefault);
        grid.tokens[char.id] = { x: pos.x, y: pos.y, speed: getCharacterSpeed(char, state) };
    });

    return grid;
}

/** Place an enemy/NPC who joins an ongoing grid fight. */
export function placeJoinedEnemyOnGrid(
    grid: BattleGridState,
    template: BattleGridTemplate | undefined,
    enemy: Enemy,
    livingIds: Set<string>,
    state: GameState,
): GridCoord {
    const occupied = new Set<string>();
    for (const [id, pos] of Object.entries(grid.tokens)) {
        if (livingIds.has(id)) occupied.add(`${pos.x},${pos.y}`);
    }
    const npcAnchor = enemy.npcId ? template?.spawns.npcs?.[enemy.npcId] : undefined;
    const fallback = template?.spawns.enemies[0] ?? { x: Math.floor(grid.width * 0.7), y: Math.floor(grid.height / 2) };
    const pos = findNearestOpenTile(grid, npcAnchor ?? fallback, occupied) ?? fallback;
    grid.tokens[enemy.id] = { x: pos.x, y: pos.y, speed: getEnemySpeed(enemy, state) };
    return pos;
}

// ── A* Pathfinding ───────────────────────────────────────────────────

const DIRS_8: GridCoord[] = [
    { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 },
    { x: 1, y: 1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: -1, y: -1 },
];

export interface GridPathResult {
    /** Full path including start (`path[0]`) and end (`path[path.length - 1]`). */
    path: GridCoord[];
    /** Total movement cost in feet. */
    costFt: number;
}

/** Movement cost (in feet) for `moverId` to step from `from` into `to`, or `Infinity` if illegal. */
export function stepCostFt(
    grid: BattleGridState,
    from: GridCoord,
    to: GridCoord,
    moverId: string,
    moverSide: CombatantSide,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
    allowEndOnOccupied = false,
    isGoal = false,
): number {
    if (!inBounds(grid, to)) return Infinity;
    const tile = tileAt(grid, to.x, to.y);
    if (!isTileWalkable(tile)) return Infinity;

    // Prevent diagonal corner-cutting between two impassable tiles.
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (dx !== 0 && dy !== 0) {
        const adjA = tileAt(grid, from.x + dx, from.y);
        const adjB = tileAt(grid, from.x, from.y + dy);
        if (!isTileWalkable(adjA) && !isTileWalkable(adjB)) return Infinity;
    }

    const occ = occupantAt(grid, to, livingIds, moverId);
    if (occ) {
        if (isGoal && !allowEndOnOccupied) return Infinity;
        const occSide = sides.get(occ) ?? 'npc';
        if (!isFriendlySide(moverSide, occSide)) return Infinity;
        // 5e: moving through an ally's space counts as difficult terrain.
        return 10;
    }

    return isTileDifficult(tile) ? 10 : 5;
}

/**
 * Shortest legal 5e path from `start` to `goal` using A*.
 * Returns `null` if no legal path exists.
 */
export function findGridPath(
    grid: BattleGridState,
    start: GridCoord,
    goal: GridCoord,
    moverId: string,
    moverSide: CombatantSide,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
): GridPathResult | null {
    if (!inBounds(grid, start) || !inBounds(grid, goal)) return null;
    if (coordEq(start, goal)) return { path: [start], costFt: 0 };
    if (!isTileWalkable(tileAt(grid, goal.x, goal.y))) return null;
    if (occupantAt(grid, goal, livingIds, moverId)) return null;

    const key = (c: GridCoord) => `${c.x},${c.y}`;
    const startKey = key(start);
    const goalKey = key(goal);

    const gScore = new Map<string, number>([[startKey, 0]]);
    const fScore = new Map<string, number>([[startKey, gridDistanceFt(start, goal)]]);
    const cameFrom = new Map<string, GridCoord>();
    const open = new Map<string, GridCoord>([[startKey, start]]);
    const closed = new Set<string>();

    while (open.size > 0) {
        // Pick lowest fScore node (tie-break by Euclidean distance to goal for natural paths).
        let bestKey = '';
        let bestF = Infinity;
        let bestEuclid = Infinity;
        for (const [k, c] of open) {
            const f = fScore.get(k) ?? Infinity;
            const e = (c.x - goal.x) ** 2 + (c.y - goal.y) ** 2;
            if (f < bestF || (f === bestF && e < bestEuclid)) {
                bestF = f;
                bestEuclid = e;
                bestKey = k;
            }
        }
        const current = open.get(bestKey)!;
        if (bestKey === goalKey) {
            const path: GridCoord[] = [current];
            let curKey = bestKey;
            while (cameFrom.has(curKey)) {
                const prev = cameFrom.get(curKey)!;
                path.unshift(prev);
                curKey = key(prev);
            }
            return { path, costFt: gScore.get(goalKey) ?? 0 };
        }
        open.delete(bestKey);
        closed.add(bestKey);

        const curG = gScore.get(bestKey) ?? Infinity;
        for (const dir of DIRS_8) {
            const next = { x: current.x + dir.x, y: current.y + dir.y };
            const nKey = key(next);
            if (closed.has(nKey)) continue;
            const step = stepCostFt(grid, current, next, moverId, moverSide, livingIds, sides, false, nKey === goalKey);
            if (!Number.isFinite(step)) continue;
            const tentativeG = curG + step;
            if (tentativeG < (gScore.get(nKey) ?? Infinity)) {
                cameFrom.set(nKey, current);
                gScore.set(nKey, tentativeG);
                fScore.set(nKey, tentativeG + gridDistanceFt(next, goal));
                open.set(nKey, next);
            }
        }
    }
    return null;
}

/**
 * Truncate a path to the furthest valid unoccupied tile reachable within `budgetFt`.
 */
export function truncatePathToBudget(
    grid: BattleGridState,
    fullPath: GridCoord[],
    moverId: string,
    moverSide: CombatantSide,
    budgetFt: number,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
): GridPathResult {
    if (fullPath.length <= 1 || budgetFt < 5) {
        return { path: fullPath.slice(0, 1), costFt: 0 };
    }
    let cost = 0;
    let bestIndex = 0;
    let bestCost = 0;
    for (let i = 1; i < fullPath.length; i++) {
        const step = stepCostFt(grid, fullPath[i - 1], fullPath[i], moverId, moverSide, livingIds, sides, true, false);
        if (!Number.isFinite(step) || cost + step > budgetFt) break;
        cost += step;
        // Can only stop on an unoccupied tile.
        if (!occupantAt(grid, fullPath[i], livingIds, moverId)) {
            bestIndex = i;
            bestCost = cost;
        }
    }
    return { path: fullPath.slice(0, bestIndex + 1), costFt: bestCost };
}

/** Compute every tile reachable within `budgetFt` (Dijkstra flood-fill, used for UI highlights & AI). */
export function computeReachableTiles(
    grid: BattleGridState,
    start: GridCoord,
    moverId: string,
    moverSide: CombatantSide,
    budgetFt: number,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
): Map<string, { coord: GridCoord; costFt: number }> {
    const result = new Map<string, { coord: GridCoord; costFt: number }>();
    if (!inBounds(grid, start) || budgetFt < 5) return result;
    const key = (c: GridCoord) => `${c.x},${c.y}`;
    const dist = new Map<string, number>([[key(start), 0]]);
    const queue: { coord: GridCoord; cost: number }[] = [{ coord: start, cost: 0 }];

    while (queue.length > 0) {
        queue.sort((a, b) => a.cost - b.cost);
        const { coord, cost } = queue.shift()!;
        const cKey = key(coord);
        if (cost > (dist.get(cKey) ?? Infinity)) continue;
        for (const dir of DIRS_8) {
            const next = { x: coord.x + dir.x, y: coord.y + dir.y };
            const step = stepCostFt(grid, coord, next, moverId, moverSide, livingIds, sides, true, false);
            if (!Number.isFinite(step)) continue;
            const nextCost = cost + step;
            if (nextCost > budgetFt) continue;
            const nKey = key(next);
            if (nextCost < (dist.get(nKey) ?? Infinity)) {
                dist.set(nKey, nextCost);
                queue.push({ coord: next, cost: nextCost });
                if (!occupantAt(grid, next, livingIds, moverId)) {
                    result.set(nKey, { coord: next, costFt: nextCost });
                }
            }
        }
    }
    return result;
}

// ── Line of Sight & Cover ────────────────────────────────────────────

/** Return intermediate grid squares crossed by the segment from `a` center to `b` center (excluding endpoints). */
export function raycastIntermediateTiles(a: GridCoord, b: GridCoord): GridCoord[] {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const steps = Math.max(Math.abs(dx), Math.abs(dy)) * 4;
    if (steps === 0) return [];
    const seen = new Set<string>();
    const out: GridCoord[] = [];
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const x = Math.floor(a.x + 0.5 + dx * t);
        const y = Math.floor(a.y + 0.5 + dy * t);
        if ((x === a.x && y === a.y) || (x === b.x && y === b.y)) continue;
        const k = `${x},${y}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ x, y });
    }
    return out;
}

export interface LosCoverResult {
    los: boolean;
    cover: CoverLevel;
    coverBonus: number;
    blocker?: string;
}

/**
 * Check 5e line of sight and cover between `attackerPos` and `targetPos`.
 * - `#` walls block line of sight (`los: false`).
 * - `O`/`T`/`F` obstacles or intervening living creatures grant Half Cover (+2 AC / +2 DEX save).
 * - Adjacent creatures (≤5 ft) ignore intervening obstacle cover.
 */
export function checkLineOfSightAndCover(
    grid: BattleGridState,
    attackerPos: GridCoord,
    targetPos: GridCoord,
    livingIds: Set<string>,
    ignoreIds: string[] = [],
): LosCoverResult {
    if (gridDistanceFt(attackerPos, targetPos) <= 5) {
        return { los: true, cover: 'none', coverBonus: 0 };
    }
    const ignore = new Set(ignoreIds);
    const cells = raycastIntermediateTiles(attackerPos, targetPos);
    let cover: CoverLevel = 'none';
    let coverReason: string | undefined;

    for (const c of cells) {
        const tile = tileAt(grid, c.x, c.y);
        if (doesTileBlockLos(tile)) {
            return { los: false, cover: 'none', coverBonus: 0, blocker: `a wall at ${formatCoord(c)}` };
        }
        if (doesTileGrantCover(tile)) {
            cover = 'half';
            coverReason = `cover at ${formatCoord(c)}`;
        } else {
            for (const [id, pos] of Object.entries(grid.tokens)) {
                if (ignore.has(id) || !livingIds.has(id)) continue;
                if (pos.x === c.x && pos.y === c.y) {
                    cover = 'half';
                    coverReason = 'an intervening creature';
                    break;
                }
            }
        }
    }

    return {
        los: true,
        cover,
        coverBonus: cover === 'half' ? 2 : 0,
        ...(coverReason ? { blocker: coverReason } : {}),
    };
}

// ── Weapon, Monster & Spell Ranges ───────────────────────────────────

export interface WeaponRangeInfo {
    isRanged: boolean;
    reachFt: number;
    normalFt: number;
    longFt: number;
    thrownNormalFt?: number;
    thrownLongFt?: number;
}

export function getCharacterWeaponRange(char: CampaignCharacter): WeaponRangeInfo {
    const weaponIdx = char.inventory?.equipped?.weapon;
    const weapon = weaponIdx ? getWeapon(weaponIdx) : undefined;
    if (!weapon) {
        return { isRanged: false, reachFt: 5, normalFt: 5, longFt: 5 };
    }
    if (weapon.weapon_range === 'Ranged') {
        const normalFt = weapon.range?.normal ?? 80;
        const longFt = weapon.range?.long ?? normalFt * 4;
        return { isRanged: true, reachFt: 5, normalFt, longFt };
    }
    const hasReach = weapon.properties?.some(p => p.toLowerCase() === 'reach') ?? false;
    const reachFt = hasReach ? 10 : 5;
    return {
        isRanged: false,
        reachFt,
        normalFt: reachFt,
        longFt: reachFt,
        ...(weapon.thrown_range ? { thrownNormalFt: weapon.thrown_range.normal, thrownLongFt: weapon.thrown_range.long } : {}),
    };
}

export function getMonsterActionRange(action?: SrdMonsterAction): WeaponRangeInfo {
    if (!action?.desc) return { isRanged: false, reachFt: 5, normalFt: 5, longFt: 5 };
    const desc = action.desc;
    const isRanged = /ranged\s+(weapon|spell)\s+attack/i.test(desc);
    const reachMatch = desc.match(/reach\s+(\d+)\s*ft/i);
    const rangeMatch = desc.match(/range\s+(\d+)\s*\/\s*(\d+)\s*ft/i);
    if (isRanged && rangeMatch) {
        return { isRanged: true, reachFt: 5, normalFt: Number(rangeMatch[1]), longFt: Number(rangeMatch[2]) };
    }
    const reachFt = reachMatch ? Number(reachMatch[1]) : 5;
    return {
        isRanged: false,
        reachFt,
        normalFt: reachFt,
        longFt: reachFt,
        ...(rangeMatch ? { thrownNormalFt: Number(rangeMatch[1]), thrownLongFt: Number(rangeMatch[2]) } : {}),
    };
}

export function parseSpellRangeFt(rangeStr?: string): number {
    if (!rangeStr) return 60;
    const s = rangeStr.trim().toLowerCase();
    if (s.startsWith('self')) return 0;
    if (s.startsWith('touch')) return 5;
    if (s.includes('sight') || s.includes('unlimited')) return 9999;
    const ft = s.match(/(\d+)\s*(?:feet|foot|ft)/);
    if (ft) return Number(ft[1]);
    const miles = s.match(/(\d+)\s*mile/);
    if (miles) return Number(miles[1]) * 5280;
    return 60;
}

export function hasHostileWithin5Ft(
    grid: BattleGridState,
    attackerId: string,
    attackerSide: CombatantSide,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
    state: GameState,
): boolean {
    const pos = grid.tokens[attackerId];
    if (!pos) return false;
    for (const id of livingIds) {
        if (id === attackerId) continue;
        const side = sides.get(id) ?? 'npc';
        if (isFriendlySide(attackerSide, side)) continue;
        if (isIncapacitated(state, id)) continue;
        const other = grid.tokens[id];
        if (other && gridDistanceFt(pos, other) <= 5) return true;
    }
    return false;
}

// ── Opportunity Attacks ──────────────────────────────────────────────

/**
 * Find every living, non-incapacitated hostile combatant whose melee reach
 * `mover` is leaving when stepping from `from` to `to`.
 */
export function findOpportunityAttackersForStep(
    grid: BattleGridState,
    from: GridCoord,
    to: GridCoord,
    moverId: string,
    moverSide: CombatantSide,
    characters: CampaignCharacter[],
    combat: CombatState,
    state: GameState,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
    canReact: (id: string) => boolean,
): string[] {
    if (combat.disengaged?.includes(moverId)) return [];
    const triggered: string[] = [];
    for (const id of livingIds) {
        if (id === moverId) continue;
        const side = sides.get(id) ?? 'npc';
        if (isFriendlySide(moverSide, side)) continue;
        if (isIncapacitated(state, id)) continue;
        if (!canReact(id)) continue;
        const watcherPos = grid.tokens[id];
        if (!watcherPos) continue;

        let reachFt = 5;
        const pc = characters.find(c => c.id === id);
        if (pc) {
            reachFt = getCharacterWeaponRange(pc).reachFt;
        } else {
            const enemy = combat.enemies.find(e => e.id === id);
            const monster = enemy?.srd_index ? getMonster(enemy.srd_index) : undefined;
            const meleeAct = monster?.actions?.find(a => /melee/i.test(a.desc));
            if (meleeAct) reachFt = getMonsterActionRange(meleeAct).reachFt;
        }

        if (gridDistanceFt(watcherPos, from) <= reachFt && gridDistanceFt(watcherPos, to) > reachFt) {
            triggered.push(id);
        }
    }
    return triggered;
}

// ── AoE Spell Shape Geometry ─────────────────────────────────────────

export function normalizeAoeShape(raw: string): AoeShape {
    const s = raw.toLowerCase().trim();
    if (s === 'cone' || s === 'sphere' || s === 'cube' || s === 'line' || s === 'cylinder') return s;
    return 'sphere';
}

/**
 * Compute all grid tiles covered by a 5e AoE spell shape.
 * Walls (`#`) block the spread from the template origin.
 */
export function computeAoeTiles(
    grid: BattleGridState,
    shape: AoeShape,
    sizeFt: number,
    casterPos: GridCoord,
    targetPoint: GridCoord,
    isSelfOrigin: boolean,
): { origin: GridCoord; tiles: GridCoord[] } {
    const tiles: GridCoord[] = [];
    const origin = (shape === 'cone' || shape === 'line' || isSelfOrigin) ? casterPos : targetPoint;
    const isBlockedByWall = (from: GridCoord, to: GridCoord) => {
        if (tileAt(grid, to.x, to.y) === '#') return true;
        return raycastIntermediateTiles(from, to).some(c => doesTileBlockLos(tileAt(grid, c.x, c.y)));
    };

    if (shape === 'sphere' || shape === 'cylinder') {
        const radiusSq = Math.max(1, Math.round(sizeFt / 5));
        for (let y = Math.max(0, origin.y - radiusSq); y <= Math.min(grid.height - 1, origin.y + radiusSq); y++) {
            for (let x = Math.max(0, origin.x - radiusSq); x <= Math.min(grid.width - 1, origin.x + radiusSq); x++) {
                // Euclidean circle feels much more authentic for Fireball / Sleep than a square.
                const distFt = Math.hypot(x - origin.x, y - origin.y) * 5;
                if (distFt <= sizeFt + 0.5 && !isBlockedByWall(origin, { x, y })) {
                    tiles.push({ x, y });
                }
            }
        }
        return { origin, tiles };
    }

    if (shape === 'cube') {
        const sideSquares = Math.max(1, Math.round(sizeFt / 5));
        let minX: number;
        let minY: number;
        if (isSelfOrigin) {
            // Self-origin cube (e.g. Thunderwave 15 ft cube): adjacent to caster toward targetPoint.
            const dx = targetPoint.x - casterPos.x;
            const dy = targetPoint.y - casterPos.y;
            const half = Math.floor(sideSquares / 2);
            if (Math.abs(dx) >= Math.abs(dy)) {
                minX = dx >= 0 ? casterPos.x + 1 : casterPos.x - sideSquares;
                minY = casterPos.y - half;
            } else {
                minX = casterPos.x - half;
                minY = dy >= 0 ? casterPos.y + 1 : casterPos.y - sideSquares;
            }
        } else {
            const half = Math.floor(sideSquares / 2);
            minX = targetPoint.x - half;
            minY = targetPoint.y - half;
        }
        for (let y = minY; y < minY + sideSquares; y++) {
            for (let x = minX; x < minX + sideSquares; x++) {
                const c = { x, y };
                if (!inBounds(grid, c)) continue;
                if (isSelfOrigin && coordEq(c, casterPos)) continue;
                if (!isBlockedByWall(origin, c)) tiles.push(c);
            }
        }
        return { origin, tiles };
    }

    if (shape === 'cone') {
        // 5e cone: originates from caster, width at distance d equals d (half-angle ~26.6°; 32° catches clean grid diagonals).
        const dx = targetPoint.x - casterPos.x;
        const dy = targetPoint.y - casterPos.y;
        const aimAngle = (dx === 0 && dy === 0) ? 0 : Math.atan2(dy, dx);
        const maxSq = Math.max(1, Math.round(sizeFt / 5));
        const maxHalfAngle = (32 * Math.PI) / 180;
        for (let y = Math.max(0, casterPos.y - maxSq); y <= Math.min(grid.height - 1, casterPos.y + maxSq); y++) {
            for (let x = Math.max(0, casterPos.x - maxSq); x <= Math.min(grid.width - 1, casterPos.x + maxSq); x++) {
                if (x === casterPos.x && y === casterPos.y) continue;
                const d = Math.hypot(x - casterPos.x, y - casterPos.y) * 5;
                if (d > sizeFt + 0.5) continue;
                const angle = Math.atan2(y - casterPos.y, x - casterPos.x);
                let diff = Math.abs(angle - aimAngle);
                if (diff > Math.PI) diff = 2 * Math.PI - diff;
                if (diff <= maxHalfAngle && !isBlockedByWall(casterPos, { x, y })) {
                    tiles.push({ x, y });
                }
            }
        }
        return { origin: casterPos, tiles };
    }

    // Line (e.g. Lightning Bolt 100 ft line, 5 ft wide)
    const dx = targetPoint.x - casterPos.x;
    const dy = targetPoint.y - casterPos.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx === 0 && dy === 0 ? 1 : dx / len;
    const uy = dx === 0 && dy === 0 ? 0 : dy / len;
    const maxSteps = Math.max(1, Math.round(sizeFt / 5)) * 4;
    const seen = new Set<string>();
    for (let i = 1; i <= maxSteps; i++) {
        const t = i / 4;
        if (t * 5 > sizeFt + 0.5) break;
        const x = Math.floor(casterPos.x + 0.5 + ux * t);
        const y = Math.floor(casterPos.y + 0.5 + uy * t);
        const c = { x, y };
        if (!inBounds(grid, c)) break;
        if (coordEq(c, casterPos)) continue;
        if (doesTileBlockLos(tileAt(grid, x, y))) break;
        const k = `${x},${y}`;
        if (!seen.has(k)) {
            seen.add(k);
            tiles.push(c);
        }
    }
    return { origin: casterPos, tiles };
}

// ── Natural-Language Destination Resolution ──────────────────────────

function landmarkTiles(l: GridLandmark): GridCoord[] {
    const out: GridCoord[] = [];
    const w = l.w ?? 1;
    const h = l.h ?? 1;
    for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
            out.push({ x: l.x + dx, y: l.y + dy });
        }
    }
    return out;
}

function findLandmark(grid: BattleGridState, query: string): GridLandmark | undefined {
    const q = query.toLowerCase();
    // Exact or longest substring match against landmark id or name
    const sorted = [...grid.landmarks].sort((a, b) => b.name.length - a.name.length);
    for (const l of sorted) {
        const idWords = l.id.replace(/_/g, ' ').toLowerCase();
        const nameLower = l.name.toLowerCase();
        if (q.includes(nameLower) || q.includes(idWords)) return l;
        // Also match distinctive single words (e.g. "well", "forge", "bridge", "mill", "cart", "square")
        for (const word of nameLower.split(/\s+/)) {
            if (word.length >= 4 && !['village', 'stone', 'wooden', 'creek', 'west', 'east', 'north', 'south', 'brin'].includes(word) && q.includes(word)) {
                return l;
            }
        }
    }
    if (q.includes('creek') || q.includes('stream') || q.includes('water')) {
        return grid.landmarks.find(l => l.id.includes('creek') || l.name.toLowerCase().includes('creek'));
    }
    if (q.includes('smithy') || q.includes('anvil') || q.includes('forge')) {
        return grid.landmarks.find(l => l.id.includes('forge') || l.name.toLowerCase().includes('forge'));
    }
    return undefined;
}

export interface MoveIntentResult {
    goal?: GridCoord;
    label?: string;
    error?: string;
}

/**
 * Resolve natural-language movement intent (coordinate, landmark, creature,
 * retreat, or compass direction + distance) into a concrete legal goal tile.
 */
export function resolveMoveIntent(
    grid: BattleGridState,
    moverId: string,
    moverSide: CombatantSide,
    destination: string,
    budgetFt: number,
    livingIds: Set<string>,
    sides: Map<string, CombatantSide>,
    names: Map<string, string>,
): MoveIntentResult {
    const start = grid.tokens[moverId];
    if (!start) return { error: 'This combatant is not positioned on the tactical grid.' };
    const raw = destination.trim();
    if (!raw) return { error: 'Specify where to move (e.g. "F5", "behind the well", "next to Brin", "away from Brin", or "east 15ft").' };
    const lower = raw.toLowerCase();

    // 1. Explicit coordinate (e.g. "E5" or "move to E5")
    const coordMatch = raw.match(/\b([A-Za-z]\d{1,2})\b/);
    if (coordMatch) {
        const parsed = parseCoord(coordMatch[1]);
        if (parsed) {
            if (!inBounds(grid, parsed)) {
                return { error: `${formatCoord(parsed)} is outside the ${grid.width}×${grid.height} grid (A1–${formatCoord({ x: grid.width - 1, y: grid.height - 1 })}).` };
            }
            if (!isTileWalkable(tileAt(grid, parsed.x, parsed.y))) {
                return { error: `${formatCoord(parsed)} is blocked terrain. Choose an adjacent open square or a landmark name.` };
            }
            const occ = occupantAt(grid, parsed, livingIds, moverId);
            if (occ) {
                return { error: `${formatCoord(parsed)} is occupied by ${names.get(occ) ?? 'another creature'}. Choose an adjacent open square.` };
            }
            return { goal: parsed, label: formatCoord(parsed) };
        }
    }

    // Helper: list hostile positions
    const hostilePositions: GridCoord[] = [];
    for (const id of livingIds) {
        if (id === moverId) continue;
        if (!isFriendlySide(moverSide, sides.get(id) ?? 'npc') && grid.tokens[id]) {
            hostilePositions.push(grid.tokens[id]);
        }
    }
    const nearestHostile = (from: GridCoord): GridCoord | undefined =>
        hostilePositions.slice().sort((a, b) => gridDistanceFt(from, a) - gridDistanceFt(from, b))[0];

    const pickBestCandidate = (
        candidates: GridCoord[],
        scoreFn: (c: GridCoord, pathCost: number) => number,
    ): GridCoord | null => {
        let best: GridCoord | null = null;
        let bestScore = -Infinity;
        for (const c of candidates) {
            if (!inBounds(grid, c) || !isTileWalkable(tileAt(grid, c.x, c.y))) continue;
            if (occupantAt(grid, c, livingIds, moverId)) continue;
            const path = findGridPath(grid, start, c, moverId, moverSide, livingIds, sides);
            if (!path) continue;
            const s = scoreFn(c, path.costFt);
            if (s > bestScore) {
                bestScore = s;
                best = c;
            }
        }
        return best;
    };

    // 2. Retreat / move away ("away from Brin", "back away", "retreat", "fall back")
    const isRetreat = /\b(away|retreat|fall back|back up|back away|flee|kite)\b/.test(lower);
    if (isRetreat) {
        let threatPos = nearestHostile(start);
        for (const id of livingIds) {
            const n = (names.get(id) ?? '').toLowerCase();
            if (n && lower.includes(n.split(' ')[0]) && id !== moverId && grid.tokens[id]) {
                threatPos = grid.tokens[id];
                break;
            }
        }
        const reachable = computeReachableTiles(grid, start, moverId, moverSide, budgetFt, livingIds, sides);
        const candidates = [...reachable.values()].map(v => v.coord);
        if (candidates.length === 0) return { error: 'No reachable open squares left this turn.' };
        let best = candidates[0];
        let bestScore = -Infinity;
        for (const c of candidates) {
            const dist = threatPos ? gridDistanceFt(c, threatPos) : gridDistanceFt(c, start);
            const coverBonus = threatPos
                ? (checkLineOfSightAndCover(grid, threatPos, c, livingIds, [moverId]).cover !== 'none' ? 12 : 0)
                : 0;
            const score = dist + coverBonus;
            if (score > bestScore) {
                bestScore = score;
                best = c;
            }
        }
        return { goal: best, label: formatCoord(best) };
    }

    // 3. Landmark ("behind the well", "to the bridge", "near Brin's forge", "by the old mill")
    const landmark = findLandmark(grid, lower);
    if (landmark) {
        const lTiles = landmarkTiles(landmark);
        const wantCover = /\b(behind|cover|hide)\b/.test(lower);
        const adjacentSet = new Map<string, GridCoord>();
        for (const lt of lTiles) {
            // If the landmark itself is walkable (like village square or bridge), include it unless asking for cover behind it.
            if (!wantCover && isTileWalkable(tileAt(grid, lt.x, lt.y))) {
                adjacentSet.set(`${lt.x},${lt.y}`, lt);
            }
            for (const dir of DIRS_8) {
                const n = { x: lt.x + dir.x, y: lt.y + dir.y };
                if (inBounds(grid, n) && isTileWalkable(tileAt(grid, n.x, n.y))) {
                    adjacentSet.set(`${n.x},${n.y}`, n);
                }
            }
        }
        const threat = nearestHostile(start);
        const goal = pickBestCandidate([...adjacentSet.values()], (c, cost) => {
            let score = -cost;
            if (wantCover && threat) {
                const los = checkLineOfSightAndCover(grid, threat, c, livingIds, [moverId]);
                if (!los.los) score += 80;
                else if (los.cover !== 'none') score += 50;
                score += gridDistanceFt(c, threat) * 0.5;
            }
            return score;
        });
        if (goal) return { goal, label: `${landmark.name} (${formatCoord(goal)})` };
    }

    // 4. Creature target ("next to Brin", "up to Elder Maren", "toward Goblin 1", "adjacent to Aria")
    let matchedCreatureId: string | null = null;
    let bestNameLen = 0;
    for (const id of livingIds) {
        if (id === moverId) continue;
        const name = (names.get(id) ?? '').toLowerCase();
        if (!name) continue;
        const firstWord = name.split(/\s+/)[0];
        if (lower.includes(name) && name.length > bestNameLen) {
            matchedCreatureId = id;
            bestNameLen = name.length;
        } else if (firstWord.length >= 3 && lower.includes(firstWord) && firstWord.length > bestNameLen) {
            matchedCreatureId = id;
            bestNameLen = firstWord.length;
        }
    }
    if (matchedCreatureId && grid.tokens[matchedCreatureId]) {
        const tPos = grid.tokens[matchedCreatureId];
        const tName = names.get(matchedCreatureId) ?? 'target';
        // Already adjacent?
        if (gridDistanceFt(start, tPos) <= 5) {
            return { goal: start, label: `already adjacent to ${tName} (${formatCoord(start)})` };
        }
        const adjCandidates = DIRS_8.map(d => ({ x: tPos.x + d.x, y: tPos.y + d.y }));
        const goal = pickBestCandidate(adjCandidates, (_c, cost) => -cost);
        if (goal) return { goal, label: `next to ${tName} (${formatCoord(goal)})` };
        return { error: `No open adjacent square around ${tName} (${formatCoord(tPos)}).` };
    }

    // 5. Compass direction + optional distance ("north", "east 15ft", "2 squares southwest")
    let dirX = 0;
    let dirY = 0;
    if (/\b(north|up)\b|north/.test(lower)) dirY -= 1;
    if (/\b(south|down)\b|south/.test(lower)) dirY += 1;
    if (/\b(east|right)\b|east/.test(lower)) dirX += 1;
    if (/\b(west|left)\b|west/.test(lower)) dirX -= 1;
    if (dirX !== 0 || dirY !== 0) {
        const ftMatch = lower.match(/(\d+)\s*(?:ft|feet|foot)/);
        const sqMatch = lower.match(/(\d+)\s*(?:sq|squares?|tiles?)/);
        const wantedFt = ftMatch ? Number(ftMatch[1]) : sqMatch ? Number(sqMatch[1]) * 5 : budgetFt;
        const steps = Math.max(1, Math.min(Math.floor(wantedFt / 5), Math.floor(budgetFt / 5)));
        let target: GridCoord = { ...start };
        for (let s = 1; s <= steps; s++) {
            const candidate = { x: start.x + dirX * s, y: start.y + dirY * s };
            if (!inBounds(grid, candidate) || !isTileWalkable(tileAt(grid, candidate.x, candidate.y))) break;
            if (!occupantAt(grid, candidate, livingIds, moverId)) target = candidate;
        }
        if (coordEq(target, start)) {
            return { error: `Blocked in that direction from ${formatCoord(start)}. Try another direction, landmark, or coordinate.` };
        }
        return { goal: target, label: formatCoord(target) };
    }

    return {
        error: `Couldn't understand destination "${raw}". Use a coordinate (e.g. "F5"), a landmark (${grid.landmarks.map(l => l.name).join(', ')}), a creature ("next to Brin" / "away from Brin"), or a direction ("east 15ft").`,
    };
}

// ── DM State Note Formatter ──────────────────────────────────────────

/**
 * Compact ASCII tactical map + token/landmark summary for `<game-state>`.
 * Designed to stay small (~200–300 tokens) while giving the DM exact sightlines,
 * coordinates, distances, cover, and remaining movement/action state.
 */
export function formatGridForStateNote(
    combat: CombatState,
    characters: CampaignCharacter[],
    state: GameState,
): string[] {
    const grid = combat.grid;
    if (!grid) return [];
    const { livingIds, sides } = buildLivingCombatantMap(combat, characters);
    const lines: string[] = [];

    // Assign compact single-char symbols for the ASCII map
    const symbolById = new Map<string, string>();
    const posToSymbol = new Map<string, string>();
    let pcIdx = 1;
    let enemyCharCode = 97; // 'a', 'b', 'c'...
    for (const entry of combat.initiative) {
        if (!livingIds.has(entry.id)) continue;
        const pos = grid.tokens[entry.id];
        if (!pos) continue;
        const sym = entry.type === 'npc'
            ? String.fromCharCode(enemyCharCode++)
            : String(pcIdx++);
        symbolById.set(entry.id, sym);
        posToSymbol.set(`${pos.x},${pos.y}`, sym);
    }

    const cols = Array.from({ length: grid.width }, (_, i) => String.fromCharCode(65 + i)).join('');
    lines.push(`Tactical Grid (${grid.width}x${grid.height}, 5ft/sq; . open, # wall, O cover+2AC, ~ difficult 10ft, = bridge, T tree, F hearth):`);
    lines.push(`   ${cols}`);
    for (let y = 0; y < grid.height; y++) {
        let rowStr = '';
        for (let x = 0; x < grid.width; x++) {
            rowStr += posToSymbol.get(`${x},${y}`) ?? tileAt(grid, x, y);
        }
        lines.push(`${String(y + 1).padStart(2, ' ')} ${rowStr}`);
    }

    // Current turn movement/action summary
    const current = combat.initiative[combat.currentTurn];
    if (current) {
        const moveLeft = combat.movementRemaining ?? getCombatantSpeed(current.id, characters, combat, state);
        const actState = combat.actionUsed ? 'Action USED' : 'Action ready';
        const bonusState = combat.bonusActionUsed ? 'Bonus USED' : 'Bonus ready';
        lines.push(`Turn budget (${current.name}): ${moveLeft}ft movement left, ${actState}, ${bonusState}.`);
    }

    // Token positions & distances from active combatant
    const currentPos = current ? grid.tokens[current.id] : undefined;
    const posEntries: string[] = [];
    for (const entry of combat.initiative) {
        if (!livingIds.has(entry.id)) continue;
        const pos = grid.tokens[entry.id];
        if (!pos) continue;
        const sym = symbolById.get(entry.id) ?? '?';
        let distNote = '';
        if (current && entry.id !== current.id && currentPos) {
            const d = gridDistanceFt(currentPos, pos);
            const los = checkLineOfSightAndCover(grid, currentPos, pos, livingIds, [current.id, entry.id]);
            const losTag = !los.los ? ', NO LOS' : los.cover !== 'none' ? ', half cover' : '';
            distNote = ` (${d}ft${losTag})`;
        }
        posEntries.push(`[${sym}] ${entry.name} @${formatCoord(pos)}${distNote}`);
    }
    if (posEntries.length) lines.push(`Positions: ${posEntries.join(' | ')}`);

    // Landmarks
    if (grid.landmarks.length > 0) {
        const lm = grid.landmarks.map(l => {
            const endX = l.x + (l.w ?? 1) - 1;
            const endY = l.y + (l.h ?? 1) - 1;
            const range = (endX === l.x && endY === l.y)
                ? formatCoord(l)
                : `${formatCoord(l)}-${formatCoord({ x: endX, y: endY })}`;
            return `${l.name} (${range})`;
        });
        lines.push(`Landmarks: ${lm.join('; ')}.`);
    }

    // Suppress unused variable warnings if needed
    void sides;
    return lines;
}
