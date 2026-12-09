import { useMemo, useState } from 'react';
import { CombatEvents } from '../components/combat/CombatEvents';
import { applyBattleEvents, battleFromTable, emptyBattle, initiativeBattle, prepareBattle, selectBattle } from '../components/combat/battle';
import { socket } from '../lib/socket';
import { finishAnimation, useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useCast } from './cast';
import type { BattleUnitBubble } from './battle-chat';
import type { Encounter } from './encounters';
import { encounterBackground } from './arena-backgrounds';

/** Keep the live battlefield through the final animation, then return to chat. */
export function useBattlePresentation() {
    const items = usePlay(s => s.items);
    const backgrounds = usePlay(s => s.arenaBackgrounds);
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
    return { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp, backgroundUrl };
}

/** Story plays the shared dice tray; watching battle adds movement and impact effects. */
export function BattlePanel({ battle, watching, onDiceHost, onBack, storyId, bubbles, historyOpen, historyCount, onHistoryToggle }: {
    battle: NonNullable<ReturnType<typeof useBattlePresentation>>;
    watching: boolean;
    onDiceHost?: (node: HTMLDivElement | null) => void;
    onBack?: () => void;
    storyId?: string;
    bubbles?: ReadonlyMap<string, BattleUnitBubble>;
    historyOpen?: boolean;
    historyCount?: number;
    onHistoryToggle?: () => void;
}) {
    const { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp, backgroundUrl } = battle;
    // Keep the chosen view when a new action remounts its animation player.
    const [logOpen, setLogOpen] = useState(false);
    return (
        <div className="battle-panel">
            <div className="battle-panel-inner">
                {ready && readyState ? <CombatEvents key={ready.id} events={[]} initial={readyState} settled={readyState} cast={cast} animate={false}
                    onDiceHost={onDiceHost}
                    logOpen={false} onLogOpenChange={setLogOpen} onBack={onBack} backControlsId={storyId}
                    historyOpen={historyOpen} historyCount={historyCount} onHistoryToggle={onHistoryToggle}
                    initiative={{ prompt: ready, playerId: socket.playerId, roll: id => rollInitiative(ready.id, id) }} /> :
                <CombatEvents key={selected?.item.key ?? 'table'} toolCallId={selected?.item.key} events={selected?.item.events ?? []} previous={selected?.before}
                    onDiceHost={onDiceHost}
                    backgroundUrl={backgroundUrl}
                    logOpen={logOpen} onLogOpenChange={setLogOpen} onBack={onBack} backControlsId={storyId}
                    bubbles={bubbles} historyOpen={historyOpen} historyCount={historyCount} onHistoryToggle={onHistoryToggle}
                    initial={initial} settled={!activeKey && game?.combat?.active ? table : undefined} cast={cast} animate={!!activeKey} diceOnly={!watching}
                    initiativeRevealed={!!selected && revealedInitiatives.includes(selected.item.key)}
                    onFinished={activeKey ? () => finishAnimation(activeKey) : undefined}
                    onHp={activeKey ? revealHp : undefined} />}
            </div>
        </div>
    );
}

/** Replay is local: it never reveals live HP or completes the live animation queue. */
export function BattleReplay({ encounter, onBack, storyId }: { encounter: Encounter; onBack?: () => void; storyId?: string }) {
    const cast = useCast();
    const backgrounds = usePlay(s => s.arenaBackgrounds);
    const [logOpen, setLogOpen] = useState(false);
    // Closing narration can keep streaming, but the recorded rolls are complete.
    const [events] = useState(encounter.events);
    return <div className="battle-panel"><div className="battle-panel-inner">
        <CombatEvents events={events} cast={cast} animate backgroundUrl={encounterBackground(encounter.items, backgrounds)}
            logOpen={logOpen} onLogOpenChange={setLogOpen} onBack={onBack} backControlsId={storyId} />
    </div></div>;
}
