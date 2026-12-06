/**
 * The scrolling chat: virtualized (long sessions stay fast), follows new
 * output while you're at the bottom, and holds back everything after a
 * combat card until its dice have finished rolling.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { IconChevronDown, IconSword } from '../components/icons';
import { Avatar, confirmDialog } from '../components/ui';
import { PendingRollCard } from '../dice/DiceRollCard';
import { socket } from '../lib/socket';
import type { PlayerRollPrompt, StartLocation, TurnCheckpointSummary } from '../lib/types';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { useAnimations } from '../store/animation';
import { myCharacterIds, usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { useCast } from './cast';
import { activeCombatToolKey, completedEncounters, type Encounter } from './encounters';
import { DmMessage, Notice, PlayerLine, StartLocationCard, TableChatLine, ToolCard, type CombatBattleAction } from './items';
import { withTableChat } from './table-chat';
import { holdIndex, splitThink } from './transcript';
import { revealDmItems } from './dm-reveal';
import { MinimizedInitiativeRoll } from './PlayerRoll';
import { StoryTiles } from './StoryTiles';
import { groupStoryTiles, type StoryRow } from './story-tiles';
import { sessionOpeners } from './session-openers';
import './session-intro.css';

interface ListContext {
    thinking: boolean;
    holding: boolean;
    pendingRoll: PlayerRollPrompt | null;
    pendingRollAppearance?: DiceAppearance;
    startLocation: StartLocation | null;
    startPicture: string | null;
}

function Footer({ context }: { context?: ListContext }) {
    return (
        <div className="transcript-footer max-w-3xl mx-auto px-3 sm:px-5 pt-1 pb-4 min-h-6">
            <MinimizedInitiativeRoll />
            {context?.pendingRoll && (
                <div className="py-1.5">
                    <PendingRollCard prompt={context.pendingRoll} appearance={context.pendingRollAppearance} />
                </div>
            )}
            {context?.holding ? (
                <div className="flex items-center gap-2 text-xs text-dim py-2 animate-pulse"><IconSword size={13} /> Waiting for the dice…</div>
            ) : context?.thinking ? (
                <div className="flex items-center gap-2.5 text-xs text-dim py-2">
                    <span className="inline-flex gap-1">
                        {[0, 1, 2].map(i => <span key={i} className="w-1.5 h-1.5 rounded-full bg-gold/70 animate-bounce" style={{ animationDelay: `${i * 120}ms` }} />)}
                    </span>
                    The DM is thinking…
                </div>
            ) : null}
        </div>
    );
}

function Header({ context }: { context?: ListContext }) {
    if (context?.startLocation && context.startPicture) {
        return (
            <div className="transcript-header max-w-3xl mx-auto px-3 sm:px-5 pt-3 pb-1.5">
                <StartLocationCard location={context.startLocation} picture={context.startPicture} />
            </div>
        );
    }
    return <div className="transcript-header h-3" />;
}

export function Transcript({ onOpenEncounter, onOpenLiveBattle, battleControlsId }: {
    onOpenEncounter: (encounter: Encounter) => void;
    onOpenLiveBattle?: () => void;
    battleControlsId?: string;
}) {
    const items = usePlay(s => s.items);
    const dmReveal = usePlay(s => s.dmReveal);
    const allyReveal = usePlay(s => s.allyReveal);
    const tableChat = usePlay(s => s.tableChat);
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const busy = usePlay(s => s.busy);
    const seated = usePlay(s => s.seated);
    const checkpoints = usePlay(s => s.checkpoints);
    const retryTurn = usePlay(s => s.retryTurn);
    const undoTurn = usePlay(s => s.undoTurn);
    const rewind = usePlay(s => s.rewind);
    const playerRoll = usePlay(s => s.playerRoll);
    const startLocation = usePlay(s => s.startLocation);
    const scene = usePlay(s => s.scene);
    const pictures = usePlay(s => s.pictures);
    const queue = useAnimations(s => s.queue);
    const dmThinking = useSettings(s => s.dmThinking);
    const cast = useCast();
    const list = useRef<VirtuosoHandle>(null);
    // Follow new output (including a streaming message or combat card growing)
    // until the reader scrolls up; reaching the bottom again resumes following.
    const stick = useRef(true);
    const [following, setFollowing] = useState(true);
    const unstick = () => {
        if (!stick.current) return;
        stick.current = false;
        setFollowing(false);
    };
    const restick = () => {
        stick.current = true;
        setFollowing(true);
    };
    const toBottom = (behavior: 'auto' | 'smooth' = 'auto') => list.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior });
    const touchY = useRef(0);
    const scroller = useCallback((el: HTMLElement | Window | null) => {
        if (!(el instanceof HTMLElement)) return;
        el.addEventListener('wheel', e => { if (e.deltaY < 0) unstick(); }, { passive: true });
        el.addEventListener('touchstart', e => { touchY.current = e.touches[0]?.clientY ?? 0; }, { passive: true });
        el.addEventListener('touchmove', e => { if ((e.touches[0]?.clientY ?? 0) > touchY.current + 8) unstick(); }, { passive: true });
        el.addEventListener('keydown', e => { if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) unstick(); });
    }, []);

    // Everything after the first still-animating combat card waits for it.
    const holdAt = holdIndex(items, queue);
    const revealedGame = useMemo(() => {
        const slice = revealDmItems(holdAt === -1 ? items : items.slice(0, holdAt + 1), dmReveal, queue, allyReveal);
        if (dmThinking !== 'hidden') return slice;
        // Thinking-only DM segments (e.g. before a tool call or before visible reply text arrives)
        // are omitted when thinking is hidden so they don't leave empty rows in the transcript.
        return slice.filter(item => item.kind !== 'dm' || splitThink(item.text).text.trim().length > 0);
    }, [items, holdAt, dmThinking, dmReveal, queue, allyReveal]);
    const revealed = useMemo(() => withTableChat(revealedGame, tableChat), [revealedGame, tableChat]);
    const rows = useMemo(() => groupStoryTiles(revealed), [revealed]);
    const encounterByTool = useMemo(
        () => new Map(completedEncounters(revealedGame, queue).map(encounter => [encounter.endToolKey, encounter])),
        [revealedGame, queue],
    );
    const liveToolKey = useMemo(
        () => onOpenLiveBattle ? activeCombatToolKey(revealedGame, queue) : null,
        [onOpenLiveBattle, revealedGame, queue],
    );

    const myNames = useMemo(() => {
        const ids = new Set(myCharacterIds(players));
        return party.filter(c => ids.has(c.id)).map(c => c.name);
    }, [party, players]);
    const portraitByName = useMemo(() => new Map(party.map(c => [c.name.toLowerCase(), c.portraitUrl])), [party]);

    const canActOnCheckpoints = !busy && seated;
    const checkpointByIndex = useMemo(() => new Map(checkpoints.map(cp => [cp.messageIndex, cp])), [checkpoints]);
    const latestCheckpoint = checkpoints.at(-1) ?? null;
    const latestDmKey = useMemo(() => {
        if (!canActOnCheckpoints || !latestCheckpoint) return null;
        let playerIdx = -1;
        for (let i = revealed.length - 1; i >= 0; i--) {
            const it = revealed[i];
            if (it.kind === 'player' && it.messageIndex === latestCheckpoint.messageIndex) {
                playerIdx = i;
                break;
            }
        }
        if (playerIdx === -1) return null;
        for (let i = revealed.length - 1; i > playerIdx; i--) {
            const it = revealed[i];
            if (it.kind === 'dm' && !it.streaming) return it.key;
        }
        return null;
    }, [canActOnCheckpoints, latestCheckpoint, revealed]);
    const latestTurnActions = useMemo(() => ({ onRetry: retryTurn, onUndo: undoTurn }), [retryTurn, undoTurn]);
    const handleRewind = useCallback(async (cp: TurnCheckpointSummary) => {
        const ok = await confirmDialog(
            <>Rewind the adventure to before <strong>{cp.speaker}</strong>&rsquo;s turn? Adventure messages, HP, items, combat, and world state after this point will be undone. Table chat stays.</>,
            { confirmLabel: 'Rewind', danger: true },
        );
        if (ok) rewind(cp.id);
    }, [rewind]);

    const last = revealedGame.at(-1);
    const streaming = last?.kind === 'dm' && last.streaming;
    const openingLocation: StartLocation | null = startLocation
        ?? (scene ? { id: scene.location.id, name: scene.location.name, type: scene.location.type, description: '' } : null);
    const openingPicture = openingLocation ? pictures[openingLocation.name] ?? null : null;
    const orphanPendingRoll = playerRoll
        && !dmReveal?.pendingTools?.includes(playerRoll.toolCallId)
        && !revealed.some(item => item.kind === 'tool' && item.key === playerRoll.toolCallId)
        ? playerRoll
        : null;
    const orphanPendingAppearance = orphanPendingRoll
        ? party.find(c => c.id === orphanPendingRoll.characterId)?.dice_appearance ?? undefined
        : undefined;
    const context: ListContext = {
        thinking: busy && !dmReveal && !playerRoll && !streaming && holdAt === -1,
        holding: holdAt !== -1 && holdAt < items.length - 1,
        pendingRoll: orphanPendingRoll,
        pendingRollAppearance: orphanPendingAppearance,
        startLocation: openingLocation,
        startPicture: openingPicture,
    };

    const render = (item: StoryRow) => {
        switch (item.kind) {
            case 'story_tiles': return <StoryTiles items={item.items} />;
            case 'table_chat': return <TableChatLine item={item} />;
            case 'player': {
                const mine = item.playerId ? item.playerId === socket.playerId : myNames.length > 0 && item.speaker === myNames.join(' & ');
                const first = item.speaker.split(' & ')[0].toLowerCase();
                const cp = canActOnCheckpoints && item.messageIndex !== undefined ? checkpointByIndex.get(item.messageIndex) : undefined;
                const isLatestCp = !!cp && !!latestCheckpoint && cp.id === latestCheckpoint.id;
                const onRewind = cp && !isLatestCp ? () => { void handleRewind(cp); } : undefined;
                const fallbackTurnActions = cp && isLatestCp && !latestDmKey ? latestTurnActions : undefined;
                return (
                    <PlayerLine
                        item={item}
                        mine={mine}
                        portraitUrl={portraitByName.get(first) ?? null}
                        onRewind={onRewind}
                        turnActions={fallbackTurnActions}
                    />
                );
            }
            case 'dm':
                return (
                    <DmMessage
                        item={item}
                        portrait={cast.portrait}
                        side={cast.side}
                        reveal={dmReveal?.key === item.key ? dmReveal.speech : undefined}
                        turnActions={canActOnCheckpoints && latestDmKey === item.key ? latestTurnActions : undefined}
                    />
                );
            case 'tool': {
                const encounter = encounterByTool.get(item.key);
                const battleAction: CombatBattleAction | undefined = encounter
                    ? { kind: 'replay', encounter, onOpen: () => { unstick(); onOpenEncounter(encounter); } }
                    : liveToolKey === item.key && onOpenLiveBattle
                        ? { kind: 'live', onOpen: onOpenLiveBattle }
                        : undefined;
                return <ToolCard item={item} battleAction={battleAction} battleControlsId={battleControlsId} />;
            }
            case 'notice': return <Notice item={item} />;
        }
    };

    return (
        <div className="relative flex flex-col flex-1 min-h-0">
            <Virtuoso
                ref={list}
                className="flex-1 min-h-0 overscroll-contain"
                data={rows}
                context={context}
                computeItemKey={(_, item) => item.key}
                initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
                scrollerRef={scroller}
                followOutput={() => (stick.current ? 'smooth' : false)}
                totalListHeightChanged={() => { if (stick.current) toBottom(); }}
                atBottomStateChange={bottom => { if (bottom) restick(); }}
                atBottomThreshold={12}
                increaseViewportBy={{ top: 800, bottom: 400 }}
                itemContent={(_, item) => <div className="transcript-item max-w-3xl mx-auto px-3 sm:px-5 py-2.5">
                    {render(item)}
                </div>}
                components={{ Header, Footer }}
            />
            {!following && (
                <button
                    type="button"
                    onClick={() => { restick(); toBottom('smooth'); }}
                    className="transcript-latest absolute bottom-3 left-1/2 -translate-x-1/2 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface2/95 backdrop-blur border border-line text-xs text-ink shadow-lg hover:bg-raised"
                >
                    <IconChevronDown size={14} /> Latest
                </button>
            )}
        </div>
    );
}

/** What a brand-new session shows before anyone speaks. */
export function SessionIntro({ onPick }: { onPick: (text: string) => void }) {
    const party = usePlay(s => s.party);
    const campaignName = usePlay(s => s.campaignName);
    const openingPrompts = usePlay(s => s.openingPrompts);
    const scene = usePlay(s => s.scene);
    const startLocation = usePlay(s => s.startLocation);
    const pictures = usePlay(s => s.pictures);
    const locName = startLocation?.name ?? scene?.location.name ?? null;
    const picture = locName ? pictures[locName] : undefined;
    const subtitle = [scene?.adventure !== campaignName ? scene?.adventure : null, locName].filter(Boolean).join(' · ');
    const openers = sessionOpeners(openingPrompts);
    return (
        <div className="session-intro">
            {picture && <img className="session-intro-backdrop" src={picture} alt="" draggable={false} />}
            <div className="session-intro-shade" />
            <div className="session-intro-scroll">
                <div className="session-intro-content">
                    <header className="session-intro-heading">
                        <h2>{campaignName || 'A new session'}</h2>
                        <p>{subtitle || 'Your AI Dungeon Master awaits.'}</p>
                    </header>
                    {party.length > 0 && (
                        <div className="session-intro-party" role="group" aria-label="Your party">
                            {party.map(c => (
                                <figure key={c.id} className="session-intro-character">
                                    <figcaption>
                                        <span>{c.name}</span>
                                        {c.class && <small>{c.class}</small>}
                                    </figcaption>
                                    <Avatar name={c.name} url={c.portraitUrl} size="xl" className="session-intro-portrait" />
                                </figure>
                            ))}
                        </div>
                    )}
                </div>
            </div>
            <div className="session-intro-actions" role="group" aria-label="Start your adventure">
                {openers.map(text => (
                    <button key={text} type="button" onClick={() => onPick(text)} title={text}>
                        <span className="line-clamp-3 wrap-anywhere">{text}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}
