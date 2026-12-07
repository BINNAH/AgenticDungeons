import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { IconSword } from '../components/icons';
import { InitiativeRoll } from '../components/combat/InitiativeRoll';
import { BattleDiceFrame } from '../components/combat/BattleDiceFrame';
import type { BattleRollMatchup } from '../components/combat/BattleDiceOverlay';
import { RollTable } from '../dice/RollTable';
import { RollTrayFrame } from '../dice/RollTrayFrame';
import { PendingRollCard } from '../dice/DiceRollCard';
import { createRecordedThrow, type ThrowGesture } from '../dice/gesture';
import { initiativeThrowKey, minimizeRollPrompt, reducedDiceMotion, rememberThrow, useDiceTray, useRollPrompt } from '../dice/presentation';
import { ThrowSurface } from '../dice/ThrowSurface';
import { socket } from '../lib/socket';
import type { PlayerRollPrompt, RecordedThrow } from '../lib/types';
import { useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import '../dice/dice.css';

function formatInitiativeDice(modifier: number | undefined): string {
    if (modifier === undefined || modifier === 0) return '1d20';
    return `1d20 ${modifier > 0 ? `+${modifier}` : modifier}`;
}

/** Initiative has no pending skill-check card, so give its closed modal a chat entry too. */
export function MinimizedInitiativeRoll() {
    const initiative = usePlay(s => s.initiative);
    const narrationPending = usePlay(s => !!s.initiative && !!s.dmReveal?.pendingTools?.includes(s.initiative.toolCallId));
    const minimizedKey = useRollPrompt(s => s.minimizedKey);
    const entry = initiative?.entries.find(e => !e.result && !!e.playerId && e.playerId === socket.playerId
        && initiativeThrowKey(initiative.id, e.characterId) === minimizedKey);
    if (!initiative || !entry || narrationPending) return null;
    return <div className="py-1.5"><PendingRollCard appearance={entry.diceAppearance} prompt={{
        id: initiative.id, toolCallId: initiativeThrowKey(initiative.id, entry.characterId),
        characterId: entry.characterId, name: entry.name, playerId: entry.playerId,
        label: 'Initiative', dice: formatInitiativeDice(entry.modifier),
    }} /></div>;
}

/** Ready-up is part of the story too; watching the battle is never required to play. */
export function InitiativeReady({ onOpenBattle }: { onOpenBattle?: () => void } = {}) {
    const prompt = usePlay(s => s.initiative);
    const rollInitiative = usePlay(s => s.rollInitiative);
    const narrationPending = usePlay(s => !!s.initiative && !!s.dmReveal?.pendingTools?.includes(s.initiative.toolCallId));
    const trayQueue = useDiceTray(s => s.queue);
    if (!prompt || narrationPending) return null;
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
                        roll={() => rollInitiative(prompt.id, entry.characterId)} instant rollMs={0}
                        rollingInTray={trayQueue.some(job => job.source === 'initiative' && job.characterId === entry.characterId)} />
                </div>)}
            </div>
        </div>
    </section>;
}

/** Show the player's roll in the battlefield card, or in the floating story tray. */
export function PlayerRoll({ battleHost }: { battleHost?: HTMLElement | null }) {
    const request = usePlay(s => s.playerRoll);
    const [submitted, setSubmitted] = useState<PlayerRollPrompt | null>(null);
    // The server clears player_roll before tool_end. Keep the submitted frame
    // mounted through that gap, but release it on completion, cancellation, or reset.
    const awaitingResult = usePlay(s => !!submitted && s.dmActive && s.items.some(item =>
        item.kind === 'tool' && item.key === submitted.toolCallId && item.result === null && !item.isError));
    const resultReceived = useDiceTray(s => !!submitted && !!s.revealedRolls?.includes(submitted.id));
    const prompt = request ?? (awaitingResult && !resultReceived ? submitted : null);
    useEffect(() => {
        if (submitted && (resultReceived || !awaitingResult || (request && request.id !== submitted.id))) setSubmitted(null);
    }, [submitted, awaitingResult, request, resultReceived]);
    const initiative = usePlay(s => s.initiative);
    const party = usePlay(s => s.party);
    const roll = usePlay(s => s.roll);
    const rollInitiative = usePlay(s => s.rollInitiative);
    const narrationPending = usePlay(s => !!s.dmReveal?.pendingTools?.includes(s.playerRoll?.toolCallId ?? s.initiative?.toolCallId ?? ''));
    const trayBusy = useDiceTray(s => s.queue.length > 0);
    const animBusy = useAnimations(s => s.queue.length > 0);
    if (trayBusy || animBusy || narrationPending) return null;

    if (prompt) {
        // Other players' pending rolls stay in chat; only the owner can roll here.
        if (!prompt.playerId || prompt.playerId !== socket.playerId) return null;
        const appearance = party?.find(c => c.id === prompt.characterId)?.dice_appearance ?? DEFAULT_DICE_APPEARANCE;
        return (
            <RollPrompt
                key={prompt.id}
                battleHost={battleHost}
                portrait={party?.find(c => c.id === prompt.characterId)?.portraitUrl ?? null}
                name={prompt.name}
                label={prompt.label}
                reason={prompt.reason}
                dice={prompt.dice}
                check={prompt.check}
                playerId={prompt.playerId}
                appearance={appearance}
                throwKey={prompt.toolCallId}
                onRoll={diceThrow => { setSubmitted(prompt); roll(prompt.id, diceThrow); }}
            />
        );
    }

    const myEntry = initiative?.entries.find(e => !e.result && !!e.playerId && e.playerId === socket.playerId);
    if (!initiative || !myEntry) return null;

    const member = party?.find(c => c.id === myEntry.characterId);
    const dexMod = member?.stats ? Math.floor((member.stats.dex - 10) / 2) : undefined;
    const modifier = myEntry.modifier ?? dexMod;
    const appearance = myEntry.diceAppearance ?? member?.dice_appearance ?? DEFAULT_DICE_APPEARANCE;
    return (
        <RollPrompt
            key={`${initiative.id}-${myEntry.characterId}`}
            battleHost={battleHost}
            portrait={member?.portraitUrl ?? null}
            name={myEntry.name}
            label="Initiative"
            dice={formatInitiativeDice(modifier)}
            playerId={myEntry.playerId}
            appearance={appearance}
            throwKey={initiativeThrowKey(initiative.id, myEntry.characterId)}
            onRoll={() => rollInitiative(initiative.id, myEntry.characterId)}
        />
    );
}

