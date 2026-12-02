import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconBack } from '../components/icons';
import { cx, Spinner } from '../components/ui';
import { DiceTray } from '../dice/DiceTray';
import { usePlay } from '../store/play';
import { BattlePanel, BattleReplay, useBattlePresentation } from './BattlePanel';
import { SessionIntro, Transcript } from './ChatView';
import { Composer, SeatBar } from './Composer';
import { InitiativeReady, PlayerRoll } from './PlayerRoll';
import { completedEncounters, type Encounter } from './encounters';
import { SessionSidebar } from './SessionSidebar';
import './play-surface.css';

/** Battle takes the stage while story, table, and character share one side panel. */
export function PlaySurface({ sessionId, panel, panelControls, onOpenSettings, onClosePanel }: {
    sessionId: string; panel?: ReactNode; panelControls?: ReactNode; onOpenSettings?: () => void; onClosePanel?: () => void;
}) {
    const loading = usePlay(s => s.loading);
    const items = usePlay(s => s.items);
    const say = usePlay(s => s.say);
    const battle = useBattlePresentation();
    const liveAvailable = !!battle && !loading;
    const [replayState, setReplayState] = useState<{ key: string; run: number } | null>(null);
    const encounters = useMemo(() => loading ? [] : completedEncounters(items), [items, loading]);
    const replay = replayState ? encounters.find(encounter => encounter.key === replayState.key) ?? null : null;
    const [watching, setWatching] = useState(false);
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

    return (
        <div className="play-layout">
            <SessionSidebar menuOpen={menuOpen} setMenuOpen={setMenuOpen} onOpenSettings={onOpenSettings} />
            <main className="play-surface" inert={menuOpen}>
                <div className={cx('play-workspace', battleView && 'is-battle', !!panel && 'has-panel')}>
                    <div className="play-stage" hidden={!battleView}>
                        <div className="play-view-bar">
                            <span className="play-view-title">{replay ? 'Battle replay' : 'Battle animation'}</span>
                            <button type="button" className="play-battle-link" onClick={backToStory} aria-controls={`${id}-story`}>
                                <IconBack size={15} /> Back to story
                            </button>
                        </div>
                        <div ref={content} id={id} role="region" tabIndex={-1} aria-label="Battle animation"
                            onKeyDown={event => { if (battleView && event.key === 'Escape') { event.preventDefault(); backToStory(); } }}
                            className="play-content is-combat">
                            <div className="play-battle" hidden={!battleView || !!replay}>
                                {liveAvailable && <BattlePanel battle={battle} watching={battleView && !replay} />}
                            </div>
                            {replay && replayState && <div className="play-battle" hidden={!battleView}>
                                <BattleReplay key={`${replay.key}-${replayState.run}`} encounter={replay} />
                            </div>}
                        </div>
                    </div>
                    <section ref={story} id={`${id}-story`} className="play-story" hidden={battleView && !!panel} aria-label="Session story" tabIndex={-1}>
                        <div className="play-chat">
                            {loading ? <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                                : !items.length ? <SessionIntro onPick={say} />
                                    : <Transcript onOpenEncounter={openBattle} onOpenLiveBattle={openLiveBattle} battleControlsId={id} />}
                        </div>
                    </section>
                    {panel}
                </div>
                <DiceTray />
                {!replay && <>
                    {!battleView && <InitiativeReady onOpenBattle={openLiveBattle} />}
                    <PlayerRoll />
                    <SeatBar />
                    <Composer key={sessionId} sessionId={sessionId} panelControls={panelControls} />
                </>}
            </main>
        </div>
    );
}
