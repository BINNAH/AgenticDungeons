/** Component preview: /test/fixtures/action-tiles.html with dev:web. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { ToolCard } from '../../src/play/items';
import { StoryTiles } from '../../src/play/StoryTiles';
import type { ToolItem } from '../../src/play/story-tiles';
import type { CombatEvent } from '../../src/lib/types';
import { usePlay } from '../../src/store/play';
import { useAnimations } from '../../src/store/animation';
import brin from '../../../engine/src/campaigns/goblin-cave/brin-the-smith.webp';
import maren from '../../../engine/src/campaigns/goblin-cave/elder-maren.webp';
import goblin from '../../../engine/src/campaigns/goblin-cave/goblin.webp';

usePlay.setState({ portraits: { aria: maren, bram: brin, goblin } });
const events: CombatEvent[] = [
    { type: 'combat_start', round: 1 },
    { type: 'attack', attacker: 'Aria', target: 'Goblin 1', roll: 20, modifier: 5, total: 25, ac: 15, hit: true, crit: true },
    { type: 'damage', attacker: 'Aria', target: 'Goblin 1', amount: 12, formula: '2d6+3', hp: 0, hp_max: 7, killed: true },
    { type: 'ally_speech', characterId: 'aria', name: 'Aria', text: 'Time for a nap, little goblins!' },
    { type: 'text', content: 'Aria says: "Time for a nap, little goblins!"' },
    { type: 'ally_speech', characterId: 'bram', name: 'Bram', text: 'Light them up!' },
    { type: 'attack', attacker: 'Goblin 2', target: 'Bram', roll: 4, modifier: 4, total: 8, ac: 16, hit: false },
    { type: 'miss', attacker: 'Goblin 2', target: 'Bram' },
    { type: 'heal', caster: 'Aria', target: 'Bram', amount: 6, formula: '1d8+3', hp: 6, hp_max: 20 },
    { type: 'dying_end', characterId: 'bram', name: 'Bram', reason: 'healed' },
    { type: 'attack', attacker: 'Aria', target: 'Goblin 2', roll: 16, modifier: 5, total: 21, ac: 15, hit: true, spell: 'Fire Bolt' },
    { type: 'damage', attacker: 'Aria', target: 'Goblin 2', amount: 8, formula: '1d10', hp: 0, hp_max: 7, killed: true, spell: 'Fire Bolt' },
    { type: 'combat_end', reason: 'victory', xp_total: 100, xp_each: 50 },
];
const battle: ToolItem = { kind: 'tool', key: 'combat-preview', name: 'unit_action', result: 'Combat resolved.', args: {}, isError: false, events, live: false, timestamp: 1 };
const actions: ToolItem[] = [
    { name: 'unit_action', result: 'Aria attacks... nothing? Specify a target.' },
    { name: 'unit_action', result: 'Bram takes the Dodge action. Attacks against Bram have disadvantage until next turn.' },
    { name: 'equip_item', result: 'Aria stows Dagger and equips Longsword (1d8 slashing).' },
    { name: 'give_item', result: 'Aria gives 2× Potion of Healing to Bram.' },
    { name: 'rest', result: 'Bram takes a short rest. Spends 1× d10: [4] +2 CON = 6 HP recovered. HP: 12/20.' },
    { name: 'rest', result: 'The party takes a long rest. 8 hours pass.\n- Aria: HP 18/18, spell slots restored\n- Bram: HP 20/20' },
    { name: 'set_condition', result: 'Bram is no longer **poisoned**.' },
    { name: 'prepare_spells', result: 'Aria prepares 2/4 spells: Shield, Sleep.' },
    { name: 'use_feature', result: 'Bram uses Action Surge! Bram can take an extra Action on this turn.' },
    { name: 'level_up', result: '**Aria** leveled up to **Level 3 Wizard**! (Level 2 → 3)' },
    { name: 'drop_item', result: 'Aria drops Dagger by the well. It stays here until someone takes it.' },
    { name: 'unit_action', result: 'Bram takes the Help action, giving Aria advantage on their next ability check or attack.' },
].map((example, index) => ({ ...example, kind: 'tool', key: `action-${index}`, args: {}, isError: false, events: [], live: false, timestamp: index }));

function Preview() {
    const [holding, setHolding] = useState(false);
    const [opened, setOpened] = useState(false);
    return <main className="max-w-3xl mx-auto p-4 sm:p-6 w-full">
        <h1 className="font-display text-gold text-lg mb-3">Dungeon Master</h1>
        <section aria-label="Battle outcomes preview">
            <p className="mb-4">Steel flashes in the dark. Aria strikes as Bram draws the goblins' attention.</p>
            <ToolCard item={battle} battleAction={{ kind: 'live', onOpen: () => setOpened(true) }} />
            {opened && <p role="status">Battle view requested</p>}
        </section>
        <section aria-label="Other action previews" className="mt-6">
            <p className="mb-4">Every choice leaves its mark on the adventure.</p>
            <StoryTiles items={actions} />
        </section>
        <button type="button" className="mt-6 text-sm text-dim" aria-pressed={holding} onClick={() => {
            setHolding(!holding); useAnimations.setState({ queue: holding ? [] : [battle.key] });
        }}>Toggle battlefield animation</button>
    </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
