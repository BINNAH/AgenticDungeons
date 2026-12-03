import type { CombatEvent, GameState, InitiativePrompt, PartyMember } from '../../lib/types';
import type { Item } from '../../play/transcript';
import { combatActionGroups, find } from './combat-actions';

export type Side = 'pc' | 'ally' | 'npc';
export interface Fighter {
    name: string;
    side: Side;
    hp?: number;
    max?: number;
    initiative?: number;
    condition?: 'down' | 'stable' | 'dead';
    statuses?: string[];
    concentrating?: string;
}
export interface BattleState {
    fighters: Fighter[];
    round: number;
    turn?: string;
    outcome?: 'victory' | 'tpk';
}
export const emptyBattle = (): BattleState => ({ fighters: [], round: 1 });

/** Only rolled participants have results; pending players never expose a die or total. */
export function initiativeBattle(prompt: InitiativePrompt): BattleState {
    const baseline = prepareBattle(emptyBattle(), prompt.opening, name => prompt.entries.find(e => e.name === name)?.characterType ?? 'npc');
    return applyBattleEvents(baseline, [...prompt.opening, { type: 'initiative', entries: prompt.entries.flatMap(e => e.result ? [e.result] : []) }]);
}

/** Authoritative idle updates keep the same formation, including fallen foes. */
export function settleBattle(shown: BattleState, table: BattleState): BattleState {
    return { ...table, fighters: [
        ...shown.fighters.map(f => {
            const current = table.fighters.find(t => t.name === f.name);
            return current ? { ...current, condition: current.condition ?? (current.hp === 0 ? f.condition : undefined) } : f;
        }),
        ...table.fighters.filter(t => !shown.fighters.some(f => f.name === t.name)),
    ] };
}

/** Presentation state only. All results come from engine events. */
export function applyBattleEvents(initial: BattleState, events: CombatEvent[]): BattleState {
    const state: BattleState = { ...initial, fighters: initial.fighters.map(f => ({ ...f })) };
    const fighter = (name: string, side?: Side) => {
        let f = state.fighters.find(f => f.name === name);
        if (!f) { f = { name, side: side ?? 'npc' }; state.fighters.push(f); }
        if (side) f.side = side;
        return f;
    };
    const partyFighter = (name: string) => fighter(name, state.fighters.some(f => f.name === name) ? undefined : 'pc');
    for (const e of events) {
        switch (e.type) {
            case 'combat_start': state.round = e.round; state.outcome = undefined; state.turn = undefined; break;
            case 'initiative':
                for (const entry of e.entries) fighter(entry.name, entry.characterType).initiative = entry.total;
                break;
            case 'party_status':
            case 'enemy_status':
                for (const m of e.type === 'party_status' ? e.members : e.enemies) {
                    const f = fighter(m.name, e.type === 'enemy_status' ? 'npc' : undefined);
                    f.hp = m.hp; f.max = m.hp_max;
                }
                break;
            case 'attack': case 'miss': state.turn = e.attacker; break;
            case 'damage': case 'heal': {
                const f = fighter(e.target);
                f.hp = e.hp; f.max = e.hp_max;
                if (e.type === 'heal' && e.hp > 0) f.condition = undefined;
                if (e.type === 'damage' && e.killed) f.condition = 'dead';
                break;
            }
            case 'dying_start': partyFighter(e.name).condition = 'down'; break;
            case 'dying_stable': partyFighter(e.name).condition = 'stable'; break;
            case 'character_died': partyFighter(e.name).condition = 'dead'; break;
            case 'dying_end': {
                const f = partyFighter(e.name);
                f.condition = undefined;
                if (e.reason === 'nat_20') f.hp = 1;
                break;
            }
            case 'death_save':
                if (e.result === 'nat_20_revive') { const f = partyFighter(e.name); f.hp = 1; f.condition = undefined; }
                break;
            case 'round': state.round = e.number; break;
            case 'ally_speech': state.turn = e.name; fighter(e.name, 'ally'); break;
            case 'turn_prompt': state.turn = e.name; fighter(e.name, e.characterType); break;
            case 'combat_end': state.outcome = e.reason; state.turn = undefined; break;
        }
    }
    return state;
}

