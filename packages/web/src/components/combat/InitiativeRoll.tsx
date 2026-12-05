import { useEffect, useRef, useState } from 'react';
import type { InitiativePrompt } from '../../lib/types';
import { InitiativeDie } from '../../dice/InitiativeDie';

export interface InitiativeControls {
    prompt: InitiativePrompt;
    playerId: string | null;
    roll(characterId: string): void;
}

/** Each participant tumbles independently; readiness is owned by the server. */
export function InitiativeRoll({ entry, mine, roll, instant, rollMs, rollingInTray = false }: {
    entry: InitiativePrompt['entries'][number]; mine: boolean; roll: () => void; instant: boolean; rollMs: number; rollingInTray?: boolean;
}) {
    const [landed, setLanded] = useState(false);
    const hasResult = !!entry.result;
    const wasInTray = useRef(false);
    if (rollingInTray) wasInTray.current = true;
    useEffect(() => {
        if (!hasResult || instant || rollingInTray || wasInTray.current) return;
        const timer = setTimeout(() => setLanded(true), rollMs);
        return () => clearTimeout(timer);
    }, [hasResult, instant, rollMs, rollingInTray]);

    if (!entry.result) return mine ? <button className="battle-roll-button" onClick={roll} type="button" aria-label={`Roll initiative for ${entry.name}`}>
        Roll initiative
    </button> : <span className="battle-roll-wait">{entry.playerId ? 'Waiting to roll' : 'Reconnecting…'}</span>;

    if (rollingInTray) return <div className="battle-initiative-result">
        <span className="battle-roll-wait">Rolling…</span>
    </div>;

    const ready = instant || landed || wasInTray.current;
    const { roll: natural, modifier, total } = entry.result;
    const appearance = entry.diceAppearance ?? entry.result.diceAppearance;
    const label = ready ? `${entry.name} rolled ${natural}, modifier ${modifier}, initiative ${total}` : `${entry.name} is rolling initiative`;
    return <div className="battle-initiative-result" role="status" aria-label={label} title={label}>
        <InitiativeDie natural={natural} total={total} modifier={modifier} appearance={appearance} rolling={!ready} />
    </div>;
}
