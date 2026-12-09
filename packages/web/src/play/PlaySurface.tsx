import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconChat, IconSword } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import { DiceTray } from '../dice/DiceTray';
import { socket } from '../lib/socket';
import { useAnimations } from '../store/animation';
import { myCharacterIds, useNarration, usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { buildSlimHistory, extractBattleBubbles, latestBattleDm, revealedBattleItems } from './battle-chat';
import { BattleDmRibbon, BattleHistoryDrawer } from './BattleCinemaOverlay';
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
    const tableChat = usePlay(s => s.tableChat);
    const hasTableChat = tableChat.length > 0;
    const dmReveal = usePlay(s => s.dmReveal);
    const allyReveal = usePlay(s => s.allyReveal);
    const busy = usePlay(s => s.busy);
    const players = usePlay(s => s.players);
    const say = usePlay(s => s.say);
    const playerRoll = usePlay(s => s.playerRoll);
    const initiative = usePlay(s => s.initiative);
    const publicVote = usePlay(s => s.publicVote);
    const queue = useAnimations(s => s.queue);
    const dmThinking = useSettings(s => s.dmThinking);
    const narrationKey = useNarration(s => s.key);
    const narrationSpeech = useNarration(s => s.speech);
    const voteNeedsMe = !!publicVote && publicVote.entries.some(e => e.kind === 'human' && !e.voted && e.playerId === socket.playerId);
    const needsAttention = (!!playerRoll && playerRoll.playerId === socket.playerId) || !!initiative || voteNeedsMe;
    const battle = useBattlePresentation();
    const liveAvailable = !!battle && !loading;
    const [replayState, setReplayState] = useState<{ key: string; run: number } | null>(null);
    const encounters = useMemo(() => loading ? [] : completedEncounters(items), [items, loading]);
    const replay = replayState ? encounters.find(encounter => encounter.key === replayState.key) ?? null : null;
    const [watching, setWatching] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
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
    const id = useId();
    const content = useRef<HTMLDivElement>(null);
    const story = useRef<HTMLElement>(null);
    const launcher = useRef<HTMLElement | null>(null);
    const battleView = watching && (liveAvailable || !!replay);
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
        onClosePanel?.();
    }, [liveAvailable, liveKey, onClosePanel]);

    // Keep the battlefield through its final animation, then restore the story.
    useEffect(() => {
        if (!liveAvailable && !replay) setWatching(false);
    }, [liveAvailable, replay]);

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
    const liveBattleCinema = battleView && !replay && liveAvailable;

    useEffect(() => {
        if (!liveBattleCinema || hasPanel) setHistoryOpen(false);
    }, [liveBattleCinema, hasPanel]);

    const battleRevealed = useMemo(
        () => liveBattleCinema
            ? revealedBattleItems(items, tableChat, dmReveal, allyReveal, queue, dmThinking)
            : null,
        [liveBattleCinema, items, tableChat, dmReveal, allyReveal, queue, dmThinking],
    );

    const battleFighters = useMemo(() => {
        if (!liveBattleCinema || !battle) return [];
        const byName = new Map<string, { name: string; side: 'pc' | 'ally' | 'npc' }>();
        for (const f of [...battle.initial.fighters, ...battle.table.fighters]) {
            byName.set(f.name.toLowerCase(), { name: f.name, side: f.side });
        }
        return [...byName.values()];
    }, [liveBattleCinema, battle]);

    const unitBubbles = useMemo(() => {
        if (!battleRevealed || !battle) return undefined;
        return extractBattleBubbles(battleRevealed.revealed, battleFighters, battle.cast.isMine);
    }, [battleRevealed, battle, battleFighters]);

    const dmRibbon = useMemo(() => {
        if (!battleRevealed || !battle) return null;
        const combat = battle.game?.combat;
        const currentTurn = combat?.active ? combat.initiative[combat.currentTurn] : undefined;
        const myIds = myCharacterIds(players);
        return latestBattleDm({
            revealedGame: battleRevealed.revealedGame,
            fighters: battleFighters,
            busy,
            dmReveal,
            narrationKey,
            narrationSpeech,
            hasPlayerRoll: !!playerRoll,
            holdAt: battleRevealed.holdAt,
            totalItems: items.length,
            round: combat?.active ? combat.round : undefined,
            turnName: currentTurn?.name,
            isMyTurn: !!currentTurn && myIds.includes(currentTurn.id),
        });
    }, [battleRevealed, battle, battleFighters, players, busy, dmReveal, narrationKey, narrationSpeech, playerRoll, items.length]);

    const slimHistory = useMemo(
        () => battleRevealed && battle ? buildSlimHistory(battleRevealed.revealed, battle.cast.side) : [],
        [battleRevealed, battle],
    );
    const historyCount = useMemo(
        () => slimHistory.filter(e => e.kind !== 'round').length,
        [slimHistory],
    );
    const toggleHistory = useCallback(() => setHistoryOpen(open => !open), []);

    // In fullscreen battle, the drawer menu offers a direct jump back to the full story.
    const sidebarItems: SessionPanelItem[] = [
        {
            id: 'chat',
            label: battleView ? 'Story' : 'Chat',
            icon: <IconChat size={17} />,
            active: !battleView && !hasPanel,
            disabled: !battleView,
            controlsId: `${id}-story`,
            ariaLabel: battleView ? 'Return to full story chat' : 'Chat (available in battle view)',
            onSelect: () => {
                setMenuOpen(false);
                backToStory();
            },
        },
        ...(panelItems ?? []),
    ];

    return (
        <div className={cx('play-layout', battleView && 'is-battle-fullscreen', battleView && hasPanel && 'has-battle-panel')}>
            <SessionSidebar menuOpen={menuOpen} setMenuOpen={setMenuOpen} onOpenSettings={onOpenSettings} panelItems={sidebarItems} characterNavigation={characterNavigation} drawerMode={battleView} />
            <div className="play-main" inert={menuOpen}>
                <div className={cx('play-body', hasPanel && 'has-panel')}>
                    {renderedPanel}
                    <main className="play-surface">
                        <div className={cx('play-workspace', battleView && 'is-battle')}>
                            <section ref={story} id={`${id}-story`} className="play-story" hidden={battleView} aria-label="Session story" tabIndex={-1}>
                                <div className="play-chat">
                                    {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                                        : !items.length && !hasTableChat ? <SessionIntro onPick={say} />
                                            : <Transcript onOpenEncounter={openBattle} onOpenLiveBattle={openLiveBattle} battleControlsId={id} />}
                                </div>
                            </section>
                            <div className="play-stage" hidden={!battleView}>
                                <div ref={content} id={id} role="region" tabIndex={-1} aria-label={replay ? 'Battle replay' : 'Battle animation'}
                                    onKeyDown={event => { if (battleView && !historyOpen && event.key === 'Escape') { event.preventDefault(); backToStory(); } }}
                                    className="play-content is-combat">
                                    <div className="play-battle" hidden={!battleView || !!replay}>
                                        {liveAvailable && <BattlePanel battle={battle} watching={battleView && !replay} onDiceHost={mountDiceHost} onBack={backToStory} storyId={`${id}-story`}
                                            bubbles={unitBubbles} historyOpen={historyOpen} historyCount={historyCount} onHistoryToggle={toggleHistory} />}
                                    </div>
                                    {replay && replayState && <div className="play-battle" hidden={!battleView}>
                                        <BattleReplay key={`${replay.key}-${replayState.run}`} encounter={replay} onBack={backToStory} storyId={`${id}-story`} />
                                    </div>}
                                </div>
                            </div>
                        </div>
                        <DiceTray battleHost={battleView && !replay ? diceHost : null} />
                        {!replay && <>
                            {!battleView && <InitiativeReady onOpenBattle={openLiveBattle} />}
                            <PublicVoteDock />
                            <PlayerRoll battleHost={battleView ? diceHost : null} />
                            {liveBattleCinema ? (
                                <div className="battle-cinema-dock">
                                    <BattleDmRibbon
                                        data={dmRibbon}
                                        historyOpen={historyOpen}
                                        onToggleHistory={toggleHistory}
                                        historyCount={historyCount}
                                    />
                                    <SeatBar />
                                    <Composer key={sessionId} sessionId={sessionId} />
                                </div>
                            ) : (
                                <>
                                    <SeatBar />
                                    <Composer key={sessionId} sessionId={sessionId} />
                                </>
                            )}
                        </>}
                        <BattleHistoryDrawer
                            open={historyOpen && liveBattleCinema}
                            entries={slimHistory}
                            onClose={() => setHistoryOpen(false)}
                            onBackToStory={backToStory}
                        />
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
