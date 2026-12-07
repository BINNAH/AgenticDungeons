import type { CombatEvent } from './events';

type Ev<T extends CombatEvent['type']> = Extract<CombatEvent, { type: T }>;
export type Group = { key: number; end: number; events: CombatEvent[] };

export function find<T extends CombatEvent['type']>(group: Group, type: T): Ev<T> | undefined {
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
        case 'ally_speech': return text === `${e.name} says: "${e.text}"`;
        case 'move': return text.startsWith(`${e.name} moves `) && text.includes(' ft to ');
        case 'aoe': return text.startsWith(`${e.caster} casts ${e.spell}`);
        default: return false;
    }
}

function canJoin(group: Group, e: CombatEvent): boolean {
    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const save = find(group, 'save');
    const death = find(group, 'death_save');
    const heal = find(group, 'heal');
    const aoe = find(group, 'aoe');
    switch (e.type) {
        case 'damage': return (!damage && (attack ? attack.hit && attack.attacker === e.attacker && attack.target === e.target && attack.spell === e.spell : save?.target === e.target))
            || (!!aoe && aoe.caster === e.attacker && aoe.spell === e.spell);
        case 'save': return !!aoe;
        case 'miss': return !!attack && !attack.hit && attack.attacker === e.attacker && attack.target === e.target;
        case 'heal': return !heal && find(group, 'dying_end')?.name === e.target && !damage && !death;
        case 'dying_start': case 'dying_stable': case 'character_died':
            return damage?.target === e.name || death?.name === e.name || find(group, 'dying_start')?.name === e.name || !!aoe;
        case 'dying_end': return heal?.target === e.name || death?.name === e.name;
        default: return false;
    }
}

/** Shared action boundaries for playback and the compact log. Never cross a turn or roster update. */
export function combatActionGroups(events: CombatEvent[]): Group[] {
    const groups: Group[] = [];
    let current: Group | undefined;
    let context: CombatEvent | undefined;
    for (const [key, event] of events.entries()) {
        if (event.type === 'text') {
            if (!event.content.trim()) continue;
            if (context?.type === 'turn_prompt' && describes(event.content, context)) continue;
            if (current?.events.some(e => describes(event.content, e))) { current.events.push(event); current.end = key + 1; }
            else { current = { key, end: key + 1, events: [event] }; groups.push(current); }
            continue;
        }
        context = event;
        if (event.type === 'party_status' || event.type === 'enemy_status' || event.type === 'turn_prompt' || event.type === 'grid_init') { groups.push({ key, end: key + 1, events: [event] }); current = undefined; continue; }
        if (current && canJoin(current, event)) { current.events.push(event); current.end = key + 1; }
        else { current = { key, end: key + 1, events: [event] }; groups.push(current); }
    }
    // Save-based and auto-hit spells announce themselves before the structured result.
    // Fold that preamble into the following action, but retain unrelated engine messages.
    return groups.filter((group, index) => {
        const next = groups[index + 1];
        if (group.events.every(e => e.type === 'text') && next
            && group.events.every(e => e.type === 'text' && next.events.some(n => describes(e.content, n)))) {
            next.events.unshift(...group.events); next.key = group.key;
            return false;
        }
        return true;
    });
}
