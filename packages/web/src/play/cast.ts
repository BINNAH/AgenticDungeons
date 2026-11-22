/**
 * Who's who at the table, for combat cards and chat lines: portraits by
 * name, which side a name is on, and which characters are this player's.
 */
import { useMemo } from 'react';
import type { CombatCast } from '../components/combat/CombatEvents';
import { myCharacterIds, usePlay } from '../store/play';

export function useCast(): CombatCast {
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const mine = myCharacterIds(players).join(',');
    // Only identity matters here, not HP, so HP updates don't rebuild combat cards mid-animation.
    const signature = party.map(c => `${c.id}|${c.name}|${c.portraitUrl}|${c.auto_combat}`).join(';');

    return useMemo(() => {
        const byName = new Map(party.map(c => [c.name.toLowerCase(), c]));
        const myIds = new Set(mine.split(',').filter(Boolean));
        return {
            portrait: name => byName.get(name.toLowerCase())?.portraitUrl ?? null,
            side: name => {
                const c = byName.get(name.toLowerCase());
                return c ? (c.auto_combat ? 'ally' : 'pc') : 'npc';
            },
            isMine: name => {
                const c = byName.get(name.toLowerCase());
                return !!c && myIds.has(c.id);
            },
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature, mine]);
}
