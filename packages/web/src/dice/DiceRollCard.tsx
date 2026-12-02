import { DiceResult } from './DiceResult';
import type { DiceRoll } from './rolls';
import { diceAppearanceStyle } from './themes';
import './dice.css';
import './dice-roll-card.css';

/** A lightweight, permanent result in the transcript; no replay or live canvas. */
export function DiceRollCard({ roll, holding = false }: { roll: DiceRoll; holding?: boolean }) {
    const natural = roll.values[roll.kept];
    return <section className={`dice-tray dice-roll-card${!holding && natural === 20 ? ' is-twenty' : ''}${!holding && natural === 1 ? ' is-one' : ''}`}
        style={diceAppearanceStyle(roll.appearance)} aria-label={`${roll.who} · ${roll.label}`}>
        <header className="dice-tray-heading">
            <div><span className="dice-tray-eyebrow">{roll.rollMode ? `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}` : 'Let fate decide'}</span>
                <p><strong>{roll.who}</strong><span> · {roll.label}</span></p></div>
        </header>
        {holding ? <p className="dice-roll-card-waiting" role="status">Rolling in the dice tray…</p> : <>
            <div className="dice-roll-card-table" aria-label={`Rolled ${roll.values.join(' and ')}${roll.values.length > 1 ? `; kept ${natural}` : ''}`}>
                {roll.values.map((value, i) => <svg key={i} className={`dice-roll-card-die${i === roll.kept ? ' is-kept' : ''}`}
                    viewBox="0 0 100 112" aria-hidden="true">
                    <path className="dice-roll-card-hull" d="M50 3 96 29 96 82 50 109 4 82 4 29Z" />
                    <path d="M50 3 24 35 4 29M50 3 76 35 96 29M24 35H76L50 81ZM24 35 4 82 50 81 96 82 76 35M4 82 50 109 50 81M50 109 96 82" />
                    <text x="50" y="54" textAnchor="middle" dominantBaseline="middle">{value}</text>
                </svg>)}
            </div>
            <DiceResult roll={roll} />
        </>}
    </section>;
}
