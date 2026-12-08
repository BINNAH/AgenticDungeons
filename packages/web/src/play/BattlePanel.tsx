import { useEffect, useMemo, useRef, useState } from 'react';
import { CombatEvents } from '../components/combat/CombatEvents';
import { applyBattleEvents, battleFromTable, emptyBattle, initiativeBattle, prepareBattle, selectBattle } from '../components/combat/battle';
import { extractGridFloatingChat, type DmSubtitleNotice, type GridSpeechBubble } from '../components/combat/grid-chat';
import { socket } from '../lib/socket';
import { finishAnimation, useAnimations } from '../store/animation';
import { useNarration, usePlay } from '../store/play';
import { useCast } from './cast';
import type { Encounter } from './encounters';
import { encounterBackground } from './arena-backgrounds';

const DM_SUBTITLE_HOLD_MS = 7000;
const SPEECH_BUBBLE_HOLD_MS = 6000;

/** Keep the live battlefield through the final animation, then return to chat. */
export function useBattlePresentation() {
    const items = usePlay(s => s.items);
    const backgrounds = usePlay(s => s.arenaBackgrounds);
    const gridBackgrounds = usePlay(s => s.scene?.gridBackgrounds);
    const game = usePlay(s => s.gameState);
    const party = usePlay(s => s.party);
    const revealHp = usePlay(s => s.revealHp);
    const initiative = usePlay(s => s.initiative);
    const narrationPending = usePlay(s => !!s.initiative && !!s.dmReveal?.pendingTools?.includes(s.initiative.toolCallId));
    const revealedInitiatives = usePlay(s => s.revealedInitiatives);
    const rollInitiative = usePlay(s => s.rollInitiative);
    const frontKey = useAnimations(s => s.queue[0]);
    const cast = useCast();
    const selected = useMemo(() => {
        const selection = selectBattle(items, frontKey);
        if (!selection?.item.events.some(e => e.type !== 'text')) return null;
        if (selection.item.name === 'saving_throw' && !game?.combat?.active) return null;
        return selection;
    }, [items, frontKey, game?.combat?.active]);
    const activeKey = selected ? frontKey : undefined;
    const table = useMemo(() => battleFromTable(game, party), [game, party]);
    const initial = useMemo(() => selected?.hasOpening
        ? applyBattleEvents(prepareBattle(emptyBattle(), selected.before, cast.side), selected.before)
        : table, [selected, cast, table]);
    // The battlefield opens with ready-up, after its DM/NPC introduction is heard or skipped.
    const ready = initiative && !frontKey && !narrationPending ? initiative : null;
    const readyState = useMemo(() => ready ? initiativeBattle(ready) : null, [ready]);
    if (!ready && !activeKey && !game?.combat?.active) return null;
    const backgroundUrl = ready ? null : encounterBackground(items, backgrounds, selected?.item.key);
    const hasGrid = !!(table.grid || initial.grid || readyState?.grid || selected?.item.events.some(e => e.type === 'grid_init'));
    return { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp, backgroundUrl, gridBackgrounds, hasGrid };
}

/**
 * Manages auto-fading DM narration subtitles and overhead character speech bubbles
 * for fullscreen tactical grid combat.
 */
function useGridFloatingChat(
    enabled: boolean,
    fighters: readonly { name: string; side: 'pc' | 'ally' | 'npc' }[],
    sinceIndex: number,
) {
    const items = usePlay(s => s.items);
    const narrationPlaying = useNarration(s => s.playing);
    const [dmHovered, setDmHovered] = useState(false);
    const [dmFading, setDmFading] = useState(false);
    const [expiredKeys, setExpiredKeys] = useState<Set<string>>(() => new Set());
    const seenBubbleKeys = useRef<Set<string>>(new Set());

    const extracted = useMemo(
        () => enabled ? extractGridFloatingChat(items, fighters, sinceIndex) : { subtitle: null, bubbles: [] },
        [enabled, items, fighters, sinceIndex],
    );

    const subtitle: DmSubtitleNotice | null = extracted.subtitle;

    // Reset fade whenever new DM text streams in or finishes; hold while streaming, speaking, or hovered.
    useEffect(() => {
        if (!enabled || !subtitle) {
            setDmFading(false);
            return;
        }
        setDmFading(false);
        if (subtitle.streaming || narrationPlaying || dmHovered) return;
        const timer = window.setTimeout(() => setDmFading(true), DM_SUBTITLE_HOLD_MS);
        return () => window.clearTimeout(timer);
    }, [enabled, subtitle?.key, subtitle?.text, subtitle?.streaming, narrationPlaying, dmHovered]);

    // Auto-expire each overhead speech bubble after SPEECH_BUBBLE_HOLD_MS.
    useEffect(() => {
        if (!enabled || extracted.bubbles.length === 0) return;
        const timers: number[] = [];
        for (const b of extracted.bubbles) {
            if (seenBubbleKeys.current.has(b.key)) continue;
            seenBubbleKeys.current.add(b.key);
            const t = window.setTimeout(() => {
                setExpiredKeys(prev => {
                    const next = new Set(prev);
                    next.add(b.key);
                    return next;
                });
            }, SPEECH_BUBBLE_HOLD_MS);
            timers.push(t);
        }
        return () => {
            for (const t of timers) window.clearTimeout(t);
        };
    }, [enabled, extracted.bubbles]);

    const speechBubbles = useMemo(() => {
        if (!enabled) return undefined;
        const out: Record<string, GridSpeechBubble> = {};
        for (const b of extracted.bubbles) {
            if (!expiredKeys.has(b.key)) out[b.fighterName] = b;
        }
        return out;
    }, [enabled, extracted.bubbles, expiredKeys]);

    return {
        dmSubtitle: enabled ? subtitle : null,
        dmSubtitleFading: dmFading,
        setDmHovered,
        speechBubbles,
    };
}

