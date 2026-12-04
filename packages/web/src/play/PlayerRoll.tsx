import { useEffect, useId, useState } from 'react';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { IconChevronDown, IconSword } from '../components/icons';
import { InitiativeRoll } from '../components/combat/InitiativeRoll';
import { CheckTarget } from '../dice/CheckTarget';
import type { ThrowGesture } from '../dice/gesture';
import { initiativeThrowKey, reducedDiceMotion, rememberThrow, useDiceTray } from '../dice/presentation';
import { diceAppearanceStyle } from '../dice/themes';
import { ThrowSurface } from '../dice/ThrowSurface';
import { socket } from '../lib/socket';
import type { PlayerRollPrompt } from '../lib/types';
import { useAnimations } from '../store/animation';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import '../dice/dice.css';

function formatInitiativeDice(modifier: number | undefined): string {
    if (modifier === undefined || modifier === 0) return '1d20';
    return `1d20 ${modifier > 0 ? `+${modifier}` : modifier}`;
}

/** Ready-up is part of the story too; watching the battle is never required to play. */
export function InitiativeReady({ onOpenBattle }: { onOpenBattle?: () => void } = {}) {
    const prompt = usePlay(s => s.initiative);
    const rollInitiative = usePlay(s => s.rollInitiative);
    const trayQueue = useDiceTray(s => s.queue);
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
                        roll={() => rollInitiative(prompt.id, entry.characterId)} instant rollMs={0}
                        rollingInTray={trayQueue.some(job => job.source === 'initiative' && job.characterId === entry.characterId)} />
                </div>)}
            </div>
        </div>
    </section>;
}

/** Opens the floating dice modal directly so the player can swipe or drag to roll. */
export function PlayerRoll() {
    const prompt = usePlay(s => s.playerRoll);
    const initiative = usePlay(s => s.initiative);
    const party = usePlay(s => s.party);
    const roll = usePlay(s => s.roll);
    const rollInitiative = usePlay(s => s.rollInitiative);
    const trayBusy = useDiceTray(s => s.queue.length > 0);
    const animBusy = useAnimations(s => s.queue.length > 0);
    if (trayBusy || animBusy) return null;

    if (prompt) {
        // Only open the floating center dice modal for our own action; other players' waiting rolls show inline in chat.
        if (!prompt.playerId || prompt.playerId !== socket.playerId) return null;
        const appearance = party?.find(c => c.id === prompt.characterId)?.dice_appearance ?? DEFAULT_DICE_APPEARANCE;
        return (
            <RollPrompt
                key={prompt.id}
                name={prompt.name}
                label={prompt.label}
                dice={prompt.dice}
                check={prompt.check}
                playerId={prompt.playerId}
                appearance={appearance}
                throwKey={prompt.toolCallId}
                onRoll={() => roll(prompt.id)}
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
            name={myEntry.name}
            label="Initiative"
            eyebrow="Combat begins · Your roll"
            dice={formatInitiativeDice(modifier)}
            statusHint="Combat begins. Roll for turn order."
            playerId={myEntry.playerId}
            appearance={appearance}
            throwKey={initiativeThrowKey(initiative.id, myEntry.characterId)}
            onRoll={() => rollInitiative(initiative.id, myEntry.characterId)}
        />
    );
}

interface RollPromptProps {
    name: string;
    label: string;
    dice: string;
    playerId: string | null;
    appearance: DiceAppearance;
    throwKey: string;
    onRoll: () => void;
    check?: PlayerRollPrompt['check'];
    eyebrow?: string;
    statusHint?: string;
}

function RollPrompt({ name, label, dice, playerId, appearance, throwKey, onRoll, check, eyebrow, statusHint }: RollPromptProps) {
    const diceMode = useSettings(s => s.dice);
    const [sent, setSent] = useState(false);
    const [minimized, setMinimized] = useState(false);
    const stageId = useId();
    const mine = !!playerId && playerId === socket.playerId;
    const showStage = mine && diceMode !== 'off' && !reducedDiceMotion();
    const rollMode = /\bdisadvantage\b/i.test(dice) ? 'disadvantage' : /\badvantage\b/i.test(dice) ? 'advantage' : undefined;

    useEffect(() => {
        if (!showStage) return;
        let active = true;
        const warm = () => { void import('../dice/renderer').then(m => { if (active) m.prepareDiceAssets(appearance.color); }).catch(() => {}); };
        const idle = typeof requestIdleCallback === 'function';
        const token = idle ? requestIdleCallback(warm, { timeout: 500 }) : window.setTimeout(warm, 80);
        return () => { active = false; if (idle) cancelIdleCallback(token); else clearTimeout(token); };
    }, [showStage, appearance.color]);

    const triggerRoll = (gesture?: ThrowGesture) => {
        if (!mine || sent) return;
        setSent(true);
        rememberThrow(throwKey, gesture);
        onRoll();
    };

    return (
        <section
            aria-label="Requested dice roll"
            className={`dice-tray dice-tray-prompt${mine ? ' is-mine' : ' is-waiting'}${minimized ? ' is-minimized' : ''}`}
            style={diceAppearanceStyle(appearance)}
            data-dice-color={appearance.color}
            data-dice-background={appearance.background}
        >
            <header className="dice-tray-heading">
                <div>
                    <span className="dice-tray-eyebrow">
                        {eyebrow ?? (mine ? (rollMode ? `Your roll · ${rollMode}` : 'Your roll')
                            : playerId ? 'Waiting for roll' : 'Player away')}
                    </span>
                    <p><strong>{name}</strong><span> · <span className="capitalize">{label}</span></span></p>
                </div>
                <div className="dice-tray-controls">
                    {mine && (
                        <button type="button" className="dice-tray-roll-btn" disabled={sent} onClick={() => triggerRoll()}>
                            {sent ? 'Rolling…' : 'Roll dice'}
                        </button>
                    )}
                    {showStage && (
                        <button
                            type="button"
                            onClick={() => setMinimized(m => !m)}
                            aria-label={minimized ? 'Expand dice tray' : 'Minimize dice tray'}
                            aria-expanded={!minimized}
                            aria-controls={stageId}
                        >
                            {minimized ? 'Expand' : 'Minimize'}
                            <IconChevronDown size={14} className={minimized ? 'dice-tray-chevron is-up' : 'dice-tray-chevron'} />
                        </button>
                    )}
                </div>
            </header>
            {!minimized && check && <CheckTarget {...check} />}
            {showStage && (
                <div id={stageId} className="dice-tray-stage has-throw" hidden={minimized}>
                    <div className="dice-tray-prompt-bed" aria-hidden="true" />
                    {sent
                        ? <span className="dice-tray-rolling">Rolling…</span>
                        : <ThrowSurface onThrow={triggerRoll} empty />}
                </div>
            )}
            <div className="dice-tray-prompt-footer" role="status">
                <span className="dice-tray-prompt-dice">{dice}</span>
                <span className="dice-tray-prompt-status">
                    {mine ? (sent ? 'Rolling…' : (statusHint ?? 'Your roll. The DM is waiting for you.'))
                        : playerId ? `Waiting for ${name} to roll…` : `Waiting for ${name} to reconnect…`}
                </span>
            </div>
        </section>
    );
}
