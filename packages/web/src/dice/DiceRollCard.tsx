import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import type { PlayerRollPrompt } from '../lib/types';
import { CheckTarget } from './CheckTarget';
import { DiceResult } from './DiceResult';
import type { DiceRoll } from './rolls';
import { diceAppearanceStyle } from './themes';
import './dice.css';
import './dice-roll-card.css';

/** A lightweight, permanent result in the transcript; no replay or live canvas. */
export function DiceRollCard({ roll, holding = false }: { roll: DiceRoll; holding?: boolean }) {
    const keptIndices = roll.keptIndices ?? [roll.kept];
    const keptSet = new Set(keptIndices);
    const singleD20 = keptIndices.length === 1 && (roll.sides?.[roll.kept] ?? 20) === 20;
    const natural = roll.values[roll.kept];
    const keptValues = keptIndices.map(i => roll.values[i]);
    const droppedSome = keptIndices.length < roll.values.length;
    const tableLabel = `Rolled ${roll.values.join(' and ')}${droppedSome ? `; kept ${keptValues.join(' and ')}` : ''}`;
    return <section className={`dice-tray dice-roll-card${!holding && singleD20 && natural === 20 ? ' is-twenty' : ''}${!holding && singleD20 && natural === 1 ? ' is-one' : ''}`}
        style={diceAppearanceStyle(roll.appearance)} aria-label={`${roll.who} · ${roll.label}`}>
        <header className="dice-tray-heading">
            <div><span className="dice-tray-eyebrow">{roll.rollMode ? `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}` : 'Let fate decide'}</span>
                <p><strong>{roll.who}</strong><span> · {roll.label}</span></p></div>
        </header>
        {holding ? <p className="dice-roll-card-waiting" role="status">Rolling in the dice tray…</p> : <>
            <div className="dice-roll-card-table" aria-label={tableLabel}>
                {roll.values.map((value, i) => {
                    const kept = keptSet.has(i);
                    const dieSides = roll.sides?.[i];
                    return <div key={i} className={`dice-roll-card-slot${kept ? ' is-kept' : ''}`}>
                        <svg className={`dice-roll-card-die${kept ? ' is-kept' : ''}`}
                            viewBox="0 0 100 112" aria-hidden="true">
                            <path className="dice-roll-card-hull" d="M50 3 96 29 96 82 50 109 4 82 4 29Z" />
                            <path d="M50 3 24 35 4 29M50 3 76 35 96 29M24 35H76L50 81ZM24 35 4 82 50 81 96 82 76 35M4 82 50 109 50 81M50 109 96 82" />
                            <text x="50" y="54" textAnchor="middle" dominantBaseline="middle">{value}</text>
                        </svg>
                        {dieSides !== undefined && dieSides !== 20 && <span className="dice-roll-card-sides" aria-hidden="true">d{dieSides}</span>}
                    </div>;
                })}
            </div>
            <DiceResult roll={roll} />
        </>}
    </section>;
}

/** Inline waiting card shown in the transcript while another player rolls their dice. */
export function PendingRollCard({ prompt, appearance }: { prompt: PlayerRollPrompt; appearance?: DiceAppearance }) {
    return (
        <section
            aria-label={`Waiting for ${prompt.name} · ${prompt.label}`}
            className="dice-tray dice-roll-card dice-tray-prompt is-waiting"
            style={diceAppearanceStyle(appearance)}
        >
            <header className="dice-tray-heading">
                <div>
                    <span className="dice-tray-eyebrow">{prompt.playerId ? 'Waiting for roll' : 'Player away'}</span>
                    <p><strong>{prompt.name}</strong><span> · <span className="capitalize">{prompt.label}</span></span></p>
                </div>
            </header>
            {prompt.check && <CheckTarget {...prompt.check} />}
            <div className="dice-tray-prompt-footer" role="status">
                <span className="dice-tray-prompt-dice">{prompt.dice}</span>
                <span className="dice-tray-prompt-status">
                    {prompt.playerId ? `Waiting for ${prompt.name} to roll…` : `Waiting for ${prompt.name} to reconnect…`}
                </span>
            </div>
        </section>
    );
}
