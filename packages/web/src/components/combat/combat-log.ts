import type { CombatEvent } from '../../lib/types';
import { eventText } from './battle';

type Ev<T extends CombatEvent['type']> = Extract<CombatEvent, { type: T }>;
type Group = { key: number; events: CombatEvent[] };
export interface CombatLogRow {
    key: number;
    kind: 'action' | 'round' | 'note';
    actor?: string;
    action: string;
    target?: string;
    result?: string;
    roll?: string;
    tone?: 'damage' | 'heal' | 'crit' | 'muted';
    details: string[];
}

function find<T extends CombatEvent['type']>(group: Group, type: T): Ev<T> | undefined {
    return group.events.find((e): e is Ev<T> => e.type === type);
}

/** Match the engine's duplicate narration, leaving distinct text-only actions visible. */
function describes(text: string, e: CombatEvent): boolean {
    switch (e.type) {
        case 'attack': case 'miss':
            return text.startsWith(`${e.attacker} attacks `) && text.includes(e.target) && /rolled|MISS|HIT/.test(text)
                || e.type === 'attack' && !!e.spell && text.startsWith(`${e.attacker} casts ${e.spell}`) && text.includes(e.target);
        case 'damage':
            return text.startsWith(`${e.attacker} attacks `) && text.includes(e.target) && /damage/.test(text)
                || !!e.spell && text.startsWith(`${e.attacker} casts ${e.spell}`) && /damage|Damage|DC/.test(text)
                || text.startsWith(`${e.target} takes `) && text.includes('damage');
        case 'heal': return text.startsWith(`${e.caster} `) && text.includes(e.target) && /restoring|recovers|recovering/.test(text) && text.includes('HP');
        case 'save': return text.startsWith(`${e.target} SAVES`) || text.startsWith(`${e.target} FAILS`);
        case 'death_save': return text.startsWith(`${e.name} death save:`);
        case 'dying_start': return text.startsWith(`${e.name} drops to 0 HP`);
        case 'dying_end': return text.startsWith(`${e.name} regains consciousness`);
        case 'dying_stable': return text.startsWith(`${e.name} is stabilized`);
        case 'character_died': return text.startsWith(`${e.name} has died`) || text.startsWith(`${e.name} takes massive damage`);
        case 'combat_start': return text.startsWith('COMBAT BEGINS!');
        case 'combat_end': return text.startsWith('All enemies defeated!') || text.startsWith('Total Party Kill!');
        case 'round': return text === `--- Round ${e.number} ---`;
        case 'turn_prompt': return text === `${e.name}'s turn. What do you do?`;
        default: return false;
    }
}

function canJoin(group: Group, e: CombatEvent): boolean {
    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const save = find(group, 'save');
    const death = find(group, 'death_save');
    const heal = find(group, 'heal');
    switch (e.type) {
        case 'damage': return !damage && (attack ? attack.hit && attack.attacker === e.attacker && attack.target === e.target && attack.spell === e.spell : save?.target === e.target);
        case 'miss': return !!attack && !attack.hit && attack.attacker === e.attacker && attack.target === e.target;
        case 'heal': return !heal && find(group, 'dying_end')?.name === e.target && !damage && !death;
        case 'dying_start': case 'dying_stable': case 'character_died':
            return damage?.target === e.name || death?.name === e.name || find(group, 'dying_start')?.name === e.name;
        case 'dying_end': return heal?.target === e.name || death?.name === e.name;
        default: return false;
    }
}