/** Seed every participant before playback, without revealing future rolls or HP changes. */
export function prepareBattle(initial: BattleState, events: CombatEvent[], sideOf: (name: string) => Side): BattleState {
    const state = applyBattleEvents(initial, []);
    const add = (name: string, side = sideOf(name)) => {
        let f = state.fighters.find(f => f.name === name);
        if (!f) { f = { name, side }; state.fighters.push(f); }
        return f;
    };
    // Status order fixes the formation; initiative only changes the order strip.
    for (const e of events) {
        if (e.type !== 'party_status' && e.type !== 'enemy_status') continue;
        for (const m of e.type === 'party_status' ? e.members : e.enemies) {
            add(m.name, e.type === 'enemy_status' ? 'npc' : sideOf(m.name));
        }
    }
    for (const e of events) {
        switch (e.type) {
            case 'party_status': case 'enemy_status':
                for (const m of e.type === 'party_status' ? e.members : e.enemies) {
                    const f = add(m.name);
                    if (f.hp === undefined) { f.hp = m.hp; f.max = m.hp_max; }
                }
                break;
            case 'initiative': for (const entry of e.entries) add(entry.name, entry.characterType).side = entry.characterType; break;
            case 'attack': case 'miss': add(e.attacker); add(e.target); break;
            case 'damage': case 'heal': {
                add(e.type === 'damage' ? e.attacker : e.caster);
                const f = add(e.target);
                if (f.hp === undefined) {
                    f.hp = e.type === 'damage' ? Math.min(e.hp_max, e.hp + e.amount) : Math.max(0, e.hp - e.amount);
                    f.max = e.hp_max;
                }
                break;
            }
            case 'save': add(e.target); break;
            case 'ally_speech': add(e.name, 'ally'); break;
            case 'turn_prompt': add(e.name, e.characterType); break;
            case 'death_save': case 'dying_start': case 'dying_end': case 'dying_stable': case 'character_died': add(e.name, 'pc'); break;
        }
    }
    return state;
}

export function battleFromTable(game: GameState | null, party: PartyMember[]): BattleState {
    const combat = game?.combat;
    if (!combat?.active) return emptyBattle();
    return {
        round: combat.round,
        turn: combat.initiative[combat.currentTurn]?.name,
        fighters: combat.initiative.map(e => {
            const pc = party.find(p => p.id === e.id);
            const enemy = combat.enemies.find(n => n.id === e.id);
            const dying = game?.dyingPCs?.[e.id];
            const statuses = (game?.conditions?.[e.id] ?? []).map(c => c.condition);
            const concentrating = game?.concentration?.[e.id]?.spellName;
            return {
                name: e.name, side: e.type, initiative: e.initiative,
                hp: pc?.hp_current ?? enemy?.hp, max: pc?.hp_max ?? enemy?.hp_max,
                condition: pc?.died_at || (e.type === 'npc' && enemy?.hp === 0) ? 'dead' : dying ? dying.stable ? 'stable' : 'down' : undefined,
                ...(statuses.length ? { statuses } : {}),
                ...(concentrating ? { concentrating } : {}),
            };
        }),
    };
}

export type BattlePhase = 'windup' | 'travel' | 'impact';
export interface BattleMotion {
    source: string;
    target: string;
    kind: 'melee' | 'projectile' | 'spell' | 'heal';
    hit: boolean;
}

/** One action, including its consequences, lands together. Initiative stays simultaneous. */
export function battleBeats(events: CombatEvent[]) {
    return combatActionGroups(events).flatMap(group => {
        const attack = find(group, 'attack');
        const damage = find(group, 'damage');
        const heal = find(group, 'heal');
        const miss = find(group, 'miss');
        const event = attack ?? heal ?? damage ?? group.events.find(e => e.type !== 'text');
        if (!event) return [];
        const roll = attack ?? find(group, 'save') ?? find(group, 'initiative') ?? find(group, 'death_save');
        const source = attack ?? damage ?? miss;
        const motion: BattleMotion | undefined = heal ? { source: heal.caster, target: heal.target, kind: 'heal', hit: true }
            : source ? { source: source.attacker, target: source.target,
                kind: ('spell' in source && source.spell) ? 'spell' : attack?.ranged ? 'projectile' : 'melee',
                hit: attack ? attack.hit : !miss } : undefined;
        return [{ event, roll, motion, events: group.events, index: group.key, end: group.end }];
    });
}
export type BattleBeat = ReturnType<typeof battleBeats>[number];

export function afterInitiative(beats: BattleBeat[]): number {
    const index = beats.findIndex(b => b.event.type === 'initiative');
    return index < 0 ? 0 : index + 1;
}

/** Slow playback: a weapon roll + hit still takes 4.4 seconds at normal speed. */
export function battleTiming(beat: BattleBeat, quick: boolean) {
    return {
        windup: beat.roll ? quick ? 360 : 1200 : beat.motion ? quick ? 160 : 320 : 0,
        travel: beat.motion ? quick ? 400 : 800 : 0,
        recovery: beat.event.type === 'party_status' || beat.event.type === 'enemy_status' ? 0
            : beat.event.type === 'ally_speech' ? quick ? 1100 : 2200
            : beat.event.type === 'attack' && beat.events.some(e => e.type === 'damage') ? quick ? 1200 : 2400 : quick ? 800 : 1600,
    };
}

