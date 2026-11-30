import { useMemo } from 'react';
import { CombatEvents } from '../components/combat/CombatEvents';
import { applyBattleEvents, battleFromTable, emptyBattle, prepareBattle, selectBattle } from '../components/combat/battle';
import { finishAnimation, useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useCast } from './cast';

/** Lives outside the virtualized transcript, so scrolling never interrupts a fight. */
export function BattlePanel() {
    const items = usePlay(s => s.items);
    const game = usePlay(s => s.gameState);
    const party = usePlay(s => s.party);
    const revealHp = usePlay(s => s.revealHp);
    const activeKey = useAnimations(s => s.queue[0]);
    const cast = useCast();
    const selected = useMemo(() => selectBattle(items, activeKey), [items, activeKey]);
    const table = useMemo(() => battleFromTable(game, party), [game, party]);
    const initial = useMemo(() => selected?.hasOpening
        ? applyBattleEvents(prepareBattle(emptyBattle(), selected.before, cast.side), selected.before)
        : table, [selected, cast, table]);
    const ended = selected?.item.events.some(e => e.type === 'combat_end');
    if (!activeKey && !game?.combat?.active && (!ended || selected?.followedByPlayer)) return null;
    return (
        <div className="shrink-0 max-h-[56dvh] overflow-y-auto border-b border-line bg-bg px-2 sm:px-4 py-2">
            <div className="max-w-4xl mx-auto">
                <CombatEvents key={selected?.item.key ?? 'table'} events={selected?.item.events ?? []} previous={selected?.before}
                    initial={initial} settled={!activeKey && game?.combat?.active ? table : undefined} cast={cast} animate={!!activeKey}
                    onFinished={activeKey ? () => finishAnimation(activeKey) : undefined}
                    onHp={activeKey ? revealHp : undefined} />
            </div>
        </div>
    );
}