function toRow(group: Group): CombatLogRow {
    const first = group.events[0];
    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const heal = find(group, 'heal');
    const save = find(group, 'save');
    const death = find(group, 'death_save');
    const row: CombatLogRow = { key: group.key, kind: 'action', action: eventText(first), details: [...new Set(group.events.map(eventText))] };
    if (attack || damage) {
        const source = attack ?? damage!;
        row.actor = source.attacker;
        row.target = source.target;
        row.action = source.spell ? `casts ${source.spell} at` : 'attacks';
        row.result = damage ? `${damage.amount} damage` : attack?.hit ? 'Hit' : 'Miss';
        row.tone = attack?.crit ? 'crit' : damage || attack?.hit ? 'damage' : 'muted';
        if (attack?.crit) row.result = `Critical · ${row.result}`;
        if (save) row.result += save.saved ? ' · Saved' : ' · Failed save';
        if (attack) row.roll = `${attack.total} vs AC ${attack.ac}`;
        else if (save) row.roll = `${save.total} vs DC ${save.dc}`;
    } else if (heal) {
        row.actor = heal.caster; row.action = 'heals'; row.target = heal.target;
        row.result = `+${heal.amount} HP`; row.tone = 'heal';
    } else if (save) {
        row.actor = save.target; row.action = `${save.ability.toUpperCase()} save`;
        row.result = save.saved ? 'Saved' : 'Failed'; row.roll = `${save.total} vs DC ${save.dc}`;
        row.tone = save.saved ? 'heal' : 'damage';
    } else if (death) {
        row.actor = death.name; row.action = 'death save';
        row.result = death.result === 'nat_20_revive' ? 'Revived · 1 HP' : death.result === 'nat_1_fail' ? 'Two failures' : death.result === 'success' ? 'Success' : 'Failure';
        row.roll = death.roll !== undefined ? `Rolled ${death.roll}` : undefined;
        row.tone = death.result === 'nat_20_revive' ? 'crit' : death.result === 'success' ? 'heal' : 'damage';
    } else if (first.type === 'initiative') {
        row.action = 'Everyone rolls initiative'; row.tone = 'muted';
    } else if (first.type === 'combat_start' || first.type === 'round') {
        row.kind = 'round';
    } else if (first.type === 'combat_end') {
        row.tone = first.reason === 'victory' ? 'heal' : 'damage';
    } else if (first.type === 'text') {
        row.kind = 'note';
        // Keep the action sentence in the list; explanations remain in its details.
        row.action = first.content.split(/(?<=[.!?])\s/)[0];
    }
    const condition = find(group, 'character_died') || damage?.killed ? 'Slain'
        : find(group, 'dying_stable') ? 'Stable'
            : find(group, 'dying_start') ? 'Unconscious'
                : find(group, 'dying_end') && heal ? 'Back up' : undefined;
    if (condition && (attack || damage || heal || death)) row.result = `${row.result} · ${condition}`;
    return row;
}

/** Combine a roll and its consequences, without merging separate attacks or targets. */
export function combatLogRows(events: CombatEvent[]): CombatLogRow[] {
    const groups: Group[] = [];
    let current: Group | undefined;
    let context: CombatEvent | undefined;
    for (const [key, event] of events.entries()) {
        if (event.type === 'text') {
            if (!event.content.trim()) continue;
            if (context?.type === 'turn_prompt' && describes(event.content, context)) continue;
            if (current?.events.some(e => describes(event.content, e))) current.events.push(event);
            else { current = { key, events: [event] }; groups.push(current); }
            continue;
        }
        context = event;
        if (event.type === 'party_status' || event.type === 'enemy_status' || event.type === 'turn_prompt') { current = undefined; continue; }
        if (current && canJoin(current, event)) current.events.push(event);
        else { current = { key, events: [event] }; groups.push(current); }
    }
    // Save-based and auto-hit spells announce themselves before the structured result.
    // Fold that preamble into the following action, but retain unrelated engine messages.
    return groups.filter((group, index) => {
        const next = groups[index + 1];
        if (group.events.every(e => e.type === 'text') && next
            && group.events.every(e => e.type === 'text' && next.events.some(n => describes(e.content, n)))) {
            next.events.push(...group.events);
            return false;
        }
        return true;
    }).map(toRow);
}
