import type { Item } from './transcript';
import { itemIconKind, type ItemIconKind } from '../lib/item-icons';
import { actionStoryTile } from './action-story-tiles';

export type ToolItem = Extract<Item, { kind: 'tool' }>;
export const DISPOSITIONS = ['hostile', 'unfriendly', 'neutral', 'friendly', 'allied'] as const;
type Disposition = typeof DISPOSITIONS[number];

const LABELS: Record<string, string> = {
    read_character: 'Character sheet', skill_check: 'Skill check', saving_throw: 'Saving throw',
    move_to: 'Travel', unit_action: 'Action', use_feature: 'Class feature', start_combat: 'Combat',
    equip_item: 'Equipment', take_item: 'Loot', give_item: 'Gift', drop_item: 'Drop item',
    use_consumable: 'Use item', stabilize: 'First aid', rest: 'Rest', award_xp: 'Experience',
    level_up: 'Level up', trade_with_npc: 'Trade', set_npc_disposition: 'NPC attitude',
    spawn_enemies: 'Enemies appear', load_encounter: 'Encounter', scene_note: 'Scene note',
    update_quest: 'Quest', roll_dice: 'Roll', generate_image: 'Image',
    set_condition: 'Condition', prepare_spells: 'Spell preparation',
};

export interface StoryTileModel {
    category?: string;
    itemIcon?: ItemIconKind;
    title: string;
    subtitle: string;
    context?: string;
    portrait?: string;
    targetPortrait?: string;
    tone: 'neutral' | 'warm' | 'danger' | 'good' | 'warning';
    disposition?: { before: Disposition; after: Disposition };
    pending?: boolean;
    /** The entire confirmed result is already represented by the card. */
    summaryOnly?: boolean;
}

export function readableToolResult(result: string): string {
    const marker = '<!--COMBAT_EVENTS-->';
    if (!result.startsWith(marker)) return result;
    try { return (JSON.parse(result.slice(marker.length)) as { summary?: string }).summary ?? ''; }
    catch { return ''; }
}

function plain(text: string): string {
    return text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*#`_]/g, '').trim();
}

function short(text: string, limit = 52): string {
    if (text.length <= limit) return text;
    const end = text.lastIndexOf(' ', limit);
    return `${text.slice(0, end > limit / 2 ? end : limit).trimEnd()}…`;
}

