import { expect, it } from 'vitest';
import { groupStoryTiles, storyTile, type ToolItem } from '../src/play/story-tiles';
import { fromTranscript, type Item } from '../src/play/transcript';

function tool(name: string, result: string | null, args: unknown = {}): ToolItem {
    return { kind: 'tool', key: name, name, result, args, isError: false, events: [], live: false, timestamp: 1 };
}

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
