import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { IconChat, IconX } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { BattlePanel, useBattlePresentation } from './BattlePanel';
import { SessionIntro, Transcript } from './ChatView';
import { Composer, SeatBar } from './Composer';
import { SessionSidebar, type SessionView } from './SessionSidebar';
import './play-surface.css';

/** One viewport, with the same transcript and draft in either presentation. */
export function PlaySurface({ sessionId, panel, panelControls, onOpenSettings }: {
    sessionId: string; panel?: ReactNode; panelControls?: ReactNode; onOpenSettings?: () => void;
}) {
    const loading = usePlay(s => s.loading);
    const empty = usePlay(s => s.items.length === 0);
    const say = usePlay(s => s.say);
    const battle = useBattlePresentation();
    const available = !!battle && !loading;
    const [view, setView] = useState<SessionView>('combat');
    const [menuOpen, setMenuOpen] = useState(false);
    const combatChat = useSettings(s => s.combatChat);
    const setSettings = useSettings(s => s.set);
    const id = useId();
    const content = useRef<HTMLDivElement>(null);

    // A new encounter opens in combat mode; individual actions never steal the tab.
    useEffect(() => { if (available) setView('combat'); }, [available]);
    const combatView = available && view === 'combat';
    const currentView = combatView ? 'combat' : 'chat';
    const showChat = !combatView || combatChat;
    const battleStatus = battle?.ready ? 'Roll initiative' : battle?.game?.combat?.active ? 'Combat in progress' : 'Battle complete';

    return (
        <div className="play-layout">
            <SessionSidebar view={currentView} battleAvailable={available} battleStatus={battleStatus} contentId={id}
                menuOpen={menuOpen} setMenuOpen={setMenuOpen} onView={setView} onOpenSettings={onOpenSettings} />
            <main className="play-surface" inert={menuOpen}>
                <div className={cx('play-workspace', !!panel && 'has-panel')}>
                    <div className="play-stage">
                        <div ref={content} id={id} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-${currentView}-tab`}
                            className={cx('play-content', combatView && 'is-combat', combatView && !showChat && 'is-chat-hidden')}>
                            <div className="play-battle" hidden={!combatView}>
                                {available && <BattlePanel battle={battle} />}
                            </div>
                            <section id={`${id}-chat`} className="play-chat" hidden={!showChat} aria-label={combatView ? 'Combat chat log' : 'Session chat'}>
                                {combatView && <header className="play-chat-header">
                                    <span><IconChat size={13} /> Chat log</span>
                                    <div className="flex items-center gap-2">
                                        <button type="button" onClick={() => { setView('chat'); content.current?.focus(); }}>Expand chat ↗</button>
                                        <button type="button" aria-label="Hide combat chat log" title="Hide combat chat log"
                                            onClick={() => { setSettings({ combatChat: false }); content.current?.focus(); }}><IconX size={13} /></button>
                                    </div>
                                </header>}
                                {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                                    : empty && !combatView ? <SessionIntro onPick={say} /> : <Transcript compact={combatView} />}
                            </section>
                        </div>
                    </div>
                    {panel}
                </div>
                <SeatBar />
                <Composer key={sessionId} sessionId={sessionId} panelControls={panelControls} />
            </main>
        </div>
    );
}
