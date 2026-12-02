import { useState } from 'react';
import { IconSword } from '../components/icons';
import { InitiativeRoll } from '../components/combat/InitiativeRoll';
import { Button } from '../components/ui';
import { CheckTarget } from '../dice/CheckTarget';
import { socket } from '../lib/socket';
import type { PlayerRollPrompt } from '../lib/types';
import { usePlay } from '../store/play';

/** Ready-up is part of the story too; watching the battle is never required to play. */
export function InitiativeReady({ onOpenBattle }: { onOpenBattle?: () => void } = {}) {
    const prompt = usePlay(s => s.initiative);
    const rollInitiative = usePlay(s => s.rollInitiative);
    if (!prompt) return null;
    return <section aria-label="Roll initiative" className="shrink-0 max-h-48 overflow-y-auto border-t border-gold/30 bg-gold/10 px-3 py-3">
        <div className="max-w-3xl mx-auto">
            <div className="flex items-center justify-between gap-2 mb-2">
                <p className="text-sm text-ink font-medium">Combat begins · Roll initiative</p>
                {onOpenBattle && (
                    <button type="button" className="combat-replay-button" onClick={onOpenBattle} aria-label="View live battle">
                        <IconSword size={13} /> View battle
                    </button>
                )}
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
                {prompt.entries.map(entry => <div key={`${prompt.id}-${entry.characterId}`} className="flex items-center gap-3 text-xs">
                    <span className="text-ink">{entry.name}</span>
                    <InitiativeRoll entry={entry} mine={!!entry.playerId && entry.playerId === socket.playerId}
                        roll={() => rollInitiative(prompt.id, entry.characterId)} instant rollMs={0} />
                </div>)}
            </div>
        </div>
    </section>;
}

/** Outside the scrolling transcript so a requested roll is reachable in either play view. */
export function PlayerRoll() {
    const prompt = usePlay(s => s.playerRoll);
    return prompt ? <RollPrompt key={prompt.id} prompt={prompt} /> : null;
}

function RollPrompt({ prompt }: { prompt: PlayerRollPrompt }) {
    const roll = usePlay(s => s.roll);
    const [sent, setSent] = useState(false);
    const mine = !!prompt.playerId && prompt.playerId === socket.playerId;
    return (
        <section aria-label="Requested dice roll" className="shrink-0 border-t border-gold/30 bg-gold/10 px-3 py-3">
            {prompt.check && <div className="max-w-3xl mx-auto mb-3"><CheckTarget {...prompt.check} /></div>}
            <div className="max-w-3xl mx-auto flex items-center gap-3 flex-wrap">
                <span aria-hidden="true" className="text-3xl">🎲</span>
                <div className="flex-1 min-w-0" role="status">
                    <p className="text-sm text-ink"><strong>{prompt.name}</strong> · <span className="capitalize">{prompt.label}</span></p>
                    <p className="text-xs text-dim mt-0.5">{prompt.dice}</p>
                    <p className="text-xs text-gold mt-1">{mine ? 'Your roll. The DM is waiting for you.'
                        : prompt.playerId ? `Waiting for ${prompt.name} to roll…` : `Waiting for ${prompt.name} to reconnect…`}</p>
                </div>
                {mine && <Button disabled={sent} onClick={() => { setSent(true); roll(prompt.id); }}>
                    {sent ? 'Rolling…' : 'Roll dice'}
                </Button>}
            </div>
        </section>
    );
}
