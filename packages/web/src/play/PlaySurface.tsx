import { useEffect, useId, useRef, useState } from 'react';
import { IconChat, IconSword } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import { usePlay } from '../store/play';
import { BattlePanel, useBattlePresentation } from './BattlePanel';
import { SessionIntro, Transcript } from './ChatView';
import { Composer, SeatBar } from './Composer';
import './play-surface.css';

/** One viewport, with the same transcript and draft in either presentation. */
export function PlaySurface({ sessionId }: { sessionId: string }) {
    const loading = usePlay(s => s.loading);
    const empty = usePlay(s => s.items.length === 0);
    const say = usePlay(s => s.say);
    const battle = useBattlePresentation();
    const available = !!battle && !loading;
    const [view, setView] = useState<'combat' | 'chat'>('combat');
    const id = useId();
    const tabs = useRef<(HTMLButtonElement | null)[]>([]);

    // A new encounter opens in combat mode; individual actions never steal the tab.
    useEffect(() => { if (!available) setView('combat'); }, [available]);
    const combatView = available && view === 'combat';

    return (
        <main className="play-surface">
            {available && <div className="play-view-bar">
                <div role="tablist" aria-label="Session view" className="play-view-tabs">
                    {(['combat', 'chat'] as const).map((tab, index) => <button key={tab} type="button" role="tab"
                        id={`${id}-${tab}-tab`} aria-selected={view === tab} aria-controls={`${id}-view`}
                        tabIndex={view === tab ? 0 : -1} ref={node => { tabs.current[index] = node; }}
                        onClick={() => setView(tab)} onKeyDown={event => {
                            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                            event.preventDefault();
                            const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
                            setView(next === 0 ? 'combat' : 'chat');
                            tabs.current[next]?.focus();
                        }}>
                        {tab === 'combat' ? <IconSword size={15} /> : <IconChat size={15} />}
                        {tab === 'combat' ? 'Combat' : 'Chat'}
                    </button>)}
                </div>
                <span className="play-view-hint">{battle.ready ? 'Roll initiative' : battle.game?.combat?.active ? 'Combat in progress' : 'Battle complete'}</span>
            </div>}
            <div id={`${id}-view`} role={available ? 'tabpanel' : undefined}
                aria-labelledby={available ? `${id}-${view}-tab` : undefined}
                className={cx('play-content', combatView && 'is-combat')}>
                <div className="play-battle" hidden={!combatView}>
                    {available && <BattlePanel battle={battle} />}
                </div>
                <section className="play-chat" aria-label={combatView ? 'Combat chat log' : 'Session chat'}>
                    {combatView && <header className="play-chat-header">
                        <span><IconChat size={13} /> Chat log</span>
                        <button type="button" onClick={() => { setView('chat'); tabs.current[1]?.focus(); }}>Expand chat ↗</button>
                    </header>}
                    {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                        : empty && !combatView ? <SessionIntro onPick={say} /> : <Transcript compact={combatView} />}
                </section>
            </div>
            <SeatBar />
            <Composer key={sessionId} sessionId={sessionId} />
        </main>
    );
}