/** Read only the prefix whose impact has been shown; replay never writes to the engine. */
export function revealedBattleEvents(events: CombatEvent[], beat: BattleBeat | undefined, phase: BattlePhase, playing: boolean) {
    return events.slice(0, !playing || !beat ? events.length : phase === 'impact' ? beat.end : beat.index);
}

/** Select only the encounter up to the front of the animation queue, never future outcomes. */
export function selectBattle(items: Item[], activeKey?: string) {
    let end = activeKey ? items.findIndex(i => i.key === activeKey) : items.length - 1;
    if (!activeKey) while (end >= 0) {
        const item = items[end];
        if (item.kind === 'tool' && item.events.some(e => e.type !== 'text')) break;
        end--;
    }
    const item = items[end];
    if (item?.kind !== 'tool') return null;
    let start = end;
    for (let i = end; i >= 0; i--) {
        const candidate = items[i];
        if (candidate.kind !== 'tool') continue;
        if (i !== end && candidate.events.some(e => e.type === 'combat_end')) break;
        start = i;
        if (candidate.events.some(e => e.type === 'combat_start')) break;
    }
    const before = items.slice(start, end).flatMap(i => i.kind === 'tool' ? i.events : []);
    const hasOpening = [...before, ...item.events].some(e => e.type === 'combat_start');
    return { item, before, hasOpening, openingKey: hasOpening ? items[start].key : undefined };
}

const mod = (n: number) => n >= 0 ? `+${n}` : String(n);
export function eventText(e: CombatEvent): string {
    switch (e.type) {
        case 'combat_start': return `Combat begins · Round ${e.round}`;
        case 'initiative': return `Initiative: ${e.entries.map(i => `${i.name} ${i.roll}${mod(i.modifier)} = ${i.total}`).join(' · ')}`;
        case 'attack': return `${e.attacker} ${e.spell ? `casts ${e.spell} at` : 'attacks'} ${e.target} · ${e.roll}${mod(e.modifier)} = ${e.total} vs AC ${e.ac} · ${e.crit ? 'Critical hit!' : e.fumble ? 'Natural 1 · Miss' : e.hit ? 'Hit' : 'Miss'}`;
        case 'damage': return `${e.target} takes ${e.amount} damage from ${e.attacker}${e.spell ? ` (${e.spell})` : ''} · ${e.formula}${e.subRolls?.length ? `: ${e.subRolls.map(r => r.total).join(' + ')}` : ''} · ${e.hp}/${e.hp_max} HP${e.killed ? ' · Slain' : ''}`;
        case 'heal': return `${e.caster} heals ${e.target} for ${e.amount} · ${e.formula} · ${e.hp}/${e.hp_max} HP`;
        case 'miss': return `${e.attacker} misses ${e.target}`;
        case 'save': return `${e.target} · ${e.ability.toUpperCase()} save · ${e.roll}${mod(e.modifier)} = ${e.total} vs DC ${e.dc} · ${e.saved ? 'Saved' : 'Failed'}`;
        case 'death_save': return `${e.name} · Death save${e.roll !== undefined ? ` ${e.roll}` : ''} · ${e.result === 'nat_20_revive' ? 'Natural 20 · Revived' : e.result === 'nat_1_fail' ? 'Natural 1 · Two failures' : e.result === 'success' ? 'Success' : 'Failure'}${e.successes !== undefined ? ` · ${e.successes} successes, ${e.failures ?? 0} failures` : ''}`;
        case 'dying_start': return `${e.name} falls unconscious`;
        case 'dying_end': return `${e.name} is back up`;
        case 'dying_stable': return `${e.name} is stable`;
        case 'character_died': return `${e.name} has died${e.reason === 'massive_damage' ? ' · Massive damage' : ''}`;
        case 'round': return `Round ${e.number}`;
        case 'turn_prompt': return `${e.name}'s turn`;
        case 'combat_end': return e.reason === 'victory' ? `Victory${e.xp_total !== undefined ? ` · ${e.xp_total} XP${e.xp_each !== undefined ? ` · ${e.xp_each} each` : ''}` : ''}` : 'The party has fallen';
        case 'party_status': return `Party: ${e.members.map(m => `${m.name} ${m.hp}/${m.hp_max} HP · AC ${m.ac}`).join('; ')}`;
        case 'enemy_status': return `Enemies: ${e.enemies.map(m => `${m.name} ${m.hp}/${m.hp_max} HP · AC ${m.ac}`).join('; ')}`;
        case 'ally_speech': return `${e.name}: "${e.text}"`;
        case 'text': return e.content;
    }
}
