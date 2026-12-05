import { expect, it } from 'vitest';
import { groupStoryTiles, storyTile, type ToolItem } from '../src/play/story-tiles';
import { fromTranscript, type Item } from '../src/play/transcript';

function tool(name: string, result: string | null, args: unknown = {}): ToolItem {
    return { kind: 'tool', key: name, name, result, args, isError: false, events: [], live: false, timestamp: 1 };
}

it('uses the returned character name for the portrait and shows the sheet identity', () => {
    const result = '# Aria Moonfall\nLevel 3 Female Elf Wizard\nHP: 15/18 | AC: 12';
    const args = { character_name: 'Aria' };
    const model = storyTile(tool('read_character', result, args));
    expect(model).toMatchObject({ category: 'Character sheet', title: 'Aria Moonfall',
        subtitle: 'Level 3 Female Elf Wizard', portrait: 'Aria Moonfall', tone: 'warm' });
    const [saved] = fromTranscript([{ kind: 'tool', name: 'read_character', result, args, isError: false, timestamp: 1 }]);
    expect(storyTile(saved as ToolItem)).toEqual(model);
    expect(storyTile(tool('read_character', '# Bram\r\nLevel 1\r\nHP: 12/12')))
        .toMatchObject({ title: 'Bram', subtitle: 'Level 1', portrait: 'Bram' });
    expect(storyTile(tool('read_character', '# Wizard_Guy\nLevel 1 Human Wizard')))
        .toMatchObject({ title: 'Wizard_Guy', portrait: 'Wizard_Guy' });
});

it('shows the merchant portrait and actual gold when browsing, including empty stock', () => {
    expect(storyTile(tool('trade_with_npc', '**Brin the Smith** (merchant) — Gold on hand: 40gp\n\nFor sale:\n- Dagger: 2gp', { npc: 'brin_the_smith' })))
        .toMatchObject({ category: 'Trade · Browse', title: 'Brin the Smith', portrait: 'Brin the Smith', itemIcon: 'coins', subtitle: 'Merchant · 40 gp on hand' });
    expect(storyTile(tool('trade_with_npc', '**Elder Maren** (quest_giver, friendly) — Gold on hand: 0gp\n\nElder Maren has nothing for sale.')))
        .toMatchObject({ portrait: 'Elder Maren', subtitle: 'Quest giver · friendly · 0 gp on hand' });
});

it.each([
    ['Aria buys 2× Potion of Healing from Brin the Smith for 100gp. (Aria: 5gp left)', 'Trade · Bought', '2× Potion of Healing', 'From Brin the Smith · 100 gp', 'potion'],
    ['Aria sells Dagger to Brin the Smith for 0.5gp (0.5gp each, friendly rate). (Dagger unequipped) (Aria: 5.5gp, Brin the Smith: 39.5gp left)', 'Trade · Sold', 'Dagger', 'To Brin the Smith · 0.5 gp', 'dagger'],
])('uses the confirmed trade and merchant in %s', (result, category, title, subtitle, itemIcon) => {
    const model = storyTile(tool('trade_with_npc', result, { npc: 'Maren', action: 'browse', item: 'Shield' }));
    expect(model).toMatchObject({ category, title, subtitle, itemIcon, portrait: 'Brin the Smith' });
    const [saved] = fromTranscript([{ kind: 'tool', name: 'trade_with_npc', result, args: {}, isError: false, timestamp: 1 }]);
    expect(storyTile(saved as ToolItem)).toEqual(model);
});

it.each([
    ['read_character', 'No character matching "Aria". Available: Bram'],
    ['read_character', '# Unrecognized output'],
    ['trade_with_npc', 'Brin the Smith is hostile and refuses to trade.'],
    ['trade_with_npc', 'Aria has 5gp, but Potion of Healing costs 50gp.'],
])('keeps %s refusals and unknown output out of success cards', (name, result) => {
    for (const item of [tool(name, result), tool(name, null), { ...tool(name, result), isError: true }]) {
        const model = storyTile(item);
        expect(model.portrait).toBeUndefined();
        expect(model.category).toBeUndefined();
    }
});

it('heads loot with the awarded item and its icon, not the requested item or flavor text', () => {
    const result = 'Aria takes Dagger (A dented iron dagger lying by the well, dropped in the last raid).\n1 item of loot remains here.';
    const args = { character_name: 'Bram', item: 'potion' };
    const model = storyTile(tool('take_item', result, args));
    expect(model).toMatchObject({ category: 'Loot acquired', title: 'Dagger', subtitle: 'Picked up by Aria', itemIcon: 'dagger', tone: 'warm' });
    const [saved] = fromTranscript([{ kind: 'tool', name: 'take_item', result, args, isError: false, timestamp: 1 }]);
    expect(storyTile(saved as ToolItem)).toEqual(model);
    expect(storyTile(tool('take_item', 'Aria takes +25gp (Locked chest containing coins and a Potion of Healing).\nNothing else to take here.')))
        .toMatchObject({ title: '+25 gp', itemIcon: 'coins' });
});

