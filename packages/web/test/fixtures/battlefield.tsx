/** Manual integration fixture: run dev:web, then /test/fixtures/battlefield.html.
 * Real battlefield host, transcript, queue, and composer; no server or saved campaign.
 * Check HP at impact, held narration, replay isolation, skip, off, reduced motion,
 * and narrow/short viewports. The counters must not change during replay.
 */
import { StrictMode, useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { create } from 'zustand';
import '../../src/index.css';
import { IconCompass, IconUser } from '../../src/components/icons';
import { PlaySurface } from '../../src/play/PlaySurface';
import { ScenePanel } from '../../src/play/ScenePanel';
import { SessionPanel } from '../../src/play/SessionPanel';
import { CharacterSheet } from '../../src/components/sheet/CharacterSheet';
import { applyBattleEvents, battleFromTable } from '../../src/components/combat/battle';
import type { CombatEvent, GameState, InitiativePrompt, PartyMember } from '../../src/lib/types';
import { socket } from '../../src/lib/socket';
import type { Item } from '../../src/play/transcript';
import { enqueueAnimation, resetAnimations, useAnimations } from '../../src/store/animation';
import { usePlay } from '../../src/store/play';
import { useSettings, type DiceMode } from '../../src/store/settings';

const useDiagnostics = create(() => ({ hpUpdates: 0, completions: 0, lastImpact: 'none' }));
// Emulate the browser preference event without changing the user's OS settings.
const nativeMatchMedia = window.matchMedia.bind(window);
const reducedMedia = nativeMatchMedia('(prefers-reduced-motion: reduce)');
let reduced = reducedMedia.matches;
Object.defineProperty(reducedMedia, 'matches', { get: () => reduced });
window.matchMedia = query => query === reducedMedia.media ? reducedMedia : nativeMatchMedia(query);
useSettings.setState({ sfx: false, voice: false, dice: 'full' });
let serial = 0;
let started = 0;
let settle: (() => void) | undefined;
let readyTimer: ReturnType<typeof setTimeout> | undefined;
const originalPlayerId = socket.playerId;
socket.playerId = 'fixture-player';
const revealHp = usePlay.getState().revealHp;
const rollInitiative = usePlay.getState().rollInitiative;
const roll = usePlay.getState().roll;
usePlay.setState({ revealHp(name, hp) {
    revealHp(name, hp);
    useDiagnostics.setState(s => ({ hpUpdates: s.hpUpdates + 1, lastImpact: `${name} → ${hp} at ${Math.round(performance.now() - started)}ms` }));
}, say: () => {} });
const unsubscribeAnimations = useAnimations.subscribe((state, previous) => {
    if (previous.queue.length && !state.queue.length && settle) {
        const finish = settle; settle = undefined; finish();
        useDiagnostics.setState(s => ({ completions: s.completions + 1 }));
    }
});

const attack: CombatEvent = { type: 'attack', attacker: 'Aria', target: 'Goblin 1', roll: 16, modifier: 4, total: 20, ac: 15, hit: true };
const damage: CombatEvent = { type: 'damage', attacker: 'Aria', target: 'Goblin 1', amount: 7, formula: '1d8+2', hp: 0, hp_max: 7, killed: true };
const scenarios: Record<string, CombatEvent[]> = {
    Melee: [attack, damage],
    Spell: [{ ...attack, attacker: 'Seren', spell: 'Fire Bolt' }, { ...damage, attacker: 'Seren', spell: 'Fire Bolt' }],
    Arrow: [{ ...attack, ranged: true }, damage],
    Miss: [{ ...attack, hit: false, roll: 3, total: 7 }, { type: 'miss', attacker: 'Aria', target: 'Goblin 1' }],
    Heal: [{ type: 'heal', caster: 'Bram', target: 'Aria', amount: 5, formula: '1d8+2', hp: 17, hp_max: 20 }],
    Self: [{ type: 'heal', caster: 'Aria', target: 'Aria', amount: 5, formula: '1d8+2', hp: 17, hp_max: 20 }],
    Save: [
        { type: 'save', target: 'Goblin 1', ability: 'dex', roll: 14, modifier: 2, total: 16, dc: 12, saved: true },
        { ...damage, attacker: 'Seren', spell: 'Burning Hands', amount: 3, hp: 4, killed: false },
        { type: 'save', target: 'Goblin 2', ability: 'dex', roll: 4, modifier: 2, total: 6, dc: 12, saved: false },
        { ...damage, attacker: 'Seren', target: 'Goblin 2', spell: 'Burning Hands', amount: 6, hp: 1, killed: false },
    ],
    Enemy: [{ ...attack, attacker: 'Goblin 2', target: 'Aria' }, { ...damage, attacker: 'Goblin 2', target: 'Aria', amount: 4, hp: 8, hp_max: 20, killed: false }],
    Revive: [{ type: 'death_save', characterId: 'Aria', name: 'Aria', roll: 20, result: 'nat_20_revive' }, { type: 'dying_end', characterId: 'Aria', name: 'Aria', reason: 'nat_20' }],
    Victory: [attack, damage, { type: 'combat_end', reason: 'victory', xp_total: 100 }],
};
function member(name: string, index: number): PartyMember {
    return { id: name, name, gender: null, race: 'Human', class: index === 1 ? 'Wizard' : 'Fighter', level: 2,
        backstory: null, appearance: null, appearance_expanded: null, portrait: null, portraitUrl: null, portraitsGenerating: false,
        stats: { str: 14, dex: 14, con: 14, int: 14, wis: 14, cha: 14 }, hp_max: 20, hp_current: 12, ac: 14,
        inventory: null, spell_state: null, voice_id: null, xp: 0, died_at: null, created_at: 0, updated_at: 0,
        is_active: true, joined_at: 0, auto_combat: index > 1, player: name };
}
function tool(key: string, events: CombatEvent[]): Item {
    return { kind: 'tool', key, name: 'unit_action', args: {}, result: 'Combat resolved.', isError: false, live: true, timestamp: 0, events };
}
function run(name: string) {
    settle = undefined; clearTimeout(readyTimer); resetAnimations();
    const party = ['Aria', 'Seren', 'Bram', ...(name === 'Crowd' ? ['Elowen of the Silver Grove', 'Thorn', 'Mira'] : [])].map(member);
    if (name === 'Revive') party[0].hp_current = 0;
    const enemies = Array.from({ length: name === 'Crowd' ? 8 : 3 }, (_, i) => ({ id: `g${i}`, name: `Goblin ${i + 1}`, hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: .25 }));
    const initiative = [...party.map(p => ({ id: p.id, name: p.name, type: p.auto_combat ? 'ally' as const : 'pc' as const, initiative: 18 })), ...enemies.map(e => ({ id: e.id, name: e.name, type: 'npc' as const, initiative: 12 }))];
    const game: GameState = { enemies, combat: { active: true, round: 1, initiative, currentTurn: 0, enemies, log: [] } };
    const opening: CombatEvent[] = [
        { type: 'combat_start', round: 1 },
        { type: 'initiative', entries: initiative.map(p => ({ name: p.name, characterType: p.type, roll: p.initiative - 2, modifier: 2, total: p.initiative })) },
        { type: 'party_status', members: party.map(p => ({ name: p.name, hp: p.hp_current!, hp_max: p.hp_max!, ac: p.ac! })) },
        { type: 'enemy_status', enemies },
    ];
    const events = name === 'Initiative' || name === 'Ready up' ? opening : scenarios[name] ?? scenarios.Melee;
    const key = `fixture-${++serial}`;
    const final = applyBattleEvents(battleFromTable(game, party), events);
    const items: Item[] = [
        { kind: 'dm', key: `${key}-before`, text: 'The goblins bar the ruined gate. Aria raises her sword as Seren gathers a spark of light.', thinking: '', streaming: false, timestamp: 0 },
        ...(name === 'Initiative' || name === 'Ready up' ? [] : [tool(`${key}-opening`, opening)]), tool(key, events),
        { kind: 'dm', key: `${key}-after`, text: 'After the action: the dust settles across the battlefield. What do you do next?', thinking: '', streaming: false, timestamp: 0 },
    ];
    usePlay.setState({ gameState: game, party, items, loading: false, busy: false, initiative: null, playerRoll: null, dmActive: false, revealedInitiatives: [],
        players: [{ id: 'fixture-player', name: 'Aria', characterIds: ['Aria'], online: true }, { id: 'fixture-seren', name: 'Seren', characterIds: ['Seren'], online: true }] });
    useDiagnostics.setState({ hpUpdates: 0, completions: 0, lastImpact: 'none' });
    if (name === 'Ready up') {
        const results = opening[1];
        if (results.type !== 'initiative') return;
        const prompt: InitiativePrompt = { id: `${key}-ready`, toolCallId: key, opening: opening.filter(e => e.type !== 'initiative'), entries: initiative.map((p, i) => ({
            characterId: p.id, name: p.name, modifier: 2, characterType: p.type, playerId: p.type === 'pc' ? p.name === 'Aria' ? 'fixture-player' : 'fixture-seren' : null,
            ...(p.type === 'pc' ? {} : { result: results.entries[i] }),
        })) };
        // Simulate server broadcasts only in this UI lab. Socket tests cover real authority.
        usePlay.setState({ gameState: { enemies, combat: null }, items: items.slice(0, 1), busy: true, initiative: prompt, revealedInitiatives: [key],
            rollInitiative(id, characterId) {
                const current = usePlay.getState().initiative;
                if (!current || id !== current.id || current.entries.find(e => e.characterId === characterId)?.result) return;
                const next = { ...current, entries: current.entries.map(e => e.characterId === characterId ? { ...e, result: results.entries.find(r => r.name === e.name) } : e) };
                usePlay.setState({ initiative: next });
                if (next.entries.every(e => e.result)) readyTimer = setTimeout(() => {
                    settle = () => usePlay.setState({ gameState: game, busy: false });
                    started = performance.now();
                    enqueueAnimation(key);
                    usePlay.setState({ initiative: null, items });
                }, 1600);
            },
        });
        return;
    }
    settle = () => usePlay.setState({
        party: party.map(p => ({ ...p, hp_current: final.fighters.find(f => f.name === p.name)?.hp ?? p.hp_current })),
        gameState: { ...game, combat: { ...game.combat!, active: !final.outcome, enemies: enemies.map(e => ({ ...e, hp: final.fighters.find(f => f.name === e.name)?.hp ?? e.hp })) } },
    });
    if (name === 'Your roll') {
        usePlay.setState({ items: items.slice(0, -1).map(item => item.key === key && item.kind === 'tool' ? { ...item, result: null, events: [] } : item),
            dmActive: true, playerRoll: { id: key, toolCallId: key, characterId: 'Aria', name: 'Aria', playerId: socket.playerId, label: 'Attack', dice: '1d20 +4' },
            roll() {
                readyTimer = setTimeout(() => {
                    usePlay.setState({ playerRoll: null });
                    readyTimer = setTimeout(() => { started = performance.now(); enqueueAnimation(key); usePlay.setState({ items, dmActive: false }); }, 250);
                }, 100);
            },
        });
        return;
    }
    started = performance.now(); enqueueAnimation(key);
}
function Fixture() {
    const diagnostics = useDiagnostics();
    const dice = useSettings(s => s.dice);
    const ready = usePlay(s => s.initiative);
    const party = usePlay(s => s.party);
    const [panel, setPanel] = useState<string | null>(null);
    const closePanel = useCallback(() => setPanel(null), []);
    const character = party.find(c => c.id === panel);
    return <div className="h-dvh flex flex-col overflow-hidden">
        <header className="shrink-0 h-12 px-3 flex items-center gap-2 border-b border-line">
            <span className="font-display text-sm">Battlefield lab</span>
            <select aria-label="Scenario" className="bg-surface text-xs" defaultValue="Melee" onChange={e => run(e.target.value)}>
                {['Your roll', 'Ready up', 'Initiative', ...Object.keys(scenarios), 'Crowd'].map(name => <option key={name}>{name}</option>)}
            </select>
            <select aria-label="Playback speed" className="bg-surface text-xs" value={dice} onChange={e => useSettings.setState({ dice: e.target.value as DiceMode })}>
                <option value="full">Full</option><option value="quick">Quick</option><option value="off">Off</option>
            </select>
            <label className="text-[10px] inline-flex gap-1"><input type="checkbox" aria-label="Emulate reduced motion" defaultChecked={reduced} onChange={e => {
                reduced = e.target.checked;
                reducedMedia.dispatchEvent(new MediaQueryListEvent('change', { matches: reduced, media: reducedMedia.media }));
            }} />Reduce</label>
        </header>
        {ready && <div className="shrink-0 px-3 py-1 text-xs bg-surface2"><button type="button" disabled={!!ready.entries.find(e => e.name === 'Seren')?.result}
            onClick={() => usePlay.getState().rollInitiative(ready.id, 'Seren')}>Simulate Seren’s roll on another device</button></div>}
        <PlaySurface sessionId="battlefield-fixture" onClosePanel={closePanel}
            panelItems={[
                { id: 'scene', label: 'Scene', icon: <IconCompass size={17} />, active: panel === 'scene', controlsId: 'fixture-panel', ariaLabel: 'Toggle scene', onSelect: () => setPanel(panel === 'scene' ? null : 'scene') },
                { id: 'character', label: 'Character', icon: <IconUser size={17} />, active: !!character, controlsId: 'fixture-panel', ariaLabel: 'Toggle character', onSelect: () => setPanel(character ? null : 'Aria') },
            ]}
            panel={panel && <SessionPanel id="fixture-panel" title={character?.name ?? 'Scene'} onClose={closePanel}>
                {character ? <CharacterSheet character={character} /> : <div className="p-3"><ScenePanel /></div>}
            </SessionPanel>} />
        <output className="shrink-0 text-[10px] text-dim px-2" aria-label="Playback diagnostics">HP updates: {diagnostics.hpUpdates} · Completed: {diagnostics.completions} · Impact: {diagnostics.lastImpact}</output>
    </div>;
}
run('Melee');
const root = createRoot(document.getElementById('root')!);
root.render(<StrictMode><Fixture /></StrictMode>);
if (import.meta.hot) {
    // Hot updates release the old root, timers, and emulated browser preference.
    import.meta.hot.accept();
    import.meta.hot.dispose(() => {
        settle = undefined;
        clearTimeout(readyTimer);
        unsubscribeAnimations();
        root.unmount();
        resetAnimations();
        window.matchMedia = nativeMatchMedia;
        socket.playerId = originalPlayerId;
        usePlay.setState({ revealHp, rollInitiative, roll });
    });
}
