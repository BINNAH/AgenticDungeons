import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import type { PlayerRollPrompt } from '../lib/types';
import { socket } from '../lib/socket';
import { useEventHighlight } from '../play/use-event-highlight';
import { finishAnimation, useAnimations } from '../store/animation';
import { isMyCharacterName, usePlay } from '../store/play';
import { DiceFallback, RollCardResult } from './RollCardResult';
import { RollTable } from './RollTable';
import { ReadyDice } from './ReadyDice';
import { RollContext } from './RollContext';
import { diceNotation, type DiceRoll } from './rolls';
import { minimizeDice, minimizeRollPrompt, useDiceTray } from './presentation';
import { diceAppearanceStyle } from './themes';
import './dice.css';
import './dice-roll-card.css';

/** Shared rolls animate in place; settled rolls retain the same 3D artwork. */
export function DiceRollCard({ roll, holding = false, toolCallId }: { roll: DiceRoll; holding?: boolean; toolCallId?: string }) {
    const inline = usePlay(s => {
        const item = s.items.find(item => item.key === toolCallId);
        return item?.kind === 'tool'
            && (item.name === 'roll_dice' || ((item.name === 'skill_check' && !item.events.some(e => e.type !== 'text'))
                || (item.name === 'saving_throw' && !s.gameState?.combat?.active))
                && !isMyCharacterName(roll.who, s.party, s.players));
    });
    const narrationPending = usePlay(s => !!toolCallId && !!s.dmReveal?.pendingTools?.includes(toolCallId));
    const first = useAnimations(s => !!toolCallId && s.queue[0] === toolCallId);
    const active = first && !narrationPending;
    const presentation = useDiceTray(s => toolCallId
        ? s.queue.find(job => job.toolCallId === toolCallId) ?? (s.last?.toolCallId === toolCallId ? s.last : null)
        : null);
    const handingOff = useDiceTray(s => !!presentation && s.handoffId === presentation.id);
    const compact = (holding && (!inline || !active)) || (!!presentation && !handingOff);
    const recent = useEventHighlight(!handingOff, `${toolCallId}:${compact ? 'compact' : 'result'}`, holding);
    // Lay out the real result before flight, then crossfade in place. A second
    // height animation would make the tray collapse to the placeholder first.
    return <div className={`dice-roll-slot${handingOff ? ' is-handoff' : ''}`} data-dice-roll={toolCallId}
        data-event-highlight={recent || undefined} aria-hidden={handingOff || undefined}>
        {compact ? <RollStatus name={roll.who} label={roll.label}
            reason={roll.reason} roll={roll} settled={!holding && !narrationPending}
            check={presentation?.prompt?.check} dice={presentation?.prompt?.dice ?? diceNotation(roll)}
            status={narrationPending ? 'Waiting for narration…' : holding ? 'Rolling…' : `Rolled ${roll.total ?? roll.values[roll.kept]}`}
            appearance={roll.appearance} onOpen={presentation && !handingOff ? () => minimizeDice(false) : undefined} />
            : <RollCardResult roll={roll} animate={inline && holding && active} toolCallId={toolCallId}
                onDone={() => { if (toolCallId) finishAnimation(toolCallId); }} />}
    </div>;
}

function RollStatus({ name, label, reason, status, appearance, onOpen, check, dice = '1d20', roll, settled = false }: {
    name: string; label: string; reason?: string; status: string; appearance?: DiceAppearance; onOpen?: () => void;
    check?: PlayerRollPrompt['check']; dice?: string; roll?: DiceRoll; settled?: boolean;
}) {
    const contents = <>
        <div className="dice-roll-status-heading">
            <span className="dice-roll-status-context"><strong>{name}</strong><span> · {label}</span>
                {reason && <span className="dice-roll-reason">{reason}</span>}</span>
            <span className="dice-roll-status-text" role="status">{status}</span>
        </div>
        <RollTable check={check} dice={dice} roll={roll} phase={settled ? 'outcome' : 'rolling'} compact showChance={false}>
            {settled && roll ? <DiceFallback roll={roll} /> : <ReadyDice dice={dice} theme={appearance?.color ?? DEFAULT_DICE_APPEARANCE.color} caption={false} />}
        </RollTable>
    </>;
    return <div className={`dice-roll-status${onOpen ? ' is-interactive' : ''}`} style={diceAppearanceStyle(appearance)}>
        {contents}
        {onOpen && <button type="button" className="dice-roll-status-open" onClick={onOpen} aria-label={`Open dice roll for ${name}: ${label}`} />}
    </div>;
}

/** Inline waiting card shown in the transcript while another player rolls their dice. */
export function PendingRollCard({ prompt, appearance }: { prompt: PlayerRollPrompt; appearance?: DiceAppearance }) {
    const recent = useEventHighlight(true, prompt.id);
    if (prompt.playerId && prompt.playerId === socket.playerId) {
        return <div data-event-highlight={recent || undefined}><RollStatus name={prompt.name} label={prompt.label} reason={prompt.reason} status="Waiting for roll…" appearance={appearance} check={prompt.check} dice={prompt.dice}
            onOpen={() => minimizeRollPrompt(prompt.toolCallId, false)} /></div>;
    }
    return (
        <section
            aria-label={`Waiting for ${prompt.name} · ${prompt.label}`}
            className="dice-tray dice-roll-card dice-tray-prompt is-waiting"
            data-event-highlight={recent || undefined}
            style={diceAppearanceStyle(appearance)}
        >
            <header className="dice-tray-heading">
                <RollContext name={prompt.name} label={prompt.label} reason={prompt.reason}
                    eyebrow={prompt.playerId ? 'Waiting for roll' : 'Player away'} />
            </header>
            <RollTable check={prompt.check} dice={prompt.dice} compact showChance={false}>
                <ReadyDice dice={prompt.dice} theme={appearance?.color ?? DEFAULT_DICE_APPEARANCE.color} caption={false} />
            </RollTable>
            <div className="dice-tray-prompt-footer" role="status">
                <span className="dice-tray-prompt-dice">{prompt.dice}</span>
                <span className="dice-tray-prompt-status">
                    {prompt.playerId ? `Waiting for ${prompt.name} to roll…` : `Waiting for ${prompt.name} to reconnect…`}
                </span>
            </div>
        </section>
    );
}
