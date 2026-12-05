import { useLayoutEffect, useRef } from 'react';
import type { DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import type { PlayerRollPrompt } from '../lib/types';
import { socket } from '../lib/socket';
import { CheckTarget } from './CheckTarget';
import { DiceResult } from './DiceResult';
import type { DiceRoll } from './rolls';
import { reducedDiceMotion, useDiceTray } from './presentation';
import { diceAppearanceStyle } from './themes';
import './dice.css';
import './dice-roll-card.css';

/** A lightweight, permanent result in the transcript; no replay or live canvas. */
export function DiceRollCard({ roll, holding = false, toolCallId }: { roll: DiceRoll; holding?: boolean; toolCallId?: string }) {
    const presentation = useDiceTray(s => toolCallId
        ? s.queue.find(job => job.toolCallId === toolCallId) ?? (s.last?.toolCallId === toolCallId ? s.last : null)
        : null);
    const compact = holding || !!presentation;
    const slot = useRef<HTMLDivElement>(null);
    const compactHeight = useRef(0);
    useLayoutEffect(() => {
        const element = slot.current;
        if (!element) return;
        if (compact) { compactHeight.current = element.offsetHeight; return; }
        const from = compactHeight.current;
        compactHeight.current = 0;
        if (!from || reducedDiceMotion() || !element.animate) return;
        const animation = element.animate([{ height: `${from}px`, opacity: .35 }, { height: `${element.offsetHeight}px`, opacity: 1 }],
            { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
        return () => animation.cancel();
    }, [compact]);
    return <div ref={slot} className="dice-roll-slot" data-dice-roll={toolCallId}>
        {compact ? <RollStatus name={roll.who} label={roll.label}
            reason={roll.reason}
            status={holding ? 'Rolling…' : `Rolled ${roll.total ?? roll.values[roll.kept]}`}
            appearance={roll.appearance} /> : <RollCardResult roll={roll} />}
    </div>;
}

function RollStatus({ name, label, reason, status, appearance }: { name: string; label: string; reason?: string; status: string; appearance?: DiceAppearance }) {
    return <div className="dice-roll-status" style={diceAppearanceStyle(appearance)} role="status">
        <svg viewBox="0 0 24 26" aria-hidden="true"><path d="m12 1 11 6v12l-11 6L1 19V7Zm0 0L6 9l6 10 6-10Zm-11 6 5 2h12l5-2M1 19h11l11 0M12 19v6" /></svg>
        <span className="dice-roll-status-context"><strong>{name}</strong><span> · {label}</span>
            {reason && <span className="dice-roll-reason">{reason}</span>}</span>
        <span className="dice-roll-status-text">{status}</span>
    </div>;
}

function RollCardResult({ roll }: { roll: DiceRoll }) {
    const keptIndices = roll.keptIndices ?? [roll.kept];
    const keptSet = new Set(keptIndices);
    const singleD20 = keptIndices.length === 1 && (roll.sides?.[roll.kept] ?? 20) === 20;
    const natural = roll.values[roll.kept];
    const keptValues = keptIndices.map(i => roll.values[i]);
    const droppedSome = keptIndices.length < roll.values.length;
    const tableLabel = `Rolled ${roll.values.join(' and ')}${droppedSome ? `; kept ${keptValues.join(' and ')}` : ''}`;
    return <section className={`dice-tray dice-roll-card${singleD20 && natural === 20 ? ' is-twenty' : ''}${singleD20 && natural === 1 ? ' is-one' : ''}`}
        style={diceAppearanceStyle(roll.appearance)} aria-label={`${roll.who} · ${roll.label}`}>
        <header className="dice-tray-heading">
            <div>{roll.rollMode && <span className="dice-tray-eyebrow">{roll.rollMode}{roll.advantage && ` · ${roll.advantage}`}</span>}
                <p><strong>{roll.who}</strong><span> · <span className="capitalize">{roll.label}</span></span></p>
                {roll.reason && <p className="dice-roll-reason">{roll.reason}</p>}</div>
        </header>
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
    </section>;
}

/** Inline waiting card shown in the transcript while another player rolls their dice. */
export function PendingRollCard({ prompt, appearance }: { prompt: PlayerRollPrompt; appearance?: DiceAppearance }) {
    if (prompt.playerId && prompt.playerId === socket.playerId) {
        return <RollStatus name={prompt.name} label={prompt.label} reason={prompt.reason} status="Waiting for roll…" appearance={appearance} />;
    }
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
                    {prompt.reason && <p className="dice-roll-reason">{prompt.reason}</p>}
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
