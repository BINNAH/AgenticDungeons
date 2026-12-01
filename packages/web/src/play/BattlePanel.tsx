import { useMemo } from 'react';
import { CombatEvents } from '../components/combat/CombatEvents';
import { applyBattleEvents, battleFromTable, emptyBattle, initiativeBattle, prepareBattle, selectBattle } from '../components/combat/battle';
import { socket } from '../lib/socket';
import { finishAnimation, useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useCast } from './cast';

/** Shared visibility and presentation, including ready-up and the final outcome. */
export function useBattlePresentation() {
    const items = usePlay(s => s.items);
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
    const ended = selected?.item.events.some(e => e.type === 'combat_end');
    const ready = initiative && !activeKey ? initiative : null;
    const readyState = useMemo(() => ready ? initiativeBattle(ready) : null, [ready]);
    if (!ready && !activeKey && !game?.combat?.active && (!ended || selected?.followedByPlayer)) return null;
    return { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp };
}

/** Stays mounted when Chat is selected so animations and held narration finish. */
export function BattlePanel({ battle }: { battle: NonNullable<ReturnType<typeof useBattlePresentation>> }) {
    const { ready, readyState, activeKey, selected, initial, table, game, cast, rollInitiative, revealedInitiatives, revealHp } = battle;
    return (
        <div className="battle-panel">
            <div className="battle-panel-inner">
                {ready && readyState ? <CombatEvents key={ready.id} events={[]} initial={readyState} settled={readyState} cast={cast} animate={false}
                    initiative={{ prompt: ready, playerId: socket.playerId, roll: id => rollInitiative(ready.id, id) }} /> :
                <CombatEvents key={selected?.item.key ?? 'table'} events={selected?.item.events ?? []} previous={selected?.before}
                    initial={initial} settled={!activeKey && game?.combat?.active ? table : undefined} cast={cast} animate={!!activeKey}
                    initiativeRevealed={!!selected && revealedInitiatives.includes(selected.item.key)}
                    onFinished={activeKey ? () => finishAnimation(activeKey) : undefined}
                    onHp={activeKey ? revealHp : undefined} />}
            </div>
        </div>
    );
}
