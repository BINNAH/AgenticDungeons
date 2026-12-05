import { combatActionGroups, find, type Group } from '@agentic-dungeons/engine/combat-actions';
import { combatOutcomes, type CombatOutcome } from '@agentic-dungeons/engine/combat-outcomes';
import type { CombatEvent } from '../lib/types';
import { eventText } from '../components/combat/battle';
import { actionStoryTile } from './action-story-tiles';
import type { StoryTileModel } from './story-tiles';

export interface CombatStoryTile {
    key: number;
    model: StoryTileModel;
    details: string[];
    icon: 'attack' | 'heal' | 'speech' | 'milestone' | 'danger';
}

function modelFor(group: Group, line: CombatOutcome): StoryTileModel {
    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const miss = find(group, 'miss');
    const heal = find(group, 'heal');
    if (attack || damage || miss) {
        const source = attack ?? damage ?? miss!;
        const missed = attack?.hit === false || (!attack && !damage);
        const result = missed ? 'Miss' : attack?.crit ? 'Critical hit' : 'Hit';
        const down = find(group, 'dying_start');
        const slain = damage?.killed || find(group, 'character_died');
        const detail = [damage ? `${damage.amount} damage` : undefined,
            attack ? `${attack.total} vs AC ${attack.ac}` : undefined,
            slain ? 'Slain' : down ? 'Unconscious' : undefined].filter(Boolean).join(' · ');
        return { category: `${attack?.spell ?? damage?.spell ?? 'Attack'} · ${result}`,
            title: `${source.attacker} → ${source.target}`, subtitle: detail || result,
            portrait: source.attacker, targetPortrait: source.target,
            tone: missed ? 'neutral' : attack?.crit ? 'warm' : 'danger' };
    }
    if (heal) return { category: 'Healing', title: heal.caster === heal.target ? heal.target : `${heal.caster} → ${heal.target}`,
        subtitle: `+${heal.amount} HP · ${heal.hp}/${heal.hp_max} HP${find(group, 'dying_end') ? ' · Revived' : ''}`,
        portrait: heal.caster, targetPortrait: heal.target, tone: 'good' };
    const ending = find(group, 'combat_end');
    if (ending) return { category: 'Combat ended', title: ending.reason === 'victory' ? 'Victory' : 'Party defeated',
        subtitle: ending.reason === 'tpk' ? 'The party has fallen' : ending.xp_each !== undefined ? `+${ending.xp_each} XP each`
            : ending.xp_total !== undefined ? `+${ending.xp_total} XP` : 'All enemies defeated', tone: ending.reason === 'victory' ? 'warm' : 'danger' };
    const start = find(group, 'combat_start');
    if (start) return { category: 'Combat', title: 'Combat begins', subtitle: `Round ${start.round}`, tone: 'warm' };
    const speech = find(group, 'ally_speech');
    if (speech) return { category: 'Ally', title: speech.name, subtitle: `“${speech.text}”`, portrait: speech.name, tone: 'neutral' };
    const save = find(group, 'save');
    if (save) return { category: `${save.ability.toUpperCase()} saving throw`, title: save.target,
        subtitle: `${save.saved ? 'Saved' : 'Failed'} · ${save.total} vs DC ${save.dc}`, portrait: save.target, tone: save.saved ? 'good' : 'danger' };
    const text = find(group, 'text');
    const action = text && actionStoryTile('unit_action', text.content);
    if (action) return action;
    return { category: find(group, 'death_save') ? 'Death save' : 'Combat', title: line.actor ?? 'Action', subtitle: line.text,
        portrait: line.actor, tone: line.tone === 'danger' ? 'danger' : line.tone === 'heal' ? 'good' : 'warm',
        summaryOnly: text?.content.trim() === line.text };
}

/** Keep the same major outcomes as narration, with identities from structured events. */
export function combatStoryTiles(events: CombatEvent[]): CombatStoryTile[] {
    const groups = new Map(combatActionGroups(events).map(group => [group.key, group]));
    return combatOutcomes(events).map(line => {
        const group = groups.get(line.key)!;
        const model = modelFor(group, line);
        const structured = group.events.filter(event => event.type !== 'text');
        // Speech and simple milestones already show everything on the card. Rolls,
        // formulas, HP and XP breakdowns add useful details. Omit duplicate narration.
        const ending = find(group, 'combat_end');
        const hasDetails = structured.length === 0 && !model.summaryOnly || structured.some(event =>
            ['attack', 'damage', 'heal', 'save', 'death_save'].includes(event.type)
            || event.type === 'character_died' && !!event.reason)
            || ending?.xp_total !== undefined && ending.xp_each !== undefined;
        const details = hasDetails ? (structured.length ? structured : group.events).map(eventText) : [];
        return { key: line.key, model, details,
            icon: line.tone === 'heal' ? 'heal' : line.tone === 'speech' ? 'speech' : line.tone === 'milestone' ? 'milestone' : line.tone === 'danger' ? 'danger' : 'attack' };
    });
}
