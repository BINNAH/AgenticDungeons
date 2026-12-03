import { combatActionGroups, find, type Group } from './combat-actions';
import type { CombatEvent } from './events';

export interface CombatOutcome {
    key: number;
    actor?: string;
    text: string;
    tone: 'hit' | 'miss' | 'heal' | 'danger' | 'milestone' | 'speech';
}

function outcome(group: Group): CombatOutcome | null {
    const allySpeech = find(group, 'ally_speech');
    if (allySpeech) return { key: group.key, actor: allySpeech.name, text: `"${allySpeech.text}"`, tone: 'speech' };
    const attack = find(group, 'attack');
    const damage = find(group, 'damage');
    const miss = find(group, 'miss');
    const heal = find(group, 'heal');
    const died = find(group, 'character_died');
    const down = find(group, 'dying_start');
    const revived = find(group, 'dying_end');
    const stable = find(group, 'dying_stable');
    const deathSave = find(group, 'death_save');
    const line = (text: string, tone: CombatOutcome['tone'], actor?: string): CombatOutcome => ({ key: group.key, text, tone, ...(actor ? { actor } : {}) });
    if (attack || damage || miss) {
        const source = attack ?? damage ?? miss!;
        const spell = attack?.spell ?? damage?.spell;
        let text: string;
        if (attack?.hit === false || (!attack && !damage && miss)) {
            text = spell ? `casts ${spell} at ${source.target} and misses!` : `attacks ${source.target} and misses!`;
        } else {
            text = spell ? `hits ${source.target} with ${spell}` : `hits ${source.target}`;
            if (damage) text += ` for ${damage.amount} damage`;
            text += attack?.crit ? ' — critical hit!' : '!';
        }
        if (died || damage?.killed) text += ` ${source.target} is slain!`;
        else if (down) text += ` ${down.name} falls unconscious!`;
        return line(text, attack?.hit === false || (!attack && !damage) ? 'miss' : 'hit', source.attacker);
    }
    if (heal) {
        return line(`heals ${heal.target} for ${heal.amount} HP!${revived ? ` ${heal.target} regains consciousness!` : ''}`, 'heal', heal.caster);
    }
    if (died) return line('has died.', 'danger', died.name);
    if (stable) return line('is stabilized.', 'heal', stable.name);
    if (revived || deathSave?.result === 'nat_20_revive') return line('regains consciousness!', 'heal', revived?.name ?? deathSave!.name);
    if (down) return line('falls unconscious!', 'danger', down.name);
    if (deathSave) return line(deathSave.result === 'success' ? 'succeeds on a death save.' : 'slips closer to death.', deathSave.result === 'success' ? 'heal' : 'danger', deathSave.name);
    const save = find(group, 'save');
    if (save) return line(save.saved ? 'resists the effect!' : 'fails to resist the effect!', save.saved ? 'heal' : 'danger', save.target);
    const ending = find(group, 'combat_end');
    if (ending) return line(ending.reason === 'victory' ? 'Victory! All enemies are defeated.' : 'The party has fallen.', ending.reason === 'victory' ? 'milestone' : 'danger');
    if (find(group, 'combat_start')) return line('Combat begins!', 'milestone');
    // These actions currently have only prose events. Keep their outcome,
    // without importing explanations, resource counts or roll arithmetic.
    const text = find(group, 'text')?.content;
    const action = text?.match(/^(.+? (?:takes the Dodge action|disengages(?: and retreats)?|dashes|holds their action))\./);
    if (action) return line(`${action[1]}.`, 'milestone');
    const help = text?.match(/^(.+?) takes the Help action, giving (.+?) advantage on their next ability check or attack\./);
    if (help) return line(`helps ${help[2]}.`, 'milestone', help[1]);
    return null;
}

/** Major outcomes shared by chat and the DM voice; the full events stay in the battle log. */
export function combatOutcomes(events: CombatEvent[]): CombatOutcome[] {
    return combatActionGroups(events).flatMap(group => {
        const result = outcome(group);
        return result ? [result] : [];
    });
}

export function combatOutcomeText(outcomes: CombatOutcome[]): string {
    return outcomes.map(line => `${line.actor ? `${line.actor} ` : ''}${line.text}`).join('\n');
}
