import type { CombatEvent } from '../../lib/types';
import { eventText } from './battle';
import { combatActionGroups, find, type Group } from './combat-actions';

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

function toRow(group: Group): CombatLogRow {
    const first = group.events[0];
    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const heal = find(group, 'heal');
    const save = find(group, 'save');
    const death = find(group, 'death_save');
    const allySpeech = find(group, 'ally_speech');
    const row: CombatLogRow = { key: group.key, kind: 'action', action: eventText(first), details: [...new Set(group.events.map(eventText))] };
    if (allySpeech) {
        row.kind = 'note';
        row.actor = allySpeech.name;
        row.action = `says "${allySpeech.text}"`;
    } else if (attack || damage) {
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

/** Keep the same action boundaries as the battlefield, with roster dumps omitted. */
export function combatLogRows(events: CombatEvent[]): CombatLogRow[] {
    return combatActionGroups(events).filter(g => !g.events.some(e => e.type === 'party_status' || e.type === 'enemy_status' || e.type === 'turn_prompt')).map(toRow);
}
