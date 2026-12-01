import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconChat, IconSword, IconX } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { BattlePanel, BattleReplay, useBattlePresentation } from './BattlePanel';
import { SessionIntro, Transcript } from './ChatView';
import { Composer, SeatBar } from './Composer';
import { PlayerRoll } from './PlayerRoll';
import { groupEncounters, type Encounter } from './encounters';
import { SessionSidebar, type SessionView } from './SessionSidebar';
import './play-surface.css';

/** Live play and completed encounters share the battlefield and chat presentations. */
export function PlaySurface({ sessionId, panel, panelControls, onOpenSettings }: {
    sessionId: string; panel?: ReactNode; panelControls?: ReactNode; onOpenSettings?: () => void;
}) {
    const loading = usePlay(s => s.loading);
    const items = usePlay(s => s.items);
    const say = usePlay(s => s.say);
    const battle = useBattlePresentation();
    const liveAvailable = !!battle && !loading;
    const [replayKey, setReplayKey] = useState<string | null>(null);
    const replay = useMemo(() => !loading && replayKey
        ? groupEncounters(items).find((item): item is Encounter => item.kind === 'encounter' && item.key === replayKey) ?? null
        : null, [items, replayKey, loading]);
    const available = liveAvailable || !!replay;
    const [view, setView] = useState<SessionView>('combat');
    const [menuOpen, setMenuOpen] = useState(false);
    const combatChat = useSettings(s => s.combatChat);
    const setSettings = useSettings(s => s.set);
    const id = useId();
    const content = useRef<HTMLDivElement>(null);
    const viewTabs = useRef<Partial<Record<SessionView, HTMLButtonElement | null>>>({});
    const replayLauncher = useRef<HTMLElement | null>(null);

    // A new encounter opens in combat mode; individual actions never steal the tab.
    useEffect(() => {
        if (liveAvailable) { setReplayKey(null); setView('combat'); }
    }, [liveAvailable]);
    const openReplay = (encounter: Encounter) => {
        replayLauncher.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setReplayKey(encounter.key);
        setView('combat');
        requestAnimationFrame(() => content.current?.focus());
    };
    const exitReplay = () => {
        setReplayKey(null);
        setView('chat');
        requestAnimationFrame(() => {
            if (replayLauncher.current?.isConnected && replayLauncher.current.getClientRects().length) replayLauncher.current.focus();
            else content.current?.focus();
        });
    };
    const combatView = available && view === 'combat';
    const currentView = combatView ? 'combat' : 'chat';
    const showChat = !combatView || combatChat;
    const battleStatus = replay ? 'Completed battle replay' : battle?.ready ? 'Roll initiative' : battle?.game?.combat?.active ? 'Combat in progress' : 'Battle complete';

    return (
        <div className="play-layout">
            <SessionSidebar view={currentView} battleAvailable={available} battleStatus={battleStatus} contentId={id}
                menuOpen={menuOpen} setMenuOpen={setMenuOpen} onView={setView} onOpenSettings={onOpenSettings} />
            <main className="play-surface" inert={menuOpen}>
                <div className={cx('play-workspace', !!panel && !replay && 'has-panel')}>
                    <div className={cx('play-stage', available && 'has-mobile-views')}>
                        {available && <div className={cx('play-view-bar', !!replay && 'is-replay')}>
                            {replay && <span className="play-replay-label">Battle replay</span>}
                            <div className="play-view-tabs" role="tablist" aria-label={replay ? 'Battle replay view' : 'Session view'}>
                                {(['combat', 'chat'] as const).map(tab => <button key={tab} type="button" role="tab"
                                    ref={node => { viewTabs.current[tab] = node; }}
                                    aria-selected={currentView === tab} aria-controls={id} tabIndex={currentView === tab ? 0 : -1}
                                    onClick={() => setView(tab)} onKeyDown={event => {
                                        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                                        event.preventDefault();
                                        const next = event.key === 'Home' ? 'combat' : event.key === 'End' ? 'chat' : tab === 'combat' ? 'chat' : 'combat';
                                        setView(next); viewTabs.current[next]?.focus();
                                    }}>
                                    {tab === 'combat' ? <IconSword size={16} /> : <IconChat size={16} />}
                                    {tab === 'combat' ? 'Combat' : 'Chat'}
                                </button>)}
                            </div>
                            {replay && <button type="button" className="play-exit-replay" onClick={exitReplay}><IconX size={15} /> Exit replay</button>}
                        </div>}
                        <div ref={content} id={id} role="tabpanel" tabIndex={0} aria-label={combatView ? 'Combat' : 'Chat'}
                            className={cx('play-content', combatView && 'is-combat', combatView && !showChat && 'is-chat-hidden')}>
                            <div className="play-battle" hidden={!combatView || !!replay}>
                                {liveAvailable && <BattlePanel battle={battle} />}
                            </div>
                            {replay && <div className="play-battle" hidden={!combatView}>
                                <BattleReplay key={replay.key} encounter={replay} />
                            </div>}
                            <section id={`${id}-chat`} className="play-chat" hidden={!showChat} aria-label={replay ? 'Battle replay chat' : combatView ? 'Combat chat log' : 'Session chat'}>
                                {combatView && <header className="play-chat-header">
                                    <span><IconChat size={13} /> Chat log</span>
                                    <div className="flex items-center gap-2">
                                        <button type="button" onClick={() => { setView('chat'); content.current?.focus(); }}>Expand chat ↗</button>
                                        <button type="button" aria-label="Hide combat chat log" title="Hide combat chat log"
                                            onClick={() => { setSettings({ combatChat: false }); content.current?.focus(); }}><IconX size={13} /></button>
                                    </div>
                                </header>}
                                <div className="play-transcript" hidden={!!replay}>
                                    {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                                        : !items.length && !combatView ? <SessionIntro onPick={say} /> : <Transcript compact={combatView && !replay} onOpenEncounter={openReplay} />}
                                </div>
                                {replay && <Transcript key={replay.key} compact={combatView} encounter={replay} onOpenEncounter={openReplay} />}
                            </section>
                        </div>
                    </div>
                    {!replay && panel}
                </div>
                {!replay && <>
                    <PlayerRoll />
                    <SeatBar />
                    <Composer key={sessionId} sessionId={sessionId} panelControls={panelControls} />
                </>}
            </main>
        </div>
    );
}