/** Values come from confirmed results, never an intended change in tool arguments. */
export function storyTile(item: ToolItem): StoryTileModel {
    const label = LABELS[item.name] ?? item.name.replace(/_/g, ' ');
    const args = item.args && typeof item.args === 'object' ? item.args as Record<string, unknown> : {};
    const who = typeof args.character_name === 'string' ? args.character_name : undefined;
    if (item.result === null) return { title: label, subtitle: 'In progress…', tone: 'neutral', pending: true };
    const result = readableToolResult(item.result);
    const firstLine = (result.split('\n').find(line => line.trim()) ?? '').trim();
    const first = plain(firstLine);
    const fallback: StoryTileModel = {
        title: label, subtitle: short(first || 'Completed'), tone: item.isError ? 'danger' : 'neutral',
    };
    if (item.isError) return { ...fallback, title: `${label} · failed` };

    const action = actionStoryTile(item.name, result);
    if (action) return action;

    if (item.name === 'read_character') {
        const sheet = /^# ([^\r\n]+)\r?\n(Level \d+[^\r\n]*)/.exec(result.trim());
        if (sheet) {
            const name = sheet[1].trim();
            return { category: label, title: name, subtitle: plain(sheet[2]), portrait: name, tone: 'warm' };
        }
    }
    if (item.name === 'trade_with_npc') {
        const browse = /^\*\*(.+)\*\* \(([^)]+)\) — Gold on hand: (\d+(?:\.\d+)?)gp$/.exec(firstLine);
        if (browse) {
            const role = browse[2].charAt(0).toUpperCase() + browse[2].slice(1).replace(/_/g, ' ').replace(', ', ' · ');
            return { category: 'Trade · Browse', title: browse[1], portrait: browse[1], itemIcon: 'coins',
                subtitle: `${role} · ${browse[3]} gp on hand`, tone: 'warm' };
        }
        const bought = /^(.+?) buys (.+?) from (.+?) for (\d+(?:\.\d+)?)gp(?:[ .(]|$)/.exec(firstLine);
        const sold = /^(.+?) sells (.+?) to (.+?) for (\d+(?:\.\d+)?)gp(?:[ .(]|$)/.exec(firstLine);
        const trade = bought ?? sold;
        if (trade) return { category: bought ? 'Trade · Bought' : 'Trade · Sold', title: trade[2],
            subtitle: `${bought ? 'From' : 'To'} ${trade[3]} · ${trade[4]} gp`,
            portrait: trade[3], itemIcon: itemIconKind(trade[2]), tone: 'warm' };
    }
    if (item.name === 'take_item') {
        const taken = /^(.+?) takes (.+)\.$/.exec(first);
        if (taken) {
            // Parenthetical origin/flavor stays in the expanded result. Quantities and
            // mixed gold + item pickups remain visible in the compact heading.
            const loot = taken[2].split(' (', 1)[0];
            return { category: 'Loot acquired', title: loot.replace(/(\d)gp\b/g, '$1 gp'),
                subtitle: `Picked up by ${taken[1]}`, itemIcon: itemIconKind(loot), tone: 'warm' };
        }
    }
    if (item.name === 'set_npc_disposition') {
        const states = DISPOSITIONS.join('|');
        const shift = new RegExp(`^(.+?)'s disposition shifts: \\*\\*(${states}) → (${states})\\*\\*`).exec(result);
        const same = new RegExp(`^(.+?) remains \\*\\*(${states})\\*\\*`).exec(result);
        if (shift || same) {
            const name = (shift ?? same)![1];
            const before = (shift?.[2] ?? same![2]) as Disposition;
            const after = (shift?.[3] ?? same![2]) as Disposition;
            return { category: label, title: name, subtitle: after, portrait: name, disposition: { before, after },
                tone: DISPOSITIONS.indexOf(after) < 2 ? 'danger' : DISPOSITIONS.indexOf(after) > 2 ? 'good' : 'neutral' };
        }
    }
    if (item.name === 'scene_note') {
        const note = /Noted #(\d+) \((everywhere|here, at [^)]+)\): ([\s\S]+)/.exec(result);
        if (note) return { category: label, title: short(plain(note[3]).split(/[;.!?](?:\s|$)/, 1)[0]), subtitle: 'Fact recorded',
            context: note[2] === 'everywhere' ? 'Everywhere' : note[2].slice('here, at '.length), tone: 'warm' };
        if (/^Removed #[\d, #]+\.$/.test(result.trim())) return { title: 'Scene updated', subtitle: 'Fact cleared', tone: 'neutral' };
    }
    if (item.name === 'award_xp' && result.startsWith('Awarded **')) {
        const xp = /\*\*\+(\d+) XP( each)?\*\*/.exec(result);
        if (xp) return { category: label, title: `+${xp[1]} XP${xp[2] ?? ''}`, subtitle: who ?? 'Party experience', portrait: who, tone: 'warm' };
    }
    if (item.name === 'update_quest') {
        const quest = /^Quest (accepted|completed|failed): \*\*(.+?)\*\*/.exec(result);
        if (quest) return { category: label, title: quest[2], subtitle: `Quest ${quest[1]}`, tone: quest[1] === 'failed' ? 'danger' : 'warm' };
    }
    if (/^(can't|cannot|not your turn|you can't|no |not added:|unknown |specify |unequip what)|\b(not found|doesn't have|could not|can't|cannot|nothing happened|nothing changed|refuses to)\b/i.test(first)) {
        return { ...fallback, tone: 'warning' };
    }
    return fallback;
}

/** Tool arguments alone don't justify an expander; the result must add information. */
export function storyTileHasDetails(item: ToolItem, model = storyTile(item)): boolean {
    const result = readableToolResult(item.result ?? '').trim();
    if (!result || model.pending || model.summaryOnly) return false;
    const normalize = (text: string) => plain(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const visible = [model.category, model.title, model.subtitle, model.context].filter(Boolean).join(' ');
    return !normalize(visible).includes(normalize(result));
}

/** Dice, battles, scenery and enemy artwork retain their own full-width presentation. */
export function isStoryTile(item: Item): boolean {
    return item.kind === 'tool' && item.result !== null
        && !item.events.some(event => event.type !== 'text')
        && !['skill_check', 'saving_throw', 'roll_dice', 'move_to', 'generate_image', 'spawn_enemies', 'load_encounter'].includes(item.name);
}

export type StoryRow = Item | { kind: 'story_tiles'; key: string; items: ToolItem[] };

/** Group only neighbors, after narration and table-chat ordering have been applied. */
export function groupStoryTiles(items: Item[]): StoryRow[] {
    const rows: StoryRow[] = [];
    for (const item of items) {
        const previous = rows.at(-1);
        if (item.kind !== 'tool' || !isStoryTile(item)) rows.push(item);
        else if (previous?.kind === 'story_tiles') previous.items.push(item);
        else rows.push({ kind: 'story_tiles', key: `story-${item.key}`, items: [item] });
    }
    return rows;
}