/** Story plays the shared dice tray; watching battle adds movement and impact effects. */
export function BattlePanel({
    battle,
    watching,
    onDiceHost,
    onBack,
    storyId,
    fullscreen = false,
    onOpenMenu,
    onOpenChat,
    unreadChat = false,
    chatSinceIndex = 0,
}: {
    battle: NonNullable<ReturnType<typeof useBattlePresentation>>;
    watching: boolean;
    onDiceHost?: (node: HTMLDivElement | null) => void;
    onBack?: () => void;
    storyId?: string;
    fullscreen?: boolean;
    onOpenMenu?: () => void;
    onOpenChat?: () => void;
    unreadChat?: boolean;
    chatSinceIndex?: number;
}) {
    const { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp, backgroundUrl, gridBackgrounds } = battle;
    // Keep the chosen view when a new action remounts its animation player.
    const [logOpen, setLogOpen] = useState(false);

    const activeFighters = useMemo(
        () => (readyState?.fighters.length ? readyState.fighters : table.fighters.length ? table.fighters : initial.fighters),
        [readyState, table.fighters, initial.fighters],
    );
    const floatingChat = useGridFloatingChat(fullscreen && watching && !logOpen, activeFighters, chatSinceIndex);

    return (
        <div className="battle-panel">
            <div className="battle-panel-inner">
                {ready && readyState ? <CombatEvents key={ready.id} events={[]} initial={readyState} settled={readyState} cast={cast} animate={false}
                    gridBackgrounds={gridBackgrounds}
                    fullscreen={fullscreen}
                    onOpenMenu={onOpenMenu}
                    onOpenChat={onOpenChat}
                    unreadChat={unreadChat}
                    speechBubbles={floatingChat.speechBubbles}
                    dmSubtitle={floatingChat.dmSubtitle}
                    dmSubtitleFading={floatingChat.dmSubtitleFading}
                    onDmSubtitleHover={floatingChat.setDmHovered}
                    onDiceHost={onDiceHost}
                    logOpen={false} onLogOpenChange={setLogOpen} onBack={onBack} backControlsId={storyId}
                    initiative={{ prompt: ready, playerId: socket.playerId, roll: id => rollInitiative(ready.id, id) }} /> :
                <CombatEvents key={selected?.item.key ?? 'table'} toolCallId={selected?.item.key} events={selected?.item.events ?? []} previous={selected?.before}
                    onDiceHost={onDiceHost}
                    backgroundUrl={backgroundUrl}
                    gridBackgrounds={gridBackgrounds}
                    fullscreen={fullscreen}
                    onOpenMenu={onOpenMenu}
                    onOpenChat={onOpenChat}
                    unreadChat={unreadChat}
                    speechBubbles={floatingChat.speechBubbles}
                    dmSubtitle={floatingChat.dmSubtitle}
                    dmSubtitleFading={floatingChat.dmSubtitleFading}
                    onDmSubtitleHover={floatingChat.setDmHovered}
                    logOpen={logOpen} onLogOpenChange={setLogOpen} onBack={onBack} backControlsId={storyId}
                    initial={initial} settled={!activeKey && game?.combat?.active ? table : undefined} cast={cast} animate={!!activeKey} diceOnly={!watching}
                    initiativeRevealed={!!selected && revealedInitiatives.includes(selected.item.key)}
                    onFinished={activeKey ? () => finishAnimation(activeKey) : undefined}
                    onHp={activeKey ? revealHp : undefined} />}
            </div>
        </div>
    );
}

/** Replay is local: it never reveals live HP or completes the live animation queue. */
export function BattleReplay({ encounter, onBack, storyId, fullscreen = false, onOpenMenu, onOpenChat }: {
    encounter: Encounter;
    onBack?: () => void;
    storyId?: string;
    fullscreen?: boolean;
    onOpenMenu?: () => void;
    onOpenChat?: () => void;
}) {
    const cast = useCast();
    const backgrounds = usePlay(s => s.arenaBackgrounds);
    const gridBackgrounds = usePlay(s => s.scene?.gridBackgrounds);
    const [logOpen, setLogOpen] = useState(false);
    // Closing narration can keep streaming, but the recorded rolls are complete.
    const [events] = useState(encounter.events);
    return <div className="battle-panel"><div className="battle-panel-inner">
        <CombatEvents events={events} cast={cast} animate backgroundUrl={encounterBackground(encounter.items, backgrounds)}
            gridBackgrounds={gridBackgrounds}
            fullscreen={fullscreen}
            onOpenMenu={onOpenMenu}
            onOpenChat={onOpenChat}
            logOpen={logOpen} onLogOpenChange={setLogOpen} onBack={onBack} backControlsId={storyId} />
    </div></div>;
}
