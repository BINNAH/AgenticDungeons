import { useEffect, useState } from 'react';
import { usePlay } from '../store/play';

/** Start when the visible roll mounts, after narration/earlier rolls release it. */
export function useAiRollPreparation(who: string, active: boolean, rollKey: string): boolean {
    const automatic = usePlay(s => s.party.some(member => member.name === who
        && (member.auto_combat || !s.players.some(player => player.online && player.characterIds.includes(member.id)))));
    const [prepared, setPrepared] = useState<string | null>(null);
    const preparing = active && automatic && prepared !== rollKey;
    useEffect(() => {
        if (!preparing) return;
        const timer = setTimeout(() => setPrepared(rollKey), 1_000 + Math.random() * 500);
        return () => clearTimeout(timer);
    }, [preparing, rollKey]);
    return preparing;
}
