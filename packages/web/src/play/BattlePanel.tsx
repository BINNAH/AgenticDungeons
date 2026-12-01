import { useMemo, useState } from 'react';
import { CombatEvents } from '../components/combat/CombatEvents';
import { applyBattleEvents, battleFromTable, emptyBattle, initiativeBattle, prepareBattle, selectBattle } from '../components/combat/battle';
import { socket } from '../lib/socket';
import { finishAnimation, useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useCast } from './cast';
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
    const revealedInitiatives = usePlay(s => s.revealedInitiatives);
    const rollInitiative = usePlay(s => s.rollInitiative);
    const activeKey = useAnimations(s => s.queue[0]);
    const cast = useCast();
    const selected = useMemo(() => selectBattle(items, activeKey), [items, activeKey]);
    const table = useMemo(() => battleFromTable(game, party), [game, party]);
    const initial = useMemo(() => selected?.hasOpening
        ? applyBattleEvents(prepareBattle(emptyBattle(), selected.before, cast.side), selected.before)
        : table, [selected, cast, table]);
    const ready = initiative && !activeKey ? initiative : null;
    const readyState = useMemo(() => ready ? initiativeBattle(ready) : null, [ready]);
    if (!ready && !activeKey && !game?.combat?.active) return null;
    const backgroundUrl = ready ? null : encounterBackground(items, backgrounds, selected?.item.key);
    return { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp, backgroundUrl };
}

/** Stays mounted in Story to settle queued results without waiting on unseen animations. */
export function BattlePanel({ battle, watching }: { battle: NonNullable<ReturnType<typeof useBattlePresentation>>; watching: boolean }) {
    const { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp, backgroundUrl } = battle;
    return (
        <div className="battle-panel">
            <div className="battle-panel-inner">
                {ready && readyState ? <CombatEvents key={ready.id} events={[]} initial={readyState} settled={readyState} cast={cast} animate={false}
                    initiative={{ prompt: ready, playerId: socket.playerId, roll: id => rollInitiative(ready.id, id) }} /> :
                <CombatEvents key={selected?.item.key ?? 'table'} events={selected?.item.events ?? []} previous={selected?.before}
                    backgroundUrl={backgroundUrl}
                    initial={initial} settled={!activeKey && game?.combat?.active ? table : undefined} cast={cast} animate={watching && !!activeKey}
                    initiativeRevealed={!!selected && revealedInitiatives.includes(selected.item.key)}
                    onFinished={activeKey ? () => finishAnimation(activeKey) : undefined}
                    onHp={activeKey ? revealHp : undefined} />}
            </div>
        </div>
    );
}

/** Replay is local: it never reveals live HP or completes the live animation queue. */
export function BattleReplay({ encounter }: { encounter: Encounter }) {
    const cast = useCast();
    const backgrounds = usePlay(s => s.arenaBackgrounds);
    // Closing narration can keep streaming, but the recorded rolls are complete.
    const [events] = useState(encounter.events);
    return <div className="battle-panel"><div className="battle-panel-inner">
        <CombatEvents events={events} cast={cast} animate backgroundUrl={encounterBackground(encounter.items, backgrounds)} />
    </div></div>;
}
