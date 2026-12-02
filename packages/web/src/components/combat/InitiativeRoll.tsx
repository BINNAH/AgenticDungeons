import { useEffect, useState } from 'react';
import type { InitiativePrompt } from '../../lib/types';
import { InlineDie } from './DiceAnimation';
import { diceBackgrounds } from '../../dice/themes';

export interface InitiativeControls {
    prompt: InitiativePrompt;
    playerId: string | null;
    roll(characterId: string): void;
}

/** Each participant tumbles independently; readiness is owned by the server. */
export function InitiativeRoll({ entry, mine, roll, instant, rollMs }: {
    entry: InitiativePrompt['entries'][number]; mine: boolean; roll: () => void; instant: boolean; rollMs: number;
}) {
    const [landed, setLanded] = useState(false);
    const hasResult = !!entry.result;
    useEffect(() => {
        if (!hasResult || instant) return;
        const timer = setTimeout(() => setLanded(true), rollMs);
        return () => clearTimeout(timer);
    }, [hasResult, instant, rollMs]);

    if (!entry.result) return mine ? <button className="battle-roll-button" onClick={roll} type="button" aria-label={`Roll initiative for ${entry.name}`}>
        Roll initiative
    </button> : <span className="battle-roll-wait">{entry.playerId ? 'Waiting to roll' : 'Reconnecting…'}</span>;

    const ready = instant || landed;
    const { roll: natural, modifier, total } = entry.result;
    const appearance = entry.diceAppearance ?? entry.result.diceAppearance;
    return <div className="battle-initiative-result" style={appearance ? { background: `linear-gradient(#0006, #0006), ${diceBackgrounds[appearance.background].preview}`, borderRadius: 6, padding: '3px 6px' } : undefined}>
        <span className="battle-roll-wait">{ready ? 'Ready' : 'Rolling…'}</span>
        <span className="inline-flex items-center gap-1">
            <InlineDie value={natural} delay={ready ? 0 : rollMs} appearance={appearance} />
            {ready && <span className="battle-roll-total" role="status" aria-label={`${entry.name} rolled ${natural}, modifier ${modifier}, initiative ${total}`}>
                {modifier >= 0 ? '+' : '−'}{Math.abs(modifier)} = <strong>{total}</strong>
            </span>}
        </span>
    </div>;
}
