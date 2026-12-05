import { expect, it } from 'vitest';
import { storyTile, storyTileHasDetails, type ToolItem } from '../src/play/story-tiles';

const tool = (name: string, result: string | null): ToolItem => ({ kind: 'tool', key: name, name, result,
    args: { character_name: 'Wrong character', target: 'Wrong target' }, isError: false, events: [], live: false, timestamp: 1 });

it('offers expansion only when a tool result adds to the visible summary', () => {
    expect(storyTileHasDetails(tool('unknown_tool', 'Nothing to report.'))).toBe(false);
    expect(storyTileHasDetails(tool('unknown_tool', ''))).toBe(false);
    expect(storyTileHasDetails(tool('unknown_tool', null))).toBe(false);
    expect(storyTileHasDetails(tool('unknown_tool', 'First line.\nAn additional important detail.'))).toBe(true);
    expect(storyTileHasDetails(tool('read_character', '# Aria\nLevel 3 Wizard\nHP: 15/18 | AC: 12'))).toBe(true);
    expect(storyTileHasDetails(tool('set_condition', 'Aria is no longer **poisoned**.'))).toBe(false);
    expect(storyTileHasDetails(tool('set_condition', 'Aria is now **poisoned**. (Disadvantage on attacks and checks.)'))).toBe(true);
    expect(storyTileHasDetails(tool('give_item', 'Aria gives Dagger to Bram.'))).toBe(false);
    expect(storyTileHasDetails(tool('give_item', 'Aria gives 5gp to Bram. (10gp left.)'))).toBe(true);
});

it('presents incomplete actions as requests to fix, with no invented target portrait', () => {
    const model = storyTile(tool('unit_action', 'Aria attacks... nothing? Specify a target.'));
    expect(model).toMatchObject({ category: 'Attack · Not resolved', title: 'Choose a target', portrait: 'Aria', tone: 'warning' });
    expect(model.targetPortrait).toBeUndefined();
    expect(storyTile(tool('unit_action', 'Aria tries to cast... what spell? Specify spell name in detail.')))
        .toMatchObject({ title: 'Choose a spell', portrait: 'Aria', tone: 'warning' });
});

it('distinguishes equipped and unequipped gear, including replacing an equipped weapon', () => {
    expect(storyTile(tool('equip_item', 'Aria stows Dagger and equips Longsword (1d8 slashing).')))
        .toMatchObject({ category: 'Equipment · Equipped', title: 'Longsword', subtitle: 'Equipped by Aria', itemIcon: 'sword' });
    expect(storyTile(tool('equip_item', 'Aria removes Chain Mail. AC is now 12.')))
        .toMatchObject({ category: 'Equipment · Unequipped', title: 'Chain Mail', itemIcon: 'armor' });
});

it('uses both participants in gifts and help without confusing quantities or balances', () => {
    expect(storyTile(tool('give_item', 'Aria gives 5gp to Bram. (Aria: 10gp left, Bram: 5gp)')))
        .toMatchObject({ title: '5 gp', portrait: 'Aria', targetPortrait: 'Bram', subtitle: 'Aria → Bram' });
    expect(storyTile(tool('unit_action', 'Aria takes the Help action, giving Bram advantage on their next ability check or attack.')))
        .toMatchObject({ category: 'Help', portrait: 'Aria', targetPortrait: 'Bram' });
});

it('uses recorded rest, condition, spell and level results', () => {
    expect(storyTile(tool('rest', 'Aria takes a short rest. Spends 1× d8: [4] +2 CON = 6 HP recovered. HP: 12/18.')))
        .toMatchObject({ category: 'Short rest', portrait: 'Aria', subtitle: 'Rested · 12/18 HP' });
    expect(storyTile(tool('set_condition', 'Aria is no longer **poisoned**.')))
        .toMatchObject({ title: 'Aria', subtitle: 'No longer poisoned', tone: 'good' });
    expect(storyTile(tool('prepare_spells', 'Aria prepares 2/4 spells: Shield, Sleep.')))
        .toMatchObject({ portrait: 'Aria', subtitle: '2/4 prepared · Shield, Sleep' });
    expect(storyTile(tool('level_up', '**Aria** leveled up to **Level 3 Wizard**! (Level 2 → 3)')))
        .toMatchObject({ category: 'Level up', portrait: 'Aria', subtitle: 'Level 3 Wizard' });
});

it('leaves refused and pending actions out of completed action cards', () => {
    for (const [name, result] of [
        ['equip_item', 'Aria doesn\'t have "Dagger" in their inventory.'],
        ['rest', 'Cannot rest during combat.'],
        ['use_feature', 'Aria has no expended spell slots to recover.'],
        ['set_condition', 'Aria does not have the poisoned condition.'],
        ['prepare_spells', 'Unknown spell "Wish". Nothing changed.'],
    ]) {
        expect(storyTile(tool(name, result)).portrait).toBeUndefined();
        expect(storyTile(tool(name, null)).pending).toBe(true);
    }
});
