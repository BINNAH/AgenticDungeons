import { useState } from 'react';
import { Button } from '../components/ui';
import { socket } from '../lib/socket';
import type { PlayerRollPrompt } from '../lib/types';
import { usePlay } from '../store/play';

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
