import { itemIconKind } from '../lib/item-icons';
import type { StoryTileModel } from './story-tiles';

/** Recognize completed engine messages; tool arguments are only intent. */
export function actionStoryTile(tool: string, result: string): StoryTileModel | undefined {
    const first = result.trim().split('\n')[0].replace(/\*\*/g, '').trim();
    const character = (name: string, category: string, subtitle: string, tone: StoryTileModel['tone'] = 'warm'): StoryTileModel =>
        ({ title: name, portrait: name, category, subtitle, tone });

    if (tool === 'unit_action') {
        const target = /^(.+?) attacks\.\.\. nothing\? Specify a target\.$/.exec(first);
        if (target) return { ...character(target[1], 'Attack · Not resolved', `${target[1]} needs a target to attack.`, 'warning'), title: 'Choose a target', summaryOnly: result.trim() === first };
        const spell = /^(.+?) tries to cast\.\.\. what spell\? Specify spell name in detail\.$/.exec(first);
        if (spell) return { ...character(spell[1], 'Spell · Not resolved', `${spell[1]} needs a spell to cast.`, 'warning'), title: 'Choose a spell', summaryOnly: result.trim() === first };
        const help = /^(.+?) takes the Help action, giving (.+?) advantage on their next ability check or attack\./.exec(first);
        if (help) return { ...character(help[1], 'Help', 'Advantage on next check or attack', 'good'),
            title: `${help[1]} → ${help[2]}`, targetPortrait: help[2] === 'an ally' ? undefined : help[2], summaryOnly: result.trim() === help[0] };
        const actions: [RegExp, string, string][] = [
            [/^(.+?) takes the Dodge action\.(?: Attacks against \1 have disadvantage until next turn\.)?/, 'Dodge', 'Attacks against them have disadvantage until next turn'],
            [/^(.+?) disengages\.(?: \1 can move without provoking opportunity attacks\.)?/, 'Disengage', 'Move without opportunity attacks'],
            [/^(.+?) dashes\.(?: Movement speed doubled this turn\.)?/, 'Dash', 'Movement speed doubled this turn'],
            [/^(.+?) stands up from prone \(uses half movement\)\./, 'Stand up', 'No longer prone · Half movement used'],
        ];
        for (const [pattern, category, subtitle] of actions) {
            const action = pattern.exec(first);
            if (action) return { ...character(action[1], category, subtitle), summaryOnly: result.trim() === action[0] };
        }
        const hidden = /^(.+?) hides \(Stealth (\d+) vs Passive Perception (\d+)\) — (now hidden|spotted)/.exec(first);
        if (hidden) return character(hidden[1], 'Hide', `${hidden[4] === 'now hidden' ? 'Hidden' : 'Spotted'} · Stealth ${hidden[2]} vs ${hidden[3]}`, hidden[4] === 'now hidden' ? 'good' : 'warning');
    }
    if (tool === 'equip_item') {
        const equipped = /^(.+?) (?:stows .+? and )?(equips|dons) (.+?)(?: \(|, removing |\.(?: |$))/.exec(first);
        if (equipped) {
            const item = equipped[3].replace(/^a /, '');
            return { category: 'Equipment · Equipped', title: item, subtitle: `Equipped by ${equipped[1]}`, itemIcon: itemIconKind(item), tone: 'warm' };
        }
        const removed = /^(.+?) (stows|removes) (.+?)\.(?: |$)/.exec(first);
        if (removed) return { category: 'Equipment · Unequipped', title: removed[3], subtitle: `Put away by ${removed[1]}`, itemIcon: itemIconKind(removed[3]), tone: 'neutral' };
        const shield = /^(.+?) puts away their shield\./.exec(first);
        if (shield) return { category: 'Equipment · Unequipped', title: 'Shield', subtitle: `Put away by ${shield[1]}`, itemIcon: 'shield', tone: 'neutral' };
    }
    if (tool === 'give_item') {
        const gift = /^(.+?) gives (.+?) to (.+?)\.(?: |$)/.exec(first);
        if (gift) return { category: 'Gift', title: gift[2].replace(/(\d)gp\b/g, '$1 gp'),
            subtitle: `${gift[1]} → ${gift[3]}`, portrait: gift[1], targetPortrait: gift[3], tone: 'good', summaryOnly: result.trim() === gift[0].trim() };
    }
    if (tool === 'drop_item') {
        const drop = /^(.+?) drops (.+?)\.(?: |$)/.exec(first);
        if (drop && first.includes('It stays here until someone takes it.')) return character(drop[1], 'Item dropped', drop[2]);
    }
    if (tool === 'rest') {
        if (first === 'The party takes a long rest. 8 hours pass.') return {
            category: 'Rest', title: 'Long rest', subtitle: 'The party rests for 8 hours', tone: 'good', summaryOnly: result.trim() === first,
        };
        const rest = /^(.+?) takes a short rest(?: without spending hit dice)?\./.exec(first);
        if (rest) {
            const hp = /\bHP: (\d+)\/(\d+)/.exec(first);
            return character(rest[1], 'Short rest', hp ? `Rested · ${hp[1]}/${hp[2]} HP` : 'Rest complete', 'good');
        }
    }
    if (tool === 'set_condition') {
        const condition = /^(.+?) is (now|no longer) \*\*([^*]+)\*\*\./.exec(result.trim());
        if (condition) return { ...character(condition[1], 'Condition', `${condition[2] === 'now' ? 'Now' : 'No longer'} ${condition[3]}`, condition[2] === 'no longer' ? 'good' : 'warning'), summaryOnly: result.trim() === condition[0] };
    }
    if (tool === 'level_up') {
        const level = /^\*\*(.+?)\*\* leveled up to \*\*(Level \d+[^*]*)\*\*!/.exec(result.trim());
        if (level) return character(level[1], 'Level up', level[2], 'good');
    }
    if (tool === 'prepare_spells') {
        const prepared = /^(.+?) prepares (\d+)\/(\d+) spells?(?: \(.*\))?: (.+)\.$/.exec(first);
        if (prepared) return { ...character(prepared[1], 'Spells prepared', `${prepared[2]}/${prepared[3]} prepared · ${prepared[4]}`, 'good'), summaryOnly: result.trim() === first && !first.includes('(') };
    }
    if (tool === 'use_feature') {
        const feature = /^(.+?) (?:enters a Rage!|lets their Rage subside\.|activates Reckless Attack!|uses (?:Second Wind|Action Surge|Cunning Action|Arcane Recovery)\b|keeps Uncanny Dodge ready|raises their holy symbol and channels Turn Undead|channels Preserve Life on )/.exec(first);
        if (feature) {
            const sentence = first.slice(feature[1].length + 1).split(/[.!](?:\s|$)/, 1)[0];
            return character(feature[1], 'Class feature', sentence.charAt(0).toUpperCase() + sentence.slice(1));
        }
    }
    if (tool === 'use_consumable') {
        const used = /^(.+?) uses (.+?)\. /.exec(first);
        if (used && !first.includes('effect fizzles')) return { category: 'Item used', title: used[2], subtitle: `Used by ${used[1]}`, itemIcon: itemIconKind(used[2]), tone: 'warm' };
    }
    return undefined;
}
