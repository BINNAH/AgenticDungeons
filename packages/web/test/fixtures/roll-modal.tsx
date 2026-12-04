/** Manual integration fixture: /test/fixtures/roll-modal.html with dev:web.
 * Check centering, minimize/expand, skip, five-second dismissal, consecutive
 * rolls, persistent chat cards, and reduced motion without a saved campaign.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { socket } from '../../src/lib/socket';
import { PlaySurface } from '../../src/play/PlaySurface';
import { enqueueAnimation, resetAnimations } from '../../src/store/animation';
import { usePlay } from '../../src/store/play';
import { useSettings } from '../../src/store/settings';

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
    ],
    players: [{ id: socket.playerId ?? 'preview-player', name: 'Aria', online: true, characterIds: ['aria'] }],
});
let serial = 0;
function roll(advantage = false, ally = false) {
    const key = `preview-check-${++serial}`;
    const who = ally ? 'Bram' : 'Aria';
    const result = advantage
        ? `**${who}** — perception check (DC 12)\nd20 advantage (Keen senses): [4, 18] → 18 +1 = **19** vs DC 12\n**PASS**`
        : `**${who}** — perception check (DC 12)\nd20: 7 +1 = **8** vs DC 12\n**FAIL**`;
    if (!ally) enqueueAnimation(key);
    usePlay.setState(s => ({ items: [...s.items,
        { kind: 'tool', key, name: 'skill_check', args: {}, result, isError: false, events: [], live: true, timestamp: Date.now() },
        { kind: 'dm', key: `${key}-dm`, text: 'The story continues after the dice settle.', thinking: '', streaming: false, timestamp: Date.now() },
    ] }));
}

const root = createRoot(document.getElementById('root')!);
root.render(<StrictMode><div className="h-dvh flex flex-col overflow-hidden">
    <header className="shrink-0 flex gap-4 p-2 border-b border-line text-xs">
        <button type="button" onClick={() => roll()}>Preview my check</button>
        <button type="button" onClick={() => roll(true)}>Preview my advantage</button>
        <button type="button" onClick={() => roll(false, true)}>Preview ally inline</button>
    </header>
    <PlaySurface sessionId="roll-modal-fixture" />
</div></StrictMode>);
if (import.meta.hot) {
    import.meta.hot.accept();
    import.meta.hot.dispose(() => { root.unmount(); resetAnimations(); });
}
