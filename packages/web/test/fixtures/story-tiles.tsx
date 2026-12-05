/** Component preview: /test/fixtures/story-tiles.html with dev:web. */
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { StoryTiles } from '../../src/play/StoryTiles';
import type { ToolItem } from '../../src/play/story-tiles';

const examples: ToolItem[] = [
    { name: 'set_npc_disposition', result: 'Elder Maren\'s disposition shifts: **neutral → unfriendly**. Reason: "The party fouled the village well".' },
    { name: 'scene_note', result: 'Noted #1 (here, at Millhaven): The well is fouled; the villagers want it cleaned.' },
    { name: 'award_xp', result: 'Awarded **101 XP** split across 2 living party members (**+50 XP each**).\n- Aria: 200/300 XP\n- Bram: 250/300 XP' },
    { name: 'update_quest', result: 'Quest accepted: **Clear the well** (from Elder Maren).\nRestore fresh water to the village.' },
].map((example, index) => ({ ...example, kind: 'tool', key: `preview-${index}`, args: { reason: 'Preview outcome' }, isError: false, events: [], live: false, timestamp: index }));

createRoot(document.getElementById('root')!).render(
    <main className="max-w-3xl mx-auto p-4 sm:p-6">
        <h1 className="font-display text-gold text-lg mb-3">Dungeon Master</h1>
        <p className="mb-4">The quest is still on the table — barely — but you've made an impression. What now?</p>
        <StoryTiles items={examples.slice(0, 2)} />
        <p className="my-5">Make amends, and the village may yet welcome you back.</p>
        <StoryTiles items={examples.slice(2)} />
    </main>,
);
