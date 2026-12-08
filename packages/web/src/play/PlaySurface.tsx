import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconChat, IconSword, IconX } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import { DiceTray } from '../dice/DiceTray';
import { socket } from '../lib/socket';
import { usePlay } from '../store/play';
import { BattlePanel, BattleReplay, useBattlePresentation } from './BattlePanel';
import { SessionIntro, Transcript } from './ChatView';
import { Composer, SeatBar } from './Composer';
import { InitiativeReady, PlayerRoll } from './PlayerRoll';
import { PublicVoteDock } from './PublicVoteCard';
import { completedEncounters, type Encounter } from './encounters';
import { SessionSidebar, type SessionCharacterNavigation, type SessionPanelItem } from './SessionSidebar';
import './play-surface.css';

export type { SessionPanelItem };

export interface PlaySurfacePanelContext {
    encounters: Encounter[];
    openEncounter: (encounter: Encounter) => void;
    openLiveBattle?: () => void;
}

/** Battle takes the stage while story, scene, map, quests, notes, battles, and character share one side panel. */
export function PlaySurface({ sessionId, panel, panelItems, characterNavigation, onOpenSettings, onClosePanel }: {
    sessionId: string;
    panel?: ReactNode | ((ctx: PlaySurfacePanelContext) => ReactNode);
    panelItems?: SessionPanelItem[];
    onOpenSettings?: () => void;
    onClosePanel?: () => void;
    characterNavigation?: SessionCharacterNavigation;
}) {
    const loading = usePlay(s => s.loading);
    const items = usePlay(s => s.items);
    const hasTableChat = usePlay(s => s.tableChat.length > 0);
    const say = usePlay(s => s.say);
    const playerRoll = usePlay(s => s.playerRoll);
    const initiative = usePlay(s => s.initiative);
    const publicVote = usePlay(s => s.publicVote);
    const voteNeedsMe = !!publicVote && publicVote.entries.some(e => e.kind === 'human' && !e.voted && e.playerId === socket.playerId);
    const needsAttention = (!!playerRoll && playerRoll.playerId === socket.playerId) || !!initiative || voteNeedsMe;
    const battle = useBattlePresentation();
    const liveAvailable = !!battle && !loading;
    const [replayState, setReplayState] = useState<{ key: string; run: number } | null>(null);
    const encounters = useMemo(() => loading ? [] : completedEncounters(items), [items, loading]);
    const replay = replayState ? encounters.find(encounter => encounter.key === replayState.key) ?? null : null;
    const [watching, setWatching] = useState(false);
    const [diceHost, setDiceHost] = useState<HTMLDivElement | null>(null);
    const diceHostRef = useRef<HTMLDivElement | null>(null);
    // CombatEvents remounts between ready-up and each action. Move the same portal
    // container into its new slot so an unfinished initiative throw never restarts.
    const mountDiceHost = useCallback((slot: HTMLDivElement | null) => {
        if (!slot) return;
        const host = diceHostRef.current ??= document.createElement('div');
        slot.appendChild(host);
        setDiceHost(host);
    }, []);
    const [menuOpen, setMenuOpen] = useState(false);
    const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
    const [chatSinceIndex, setChatSinceIndex] = useState(0);
    const [lastReadItemCount, setLastReadItemCount] = useState(0);
    const id = useId();
    const content = useRef<HTMLDivElement>(null);
    const story = useRef<HTMLElement>(null);
    const launcher = useRef<HTMLElement | null>(null);
    const battleView = watching && (liveAvailable || !!replay);
    const isGridBattle = battleView && (replay ? replay.events.some(e => e.type === 'grid_init') : !!battle?.hasGrid);
    const openedBattle = useRef<string | null>(null);
    const liveKey = liveAvailable ? battle.ready?.toolCallId ?? battle.selected?.openingKey
        ?? (battle.game?.combat?.active ? 'active-combat' : null) : null;

    // Open once per encounter (including ready-up and joining mid-fight). Returning
    // to story stays respected until a new fight, even as initiative rolls arrive.
    useEffect(() => {
        if (!liveAvailable) openedBattle.current = null;
        if (!liveKey || liveKey === openedBattle.current) return;
        openedBattle.current = liveKey;
        setReplayState(null);
        setWatching(true);
        setChatDrawerOpen(false);
        setChatSinceIndex(Math.max(0, items.length - 1));
        setLastReadItemCount(items.length);
        onClosePanel?.();
    }, [liveAvailable, liveKey, onClosePanel, items.length]);

    // Keep the battlefield through its final animation, then restore the story.
    useEffect(() => {
        if (!liveAvailable && !replay) {
            setWatching(false);
            setChatDrawerOpen(false);
        }
    }, [liveAvailable, replay]);

    // Clear unread dot whenever the transcript drawer is open.
    useEffect(() => {
        if (chatDrawerOpen) setLastReadItemCount(items.length);
    }, [chatDrawerOpen, items.length]);

    const unreadChat = isGridBattle && !chatDrawerOpen && items.length > lastReadItemCount;

    const openBattle = (encounter?: Encounter) => {
        launcher.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setReplayState(prev => encounter ? { key: encounter.key, run: (prev?.run ?? 0) + 1 } : null);
        setWatching(true);
        onClosePanel?.();
        requestAnimationFrame(() => content.current?.focus());
    };
    const backToStory = () => {
        setWatching(false);
        setReplayState(null);
        onClosePanel?.();
        requestAnimationFrame(() => {
            if (launcher.current?.isConnected && launcher.current.getClientRects().length) launcher.current.focus();
            else story.current?.focus();
        });
    };
    const openLiveBattle = liveAvailable && !battleView ? () => openBattle() : undefined;
    const renderedPanel = typeof panel === 'function'
        ? panel({ encounters, openEncounter: openBattle, openLiveBattle })
        : panel;
    const hasPanel = !!renderedPanel;
    // On phones, the existing Battle tab restores the combined battle/chat view.
    const sidebarItems: SessionPanelItem[] = [
        {
            id: 'chat',
            label: 'Chat',
            icon: <IconChat size={17} />,
            active: battleView && !hasPanel,
            disabled: !battleView,
            controlsId: `${id}-story`,
            ariaLabel: battleView ? 'Open battle chat' : 'Chat (available in battle view)',
            onSelect: () => {
                onClosePanel?.();
                setMenuOpen(false);
                requestAnimationFrame(() => story.current?.focus());
            },
        },
        ...(panelItems ?? []),
    ];

    const fullscreenGrid = isGridBattle && !hasPanel;
    const toggleChatDrawer = useCallback(() => {
        setChatDrawerOpen(prev => {
            const next = !prev;
            if (next) setLastReadItemCount(items.length);
            return next;
        });
    }, [items.length]);

    return (
        <div className={cx('play-layout', fullscreenGrid && 'is-fullscreen-grid')}>
            <SessionSidebar menuOpen={menuOpen} setMenuOpen={setMenuOpen} onOpenSettings={onOpenSettings} panelItems={sidebarItems} characterNavigation={characterNavigation} />
            <div className="play-main" inert={menuOpen}>
                <div className={cx('play-body', hasPanel && 'has-panel')}>
                    {renderedPanel}
                    <main className="play-surface">
                        <div className={cx('play-workspace', battleView && 'is-battle', fullscreenGrid && 'is-fullscreen-grid')}>
                            <section ref={story} id={`${id}-story`} className="play-story" hidden={battleView && (hasPanel || fullscreenGrid)} aria-label="Session story" tabIndex={-1}>
                                <div className="play-chat">
                                    {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                                        : !items.length && !hasTableChat ? <SessionIntro onPick={say} />
                                            : <Transcript onOpenEncounter={openBattle} onOpenLiveBattle={openLiveBattle} battleControlsId={id} />}
                                </div>
                            </section>
                            <div className="play-stage" hidden={!battleView}>
                                <div ref={content} id={id} role="region" tabIndex={-1} aria-label={replay ? 'Battle replay' : 'Battle animation'}
                                    onKeyDown={event => {
                                        if (event.key === 'Escape') {
                                            event.preventDefault();
                                            if (chatDrawerOpen) setChatDrawerOpen(false);
                                            else if (battleView) backToStory();
                                        }
                                    }}
                                    className="play-content is-combat">
                                    <div className="play-battle" hidden={!battleView || !!replay}>
                                        {liveAvailable && <BattlePanel
                                            battle={battle}
                                            watching={battleView && !replay}
                                            onDiceHost={mountDiceHost}
                                            onBack={backToStory}
                                            storyId={`${id}-story`}
                                            fullscreen={fullscreenGrid}
                                            onOpenMenu={() => setMenuOpen(true)}
                                            onOpenChat={toggleChatDrawer}
                                            unreadChat={unreadChat}
                                            chatSinceIndex={chatSinceIndex}
                                        />}
                                    </div>
                                    {replay && replayState && <div className="play-battle" hidden={!battleView}>
                                        <BattleReplay
                                            key={`${replay.key}-${replayState.run}`}
                                            encounter={replay}
                                            onBack={backToStory}
                                            storyId={`${id}-story`}
                                            fullscreen={fullscreenGrid}
                                            onOpenMenu={() => setMenuOpen(true)}
                                            onOpenChat={toggleChatDrawer}
                                        />
                                    </div>}
                                </div>
                            </div>
                        </div>

                        {/* Slide-over (desktop) / slide-up bottom sheet (phone) Transcript Drawer in Fullscreen Grid Mode */}
                        {fullscreenGrid && chatDrawerOpen && (
                            <>
                                <div className="grid-chat-backdrop" onClick={() => setChatDrawerOpen(false)} aria-hidden="true" />
                                <aside className="grid-chat-drawer" role="dialog" aria-label="Battle transcript">
                                    <div className="grid-chat-drawer-head">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <IconChat size={15} className="text-gold shrink-0" />
                                            <h2 className="text-xs font-bold uppercase tracking-wider text-gold truncate">Battle Transcript</h2>
                                        </div>
                                        <button type="button" className="grid-chat-drawer-close" onClick={() => setChatDrawerOpen(false)} aria-label="Close battle transcript">
                                            <IconX size={15} />
                                        </button>
                                    </div>
                                    <div className="grid-chat-drawer-body">
                                        {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                                            : !items.length && !hasTableChat ? <SessionIntro onPick={say} />
                                                : <Transcript onOpenEncounter={openBattle} onOpenLiveBattle={openLiveBattle} battleControlsId={id} />}
                                    </div>
                                </aside>
                            </>
                        )}

                        <DiceTray battleHost={battleView && !replay ? diceHost : null} />
                        {!replay && <>
                            {!battleView && <InitiativeReady onOpenBattle={openLiveBattle} />}
                            <PublicVoteDock />
                            <PlayerRoll battleHost={battleView ? diceHost : null} />
                            <SeatBar />
                            <Composer key={sessionId} sessionId={sessionId} floating={fullscreenGrid} />
                        </>}
                    </main>
                </div>
                {panelItems && panelItems.length > 0 && (
                    <nav className="session-bottom-bar" aria-label="Session views">
                        <button type="button" className="session-bottom-tab" aria-current={!hasPanel ? 'page' : undefined}
                            aria-label={hasPanel && needsAttention ? `${battleView ? 'Battle' : 'Story'} (roll waiting)` : undefined}
                            onClick={() => onClosePanel?.()}>
                            {battleView ? <IconSword size={17} /> : <IconChat size={17} />}
                            <span>{battleView ? 'Battle' : 'Story'}</span>
                            {hasPanel && needsAttention && <span className="session-bottom-dot" aria-hidden="true" />}
                        </button>
                        {panelItems.map(item => (
                            <button key={item.id} type="button" className="session-bottom-tab"
                                aria-current={item.active ? 'page' : undefined}
                                aria-controls={item.active ? item.controlsId : undefined}
                                onClick={event => { if (!item.active) item.onSelect(event.currentTarget); }}>
                                {item.icon}
                                <span>{item.label}{item.badge != null && item.badge > 0 ? ` (${item.badge})` : ''}</span>
                            </button>
                        ))}
                    </nav>
                )}
            </div>
        </div>
    );
}
