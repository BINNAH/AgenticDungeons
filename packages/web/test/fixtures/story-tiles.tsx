/** Component preview: /test/fixtures/story-tiles.html with dev:web. */
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { SceneNoteCard, parseSceneNote } from '../../src/play/SceneNoteCard';
import { StoryTiles } from '../../src/play/StoryTiles';
import type { ToolItem } from '../../src/play/story-tiles';
import { usePlay } from '../../src/store/play';
import brinPortrait from '../../../engine/src/campaigns/goblin-cave/brin-the-smith.webp';
import marenPortrait from '../../../engine/src/campaigns/goblin-cave/elder-maren.webp';

// Reuse bundled artwork for the preview's sample player and merchant.
usePlay.setState({
    portraits: { 'brin the smith': brinPortrait },
    party: [{ id: 'aria', name: 'Aria Moonfall', gender: 'Female', race: 'Elf', class: 'Wizard', level: 3,
        backstory: null, appearance: null, appearance_expanded: null, portrait: null, portraitUrl: marenPortrait, portraitsGenerating: false,
        stats: null, hp_max: 18, hp_current: 15, ac: 12, inventory: null, spell_state: null, voice_id: null,
        xp: 0, died_at: null, created_at: 0, updated_at: 0, is_active: true, joined_at: 0, auto_combat: false, player: 'Aria' }],
});

const portraits: ToolItem[] = [
    { name: 'trade_with_npc', result: '**Brin the Smith** (merchant) — Gold on hand: 40gp\n\nFor sale:\n- Potion of Healing: 50gp' },
    { name: 'read_character', result: '# Aria Moonfall\nLevel 3 Female Elf Wizard\nHP: 15/18 | AC: 12' },
    { name: 'trade_with_npc', result: 'Aria Moonfall buys 2× Potion of Healing from Brin the Smith for 100gp. (Aria Moonfall: 5gp left)' },
    { name: 'read_character', result: '# Bram\nLevel 2 Human Fighter\nHP: 20/20 | AC: 16' },
].map((example, index) => ({ ...example, kind: 'tool', key: `portrait-${index}`, args: {}, isError: false, events: [], live: false, timestamp: index }));

const loot: ToolItem[] = [
    'Aria takes Dagger (A dented iron dagger lying by the well, dropped in the last raid).\n1 item of loot remains here.',
    'Aria takes +5gp (A small coin purse spilled near the smithy).\nNothing else to take here.',
    'Bram takes 2× Potion of Healing.\nNothing else to take here.',
    'Aria takes Mysterious Keepsake.\nNothing else to take here.',
].map((result, index) => ({ kind: 'tool', key: `loot-${index}`, name: 'take_item', result, args: {}, isError: false, events: [], live: false, timestamp: index }));

const examples: ToolItem[] = [
    { name: 'set_npc_disposition', result: 'Elder Maren\'s disposition shifts: **neutral → unfriendly**. Reason: "The party fouled the village well".' },
    { name: 'award_xp', result: 'Awarded **101 XP** split across 2 living party members (**+50 XP each**).\n- Aria: 200/300 XP\n- Bram: 250/300 XP' },
    { name: 'update_quest', result: 'Quest accepted: **Clear the well** (from Elder Maren).\nRestore fresh water to the village.' },
].map((example, index) => ({ ...example, kind: 'tool', key: `preview-${index}`, args: { reason: 'Preview outcome' }, isError: false, events: [], live: false, timestamp: index }));

const notes = [
    'Noted #1 (here, at Millhaven): The well is fouled; the villagers want it cleaned before sundown.',
    'Removed #1. Noted #2 (here, at Millhaven): The town well has been purified and the villagers can draw clean water again.',
    'Removed #2.',
].map(result => parseSceneNote(result)!);

createRoot(document.getElementById('root')!).render(
    <main className="max-w-3xl mx-auto p-4 sm:p-6">
        <h1 className="font-display text-gold text-lg mb-3">Dungeon Master</h1>
        <section aria-label="Character and trade previews">
            <p className="mb-4">Brin lays out his wares while you take stock of the party's talents.</p>
            <StoryTiles items={portraits.slice(0, 2)} />
            <p className="my-5">Supplies in hand, you prepare for the road ahead.</p>
            <StoryTiles items={portraits.slice(2)} />
        </section>
        <hr className="border-line my-6" />
        <p className="mb-4">A glint of iron by the well catches your eye. Nearby, a few coins lie scattered in the dust.</p>
        <StoryTiles items={loot.slice(0, 2)} />
        <p className="my-5">You gather the supplies and tuck away a curious little keepsake.</p>
        <StoryTiles items={loot.slice(2)} />
        <hr className="border-line my-6" />
        <p className="mb-4">The quest is still on the table — barely — but you've made an impression. What now?</p>
        <div className="space-y-2.5 mb-4">
            {notes.map((note, index) => <SceneNoteCard key={index} note={note} toolKey={`note-${index}`} />)}
        </div>
        <StoryTiles items={examples.slice(0, 2)} />
        <p className="my-5">Make amends, and the village may yet welcome you back.</p>
        <StoryTiles items={examples.slice(2)} />
    </main>,
);