it.each([
    ['Aria takes +5gp (A small coin purse spilled near the smithy).', '+5 gp', 'coins'],
    ['Aria takes 3× Dagger.', '3× Dagger', 'dagger'],
    ['Aria takes +25gp, Potion of Healing (A hidden cache).', '+25 gp, Potion of Healing', 'potion'],
    ['Aria takes Potion of Healing (Potion of Healing (2d4+2 HP)).', 'Potion of Healing', 'potion'],
    ['Aria takes Longbow.', 'Longbow', 'bow'],
    ['Aria takes Shield.', 'Shield', 'shield'],
    ['Aria takes Silver Signet Ring.', 'Silver Signet Ring', 'ring'],
    ['Aria takes Mysterious Keepsake.', 'Mysterious Keepsake', 'loot'],
    ['Aria takes Keynote of the Well.', 'Keynote of the Well', 'loot'],
])('preserves quantities and identifies loot in %s', (result, title, itemIcon) => {
    expect(storyTile(tool('take_item', result))).toMatchObject({ title, itemIcon, tone: 'warm' });
});

it('does not show acquired loot for pending, refused, unknown or failed results', () => {
    for (const result of [null, 'Everything here has already been taken.', '"Dagger" isn\'t in the loot here. Available:\n- Potion of Healing', 'Character "Aria" not found.', 'An unfamiliar result.']) {
        const model = storyTile(tool('take_item', result, { item: 'dagger' }));
        expect(model.title).toBe('Loot');
        expect(model.itemIcon).toBeUndefined();
        expect(model.category).toBeUndefined();
    }
    expect(storyTile({ ...tool('take_item', 'Aria takes Dagger.'), isError: true }))
        .toMatchObject({ title: 'Loot · failed', tone: 'danger' });
});

it('shows the recorded attitude rather than the requested one, including unchanged attitudes', () => {
    const changed = storyTile(tool('set_npc_disposition', "Elder Maren's disposition shifts: **neutral → unfriendly**. Reason: \"Broken promise\".", { npc: 'Maren', disposition: 'allied' }));
    expect(changed).toMatchObject({ title: 'Elder Maren', portrait: 'Elder Maren', disposition: { before: 'neutral', after: 'unfriendly' }, tone: 'danger' });
    expect(storyTile(tool('set_npc_disposition', 'Maren remains **friendly**. Reason: "Helped again".')).disposition).toEqual({ before: 'friendly', after: 'friendly' });
});

it('does not announce a change when a tool is pending, refused or failed', () => {
    const args = { npc: 'Maren', disposition: 'allied', add: 'The well is clean.' };
    expect(storyTile(tool('set_npc_disposition', null, args))).toMatchObject({ pending: true, subtitle: 'In progress…' });
    const refused = storyTile(tool('set_npc_disposition', 'Maren is hostile and will not silently revert to allied. Pass clear_reason.', args));
    expect(refused.disposition).toBeUndefined();
    expect(storyTile(tool('scene_note', 'Not added: there are already 12 notes here.', args))).toMatchObject({ title: 'Scene note', tone: 'warning' });
    expect(storyTile({ ...tool('set_npc_disposition', 'Connection failed.', args), isError: true })).toMatchObject({ title: 'NPC attitude · failed', tone: 'danger' });
});

it('extracts a saved fact and its original location, including remove-and-add operations', () => {
    expect(storyTile(tool('scene_note', 'Removed #2. Noted #3 (here, at Millhaven): The well is fouled; the villagers want it cleaned.'))).toMatchObject({
        title: 'The well is fouled', subtitle: 'Fact recorded', context: 'Millhaven',
    });
    expect(storyTile(tool('scene_note', 'Noted #4 (everywhere): The party promised to return.')).context).toBe('Everywhere');
    expect(storyTile(tool('scene_note', 'Removed #3.')).subtitle).toBe('Fact cleared');
});

it('uses awarded XP per member after splitting, not the requested total', () => {
    expect(storyTile(tool('award_xp', 'Awarded **101 XP** split across 2 living party members (**+50 XP each**).', { amount: 101, split: true })).title).toBe('+50 XP each');
    expect(storyTile(tool('award_xp', 'Splitting 1 XP across 2 characters gives 0 XP each.', { amount: 1 })).title).toBe('Experience');
});

it('groups adjacent ordinary outcomes without crossing dialogue or dice', () => {
    const note = tool('scene_note', 'Noted #1 (everywhere): A promise was made.');
    const xp = tool('award_xp', 'Awarded **+50 XP each** to 2 living party members.');
    const dm: Item = { kind: 'dm', key: 'dm', text: 'What now?', thinking: '', streaming: false, timestamp: 2 };
    const dice = tool('skill_check', 'Roll');
    const items = [note, xp, dm, note, dice, xp];
    const rows = groupStoryTiles(items);
    expect(rows.map(row => row.kind)).toEqual(['story_tiles', 'dm', 'story_tiles', 'tool', 'story_tiles']);
    expect(rows[0]).toMatchObject({ key: 'story-scene_note', items: [note, xp] });
    expect(items).toHaveLength(6);
    expect(groupStoryTiles([note])[0].key).toBe(rows[0].key); // Arriving neighbors keep expansion mounted.
});

it('renders historical tool results with the same outcome data as live ones', () => {
    const result = 'Quest accepted: **Clear the well** (from Maren).';
    const [saved] = fromTranscript([{ kind: 'tool', name: 'update_quest', result, args: {}, isError: false, timestamp: 1 }]);
    expect(storyTile(saved as ToolItem)).toEqual(storyTile(tool('update_quest', result)));
    expect(storyTile(saved as ToolItem)).toMatchObject({ title: 'Clear the well', subtitle: 'Quest accepted' });
});
