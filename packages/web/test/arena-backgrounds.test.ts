import { expect, it } from 'vitest';
import type { ArenaBackground, CombatEvent } from '../src/lib/types';
import { encounterBackground, withArenaBackgrounds } from '../src/play/arena-backgrounds';
import type { Item } from '../src/play/transcript';

const tool = (key: string, events: CombatEvent[]): Item => ({ kind: 'tool', key, name: 'action', args: {}, result: '', isError: false, events, live: false, timestamp: 0 });
const opening = (key: string) => tool(key, [{ type: 'combat_start', round: 1 }]);
const background = (key: string): ArenaBackground => ({ toolCallId: key, location: key, status: 'ready', url: `/${key}.png` });

it('keeps a background tied to the opening through attacks, playback and later fights', () => {
    const items = [opening('forest'), tool('attack', []), opening('cave')];
    const backgrounds = withArenaBackgrounds({}, [background('forest'), background('cave')]);
    expect(encounterBackground(items, backgrounds, 'attack')).toBe('/forest.png');
    expect(encounterBackground(items, backgrounds)).toBe('/cave.png');
    expect(encounterBackground(items.slice(0, 2), backgrounds)).toBe('/forest.png');
});

it('falls back for missing, pending or failed artwork and never borrows another encounter image', () => {
    const items = [opening('forest'), opening('cave')];
    const forest = { forest: background('forest') };
    expect(encounterBackground(items, forest)).toBeNull();
    expect(encounterBackground([tool('mid-fight', [])], forest)).toBeNull();
    for (const status of ['pending', 'failed'] as const) {
        expect(encounterBackground(items, { ...forest, cave: { ...background('cave'), status } })).toBeNull();
    }
});

it('keeps a ready WebSocket image when an older REST snapshot arrives', () => {
    const current = withArenaBackgrounds({}, [background('forest')]);
    const merged = withArenaBackgrounds(current, [{ ...background('forest'), status: 'pending', url: null }]);
    expect(merged.forest).toEqual(background('forest'));
});
