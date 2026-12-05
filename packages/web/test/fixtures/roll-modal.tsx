/** Manual integration fixture: /test/fixtures/roll-modal.html with dev:web.
 * Check ready/rolling geometry across separate acknowledgement/result messages, minimize/expand, skip, result auto-close,
 * consecutive rolls, compact chat placeholders, and reduced motion.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { socket } from '../../src/lib/socket';
import { PlaySurface } from '../../src/play/PlaySurface';
import { enqueueAnimation, resetAnimations } from '../../src/store/animation';
import { usePlay } from '../../src/store/play';
import { useSettings } from '../../src/store/settings';
import { dismissDice, reducedDiceMotion, useDiceTray } from '../../src/dice/presentation';

socket.playerId = 'preview-player';
useSettings.setState({ sfx: false, voice: false, dice: 'full' });
usePlay.setState({
    loading: false,
    campaignName: 'Roll modal preview',
    items: [],
    gameState: null,
    seated: true,
    party: [
        { id: 'aria', name: 'Aria', auto_combat: false } as never,
        { id: 'bram', name: 'Bram', auto_combat: true } as never,
        { id: 'cora', name: 'Cora', auto_combat: false } as never,
    ],
    players: [
        { id: socket.playerId ?? 'preview-player', name: 'Aria', online: true, characterIds: ['aria'] },
        { id: 'other-player', name: 'Cora', online: true, characterIds: ['cora'] },
    ],
});
let serial = 0;
function roll(advantage = false, ally = false, otherPlayer = false) {
    if (usePlay.getState().playerRoll) return;
    const last = useDiceTray.getState().last;
    if (last) dismissDice(last.id);
    const key = `preview-check-${++serial}`;
    const who = otherPlayer ? 'Cora' : ally ? 'Bram' : 'Aria';
    const result = advantage
        ? `**${who}** — perception check (DC 12)\nd20 advantage (Keen senses): [4, 18] → 18 +1 = **19** vs DC 12\n**PASS**`
        : `**${who}** — perception check (DC 12)\nd20: 7 +1 = **8** vs DC 12\n**FAIL**`;
    const finish = () => {
        if (useSettings.getState().dice !== 'off' && !reducedDiceMotion()) enqueueAnimation(key);
        usePlay.setState(s => ({ playerRoll: null, dmActive: false, items: [
            ...s.items.map(item => item.key === key && item.kind === 'tool' ? { ...item, result } : item),
            { kind: 'dm', key: `${key}-dm`, text: 'The story continues after the dice settle.', thinking: '', streaming: false, timestamp: Date.now() },
        ] }));
    };
    usePlay.setState(s => ({ dmActive: true, items: [...s.items,
        { kind: 'tool', key, name: 'skill_check', args: {}, result: null, isError: false, events: [], live: true, timestamp: Date.now() },
    ], playerRoll: ally ? null : {
        id: key, toolCallId: key, characterId: 'aria', name: who, playerId: socket.playerId,
        label: 'Perception check', reason: 'Scanning the square for anything notable nearby.',
        dice: advantage ? '1d20 +1 advantage' : '1d20 +1', check: { dc: 12, modifier: 1 },
    }, roll: () => {
        // The server acknowledges the click before publishing the engine result.
        window.setTimeout(() => usePlay.setState({ playerRoll: null }), 100);
        window.setTimeout(finish, 350);
    } }));
    if (ally) finish();
}

const root = createRoot(document.getElementById('root')!);
root.render(<StrictMode><div className="h-dvh flex flex-col overflow-hidden">
    <header className="shrink-0 flex flex-wrap gap-4 p-2 border-b border-line text-xs">
        <button type="button" onClick={() => roll()}>Preview my check</button>
        <button type="button" onClick={() => roll(true)}>Preview my advantage</button>
        <button type="button" onClick={() => roll(false, true)}>Preview ally inline</button>
        <button type="button" onClick={() => roll(true, true)}>Preview ally advantage</button>
        <button type="button" onClick={() => roll(false, true, true)}>Preview other player</button>
        <select aria-label="Dice speed" defaultValue="full" onChange={event => useSettings.setState({ dice: event.target.value as 'full' | 'quick' | 'off' })}>
            <option value="full">Full animation</option><option value="quick">Quick animation</option><option value="off">Animations off</option>
        </select>
    </header>
    <PlaySurface sessionId="roll-modal-fixture" />
</div></StrictMode>);
if (import.meta.hot) {
    import.meta.hot.accept();
    import.meta.hot.dispose(() => { root.unmount(); resetAnimations(); });
}
