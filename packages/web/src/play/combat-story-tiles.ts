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

export interface CombatChronicleRow {
    key: number;
    kind: 'action' | 'speech';
    actor?: string;
    title: string;
    subtitle: string;
    badge?: string;
    quote?: string;
    portrait?: string;
    targetPortrait?: string;
    tone: StoryTileModel['tone'];
    icon: CombatStoryTile['icon'];
    details: string[];
}

export interface CombatChronicleEnding {
    reason: 'victory' | 'tpk';
    title: string;
    subtitle: string;
    tone: 'warm' | 'danger';
    details: string[];
}

export interface CombatChronicle {
    started: boolean;
    round?: number;
    headerLabel: string;
    rows: CombatChronicleRow[];
    ending?: CombatChronicleEnding;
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

function detailsFor(group: Group, model: StoryTileModel): string[] {
    const structured = group.events.filter(event => event.type !== 'text');
    // Speech and simple milestones already show everything on the card. Rolls,
    // formulas, HP and XP breakdowns add useful details. Omit duplicate narration.
    const ending = find(group, 'combat_end');
    const hasDetails = structured.length === 0 && !model.summaryOnly || structured.some(event =>
        ['attack', 'damage', 'heal', 'save', 'death_save'].includes(event.type)
        || event.type === 'character_died' && !!event.reason)
        || ending?.xp_total !== undefined && ending.xp_each !== undefined;
    return hasDetails ? (structured.length ? structured : group.events).map(eventText) : [];
}

function iconFor(tone: CombatOutcome['tone']): CombatStoryTile['icon'] {
    return tone === 'heal' ? 'heal' : tone === 'speech' ? 'speech' : tone === 'milestone' ? 'milestone' : tone === 'danger' ? 'danger' : 'attack';
}

/** Keep the same major outcomes as narration, with identities from structured events. */
export function combatStoryTiles(events: CombatEvent[]): CombatStoryTile[] {
    const groups = new Map(combatActionGroups(events).map(group => [group.key, group]));
    return combatOutcomes(events).map(line => {
        const group = groups.get(line.key)!;
        const model = modelFor(group, line);
        return { key: line.key, model, details: detailsFor(group, model), icon: iconFor(line.tone) };
    });
}

function chronicleRowFor(group: Group, line: CombatOutcome): CombatChronicleRow {
    const model = modelFor(group, line);
    const details = detailsFor(group, model);
    const icon = iconFor(line.tone);

    const speech = find(group, 'ally_speech');
    if (speech) {
        return {
            key: line.key,
            kind: 'speech',
            actor: speech.name,
            title: speech.name,
            subtitle: '',
            quote: speech.text,
            portrait: speech.name,
            tone: 'neutral',
            icon: 'speech',
            details: [],
        };
    }

    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const miss = find(group, 'miss');
    if (attack || damage || miss) {
        const source = attack ?? damage ?? miss!;
        const spell = attack?.spell ?? damage?.spell;
        const missed = attack?.hit === false || (!attack && !damage);
        const down = find(group, 'dying_start');
        const slain = damage?.killed || find(group, 'character_died');
        const badge = missed
            ? 'Miss'
            : slain
                ? (attack?.crit ? 'Crit · Slain' : 'Slain')
                : down
                    ? (attack?.crit ? 'Crit · Down' : 'Unconscious')
                    : attack?.crit
                        ? 'Critical hit'
                        : 'Hit';
        const subtitle = [
            spell,
            damage ? `${damage.amount} damage` : undefined,
            attack ? `${attack.total} vs AC ${attack.ac}` : undefined,
        ].filter(Boolean).join(' · ');
        return {
            key: line.key,
            kind: 'action',
            actor: source.attacker,
            title: `${source.attacker} → ${source.target}`,
            subtitle,
            badge,
            portrait: source.attacker,
            targetPortrait: source.target,
            tone: missed ? 'neutral' : attack?.crit ? 'warm' : 'danger',
            icon,
            details,
        };
    }

    const heal = find(group, 'heal');
    if (heal) {
        const revived = !!find(group, 'dying_end');
        return {
            key: line.key,
            kind: 'action',
            actor: heal.caster,
            title: heal.caster === heal.target ? heal.target : `${heal.caster} → ${heal.target}`,
            subtitle: `+${heal.amount} HP · ${heal.hp}/${heal.hp_max} HP`,
            badge: revived ? 'Revived' : 'Healed',
            portrait: heal.caster,
            targetPortrait: heal.target,
            tone: 'good',
            icon,
            details,
        };
    }

    const save = find(group, 'save');
    if (save) {
        return {
            key: line.key,
            kind: 'action',
            actor: save.target,
            title: save.target,
            subtitle: `${save.ability.toUpperCase()} save · ${save.total} vs DC ${save.dc}`,
            badge: save.saved ? 'Saved' : 'Failed',
            portrait: save.target,
            tone: save.saved ? 'good' : 'danger',
            icon,
            details,
        };
    }

    return {
        key: line.key,
        kind: 'action',
        actor: line.actor ?? model.portrait,
        title: model.title,
        subtitle: model.subtitle,
        badge: model.category && model.category !== 'Combat' ? model.category : undefined,
        portrait: model.portrait,
        targetPortrait: model.targetPortrait,
        tone: model.tone,
        icon,
        details,
    };
}

/** Unified combat turn summary: header metadata, chronological rows (with merged ally cries), and outcome footer. */
export function combatChronicle(events: CombatEvent[]): CombatChronicle {
    const groups = new Map(combatActionGroups(events).map(group => [group.key, group]));
    let started = false;
    let round: number | undefined;
    let ending: CombatChronicleEnding | undefined;

    for (const event of events) {
        if (event.type === 'combat_start') {
            started = true;
            round = event.round;
        } else if (event.type === 'round' && round === undefined) {
            round = event.number;
        }
    }

    const rows: CombatChronicleRow[] = [];
    for (const line of combatOutcomes(events)) {
        const group = groups.get(line.key)!;
        if (find(group, 'combat_start')) continue;
        const end = find(group, 'combat_end');
        if (end) {
            const model = modelFor(group, line);
            ending = {
                reason: end.reason,
                title: model.title,
                subtitle: model.subtitle,
                tone: end.reason === 'victory' ? 'warm' : 'danger',
                details: detailsFor(group, model),
            };
            continue;
        }
        const row = chronicleRowFor(group, line);
        const prev = rows.at(-1);
        if (prev?.kind === 'speech' && row.kind === 'action' && prev.actor && prev.actor === row.actor && !row.quote) {
            row.quote = prev.quote;
            rows[rows.length - 1] = row;
        } else {
            rows.push(row);
        }
    }

    const headerLabel = started
        ? (round !== undefined ? `Combat begins · Round ${round}` : 'Combat begins')
        : (round !== undefined ? `Combat · Round ${round}` : 'Combat');

    return { started, round, headerLabel, rows, ending };
}