interface RollPromptProps {
    battleHost?: HTMLElement | null;
    portrait: string | null;
    name: string;
    label: string;
    reason?: string;
    dice: string;
    playerId: string | null;
    appearance: DiceAppearance;
    throwKey: string;
    onRoll: (diceThrow?: RecordedThrow) => void;
    check?: PlayerRollPrompt['check'];
}

function RollPrompt({ name, label, reason, dice, playerId, appearance, throwKey, onRoll, check, battleHost, portrait }: RollPromptProps) {
    const diceMode = useSettings(s => s.dice);
    const [sent, setSent] = useState(false);
    const minimized = useRollPrompt(s => s.minimizedKey === throwKey);
    const mine = !!playerId && playerId === socket.playerId;
    const showStage = mine && diceMode !== 'off' && !reducedDiceMotion();
    const d20 = dice.match(/^[12]d20(?:\s*\((?:dis)?advantage\))?\s*([+-]\s*\d+)?(?:\s+(?:dis)?advantage)?$/i);
    const modifier = check?.modifier ?? (d20 ? Number(d20[1]?.replace(/\s/g, '') ?? 0) : undefined);
    const readyFormula = `${dice} ${check?.rollMode ?? ''}${check?.bonus ? ` + ${check.bonus.dice}` : ''}`;
    const frame = { name, label, reason, dice, check, minimized, eyebrow: '' };

    const triggerRoll = (gesture?: ThrowGesture) => {
        if (!mine || sent) return;
        setSent(true);
        const recorded = createRecordedThrow(gesture);
        rememberThrow(throwKey, recorded.gesture, frame, recorded);
        onRoll(recorded);
    };

    if (battleHost) {
        const matchup: BattleRollMatchup = {
            actionLabel: label,
            kind: /death/i.test(label) ? 'death_save' : /attack/i.test(label) ? 'melee' : 'save',
            left: { name, portrait, side: 'pc', down: false, mine, rolling: true },
        };
        return createPortal(<BattleDiceFrame matchup={matchup} mine={mine} appearance={appearance} reason={reason}
            target={<span className="battle-dice-need">{dice}</span>}
            footer={<button type="button" className="battle-dice-continue" disabled={sent} onClick={() => triggerRoll()}>{sent ? 'Rolling…' : 'Roll dice'}</button>}>
            <RollTable check={check} dice={dice} phase={sent ? 'rolling' : 'outcome'} compact={!showStage} stageClassName="battle-dice-stage" showResult>
                {showStage && !sent && <ThrowSurface onThrow={triggerRoll} empty showHint={false} modifier={modifier} dice={readyFormula} theme={appearance.color} />}
                {sent && <span className="dice-tray-rolling" role="status">Rolling…</span>}
            </RollTable>
        </BattleDiceFrame>, battleHost);
    }

    return (
        <RollTrayFrame prompt={frame} appearance={appearance} minimized={minimized} onMinimize={() => minimizeRollPrompt(throwKey, true)}
            prompting phase={sent ? 'rolling' : 'outcome'} showStage={showStage} label="Requested dice roll"
            action={<button type="button" className="dice-tray-roll-btn" disabled={sent} onClick={() => triggerRoll()}>
                {sent ? 'Rolling…' : 'Roll dice'}
            </button>}
            footer={null}>
            {sent ? <span className="dice-tray-rolling" role="status">Rolling…</span> : <ThrowSurface onThrow={triggerRoll} empty showHint={false} modifier={modifier} dice={readyFormula} theme={appearance.color} />}
        </RollTrayFrame>
    );
}
