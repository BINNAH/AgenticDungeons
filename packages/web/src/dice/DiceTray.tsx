import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BattleDiceOverlay } from '../components/combat/BattleDiceOverlay';
import { playDiceImpact } from '../audio/sfx';
import { IconChevronDown } from '../components/icons';
import { finishAnimation, useAnimations } from '../store/animation';
import { socket } from '../lib/socket';
import { isMyCharacterName, usePlay } from '../store/play';
import { useSettings } from '../store/settings';
import { clearThrow, dismissDice, finishDice, initiativeThrowKey, minimizeDice, mountDicePresentation, presentDice, promptForTool, recordedThrowForTool, reducedDiceMotion, resetDice, startDiceHandoff, throwForTool, useDiceTray, type DicePresentation } from './presentation';
import { RollCountdown, useRollCountdown } from './useRollCountdown';
import { RollTable } from './RollTable';
import type { RollCheck } from './check-chance';
import { rememberDiceSnapshot, rememberDiceThrow } from './snapshots';
import { DiceLandingEffects } from './DiceLandingEffects';
import type { DiceRenderer } from './renderer';
import { loadedRenderer, loadRenderer } from './renderer-loader';
import { diceNotation, freeRoll, keptDice, singleD20, initiativeDiceRoll, saveRoll, skillRoll } from './rolls';
import type { ThrowGesture } from './gesture';
import { ThrowSurface } from './ThrowSurface';
import { RollTrayFrame } from './RollTrayFrame';
import { handoffDice } from './handoff';
import { DEFAULT_DICE_APPEARANCE, type DiceAppearance } from '@agentic-dungeons/engine/dice-appearance';
import { diceAppearanceStyle } from './themes';
import './dice.css';

/** Own checks use the throw tray; DM rolls and other characters' checks play inline. */
function ChatRollPlayback() {
    const key = useAnimations(s => s.queue[0]);
    const item = usePlay(s => s.items.find(item => item.key === key));
    const narrationPending = usePlay(s => !!key && !!s.dmReveal?.pendingTools?.includes(key));
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const inCombat = usePlay(s => !!s.gameState?.combat?.active);
    const enabled = useSettings(s => s.dice !== 'off');
    useLayoutEffect(() => {
        if (!key || item?.kind !== 'tool' || narrationPending) return;
        const isSkill = item.name === 'skill_check' && !item.events.some(e => e.type !== 'text');
        const isOutOfCombatSave = item.name === 'saving_throw' && !inCombat;
        const isDmRoll = item.name === 'roll_dice';
        if (!isSkill && !isOutOfCombatSave && !isDmRoll) return;
        const roll = isDmRoll ? freeRoll(item.result, item.args, item.diceAppearance, item.diceThrow)
            : isSkill ? skillRoll(item.result, item.diceAppearance, item.diceThrow)
                : saveRoll(item.events, item.args, item.diceThrow);
        if (!roll || !enabled || reducedDiceMotion()) {
            clearThrow(key);
            finishAnimation(key);
            return;
        }
        if (isDmRoll || !isMyCharacterName(roll.who, party, players)) {
            // The virtualized card owns playback. If it is offscreen or unmounted,
            // still release narration instead of waiting for the reader to scroll.
            // Includes the ally's preparation and the renderer's loading fallback.
            const timer = setTimeout(() => finishAnimation(key), 11_000);
            return () => clearTimeout(timer);
        }
        let active = true;
        const recorded = roll.throw ?? recordedThrowForTool(key);
        if (recorded) rememberDiceThrow(key, recorded);
        const presentation = presentDice(roll, recorded?.gesture ?? throwForTool(key), { toolCallId: key, prompt: promptForTool(key), throw: recorded });
        void presentation.done.then(() => { clearThrow(key); if (active) finishAnimation(key); });
        return () => { active = false; presentation.cancel(); };
    }, [key, item, party, players, inCombat, enabled, narrationPending]);
    return null;
}

/** Plays the player's own initiative roll in the 3D dice tray when the server resolves it. */
function InitiativeRollPlayback() {
    const initiative = usePlay(s => s.initiative);
    const party = usePlay(s => s.party);
    const enabled = useSettings(s => s.dice !== 'off');
    const pendingRef = useRef(new Set<string>());
    const presentedRef = useRef(new Set<string>());
    const promptIdRef = useRef<string | null>(null);

    useLayoutEffect(() => {
        if (!initiative) {
            pendingRef.current.clear();
            promptIdRef.current = null;
            return;
        }
        if (promptIdRef.current !== initiative.id) {
            pendingRef.current.clear();
            presentedRef.current.clear();
            promptIdRef.current = initiative.id;
        }
        for (const entry of initiative.entries) {
            const mine = !!entry.playerId && entry.playerId === socket.playerId;
            if (!mine) continue;
            const key = initiativeThrowKey(initiative.id, entry.characterId);
            if (!entry.result) {
                pendingRef.current.add(key);
                continue;
            }
            if (!pendingRef.current.has(key) || presentedRef.current.has(key)) continue;
            pendingRef.current.delete(key);
            presentedRef.current.add(key);
            if (!enabled || reducedDiceMotion()) {
                clearThrow(key);
                continue;
            }
            const fallbackAppearance = party.find(c => c.id === entry.characterId)?.dice_appearance ?? undefined;
            const roll = initiativeDiceRoll(entry, fallbackAppearance);
            if (!roll) {
                clearThrow(key);
                continue;
            }
            const recorded = recordedThrowForTool(key);
            const presentation = presentDice(roll, recorded?.gesture ?? throwForTool(key), {
                source: 'initiative',
                characterId: entry.characterId,
                prompt: promptForTool(key),
                throw: recorded,
            });
            void presentation.done.then(() => clearThrow(key));
        }
    }, [initiative, party, enabled]);
    return null;
}

export function DiceTray({ playback = true, onThrow, appearance = DEFAULT_DICE_APPEARANCE, battleHost, readyFormula = '1d20', readyCheck }: { playback?: boolean; onThrow?: (gesture?: ThrowGesture) => void; appearance?: DiceAppearance; battleHost?: HTMLElement | null; readyFormula?: string; readyCheck?: RollCheck }) {
    const myPlayerRoll = usePlay(s => playback && !!s.playerRoll && s.playerRoll.playerId === socket.playerId);
    const myInitiativePending = usePlay(s => playback && !!s.initiative?.entries.some(e => !e.result && !!e.playerId && e.playerId === socket.playerId));
    const job = useDiceTray(s => s.queue[0] ?? (playback && (myPlayerRoll || myInitiativePending) ? null : s.last));
    const pending = useDiceTray(s => s.queue.length > 0);
    const mode = useSettings(s => s.dice);
    const theme = job?.roll.appearance?.color ?? appearance.color;
    useEffect(() => {
        if (mode === 'off' || reducedDiceMotion()) return;
        let active = true;
        const warm = () => { void loadRenderer().then(module => { if (active) module.prepareDiceAssets(theme); }).catch(() => {}); };
        const idle = typeof requestIdleCallback === 'function';
        const token = idle ? requestIdleCallback(warm, { timeout: 1000 }) : window.setTimeout(warm, 150);
        return () => { active = false; if (idle) cancelIdleCallback(token); else clearTimeout(token); };
    }, [mode, theme]);
    useEffect(() => {
        if (mode === 'off') resetDice();
    }, [mode]);
    useEffect(() => {
        const media = matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => { if (media.matches) resetDice(); };
        media.addEventListener('change', update);
        return () => { media.removeEventListener('change', update); resetDice(); };
    }, []);
    return <>{playback && <><ChatRollPlayback /><InitiativeRollPlayback /></>}{mode !== 'off' && (job
        ? playback && battleHost && pending
            ? createPortal(<BattleTrayRoll key={job.id} job={job} />, battleHost)
            : <TrayRoll key={playback ? job.id : 'tray'} job={job} playback={playback} onThrow={!pending ? onThrow : undefined} readyFormula={readyFormula} />
        : onThrow && <section className="dice-tray dice-tray-ready" style={diceAppearanceStyle(appearance)} aria-label="Ready to throw dice">
            <header className="dice-tray-heading">
                <div><span className="dice-tray-eyebrow">Your throw</span><p><strong>The table is ready.</strong></p></div>
                <button type="button" className="dice-tray-roll-btn" onClick={() => onThrow()}>Roll dice</button>
            </header>
            <RollTable dice={readyFormula} check={readyCheck}><ThrowSurface onThrow={onThrow} empty dice={readyFormula} theme={appearance.color} /></RollTable>
        </section>)}</>;
}

/** Initiative and skill results use the battlefield's card too when that view is open. */
function BattleTrayRoll({ job }: { job: DicePresentation }) {
    const member = usePlay(s => s.party.find(c => c.name === job.roll.who));
    const quick = useSettings(s => s.dice === 'quick');
    const confirm = useSettings(s => s.battleRollAdvance === 'confirm');
    useEffect(() => mountDicePresentation(job.id), [job.id]);
    return <BattleDiceOverlay roll={job.roll} check={job.prompt?.check} mine quick={quick} confirm={confirm}
        continuation={!!job.prompt}
        target={job.prompt ? <span className="battle-dice-need">{job.prompt.dice}</span> : undefined}
        reason={job.prompt?.reason}
        gesture={job.gesture ?? job.throw?.gesture} seed={job.throw?.seed} durationScale={job.throw?.durationScale}
        matchup={{ actionLabel: job.roll.label, kind: 'save', left: {
            name: job.roll.who, portrait: member?.portraitUrl ?? null, side: 'pc', mine: true, rolling: true, down: false,
        } }} onDone={() => { finishDice(job.id); dismissDice(job.id); }} />;
}

function TrayRoll({ job, playback, onThrow, readyFormula }: { job: DicePresentation; playback: boolean; onThrow?: (gesture?: ThrowGesture) => void; readyFormula?: string }) {
    const { roll } = job;
    // Finish the current toss consistently; appearance/speed changes apply next roll.
    const [activeId, setActiveId] = useState(job.id);
    const [mode, setMode] = useState(() => useSettings.getState().dice);
    const appearance = roll.appearance ?? DEFAULT_DICE_APPEARANCE;
    const theme = appearance.color, background = appearance.background;
    const canvas = useRef<HTMLDivElement>(null);
    const tray = useRef<HTMLElement>(null);
    const skip = useRef<() => void>(() => {});
    const minimized = useDiceTray(s => s.minimized);
    const stageId = useId();
    const [phase, setPhase] = useState<'rolling' | 'die' | 'total' | 'outcome'>('rolling');
    const [fallback, setFallback] = useState(false);
    const [skipped, setSkipped] = useState(false);
    if (activeId !== job.id) {
        setActiveId(job.id);
        setMode(useSettings.getState().dice);
        setPhase('rolling');
        setFallback(false);
        setSkipped(false);
    }
    const closing = useDiceTray(s => s.handoffId === job.id);
    const burstMs = mode === 'quick' ? 600 : 1100;
    const natural = roll.values[roll.kept];
    const isD20 = singleD20(roll);
    const dc = roll.target?.match(/^DC (-?\d+(?:\.\d+)?)$/)?.[1];
    useEffect(() => mountDicePresentation(job.id), [job.id]);
    const complete = () => {
        finishDice(job.id);
        if (playback) startDiceHandoff(job.id);
    };
    const countdown = useRollCountdown(playback && phase === 'outcome' && !closing, complete, tray, !minimized);
    useLayoutEffect(() => {
        if (!closing) return;
        if (!tray.current || reducedDiceMotion()) { dismissDice(job.id); return; }
        return handoffDice(tray.current, job.toolCallId, () => dismissDice(job.id));
    }, [closing, job]);
    useLayoutEffect(() => {
        let disposed = false, landed = false;
        let renderer: DiceRenderer | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const land = () => {
            if (disposed || landed) return;
            if (playback && renderer) {
                try { rememberDiceSnapshot(roll, renderer.snapshot()); } catch { /* The chat card can render its own still. */ }
            }
            landed = true; setPhase('die');
            const quick = mode === 'quick';
            later(() => setPhase('total'), quick ? 120 : 280);
            later(() => setPhase('outcome'), quick ? 250 : 550);
            if (!playback) later(() => finishDice(job.id), quick ? 650 : 1150);
        };
        const fail = (error?: unknown) => {
            if (disposed) return;
            if (error) console.warn('3D dice unavailable; showing the roll directly.', error);
            renderer?.dispose(); renderer = undefined;
            setFallback(true); land();
        };
        skip.current = () => {
            if (disposed) return;
            setSkipped(true);
            renderer?.finish();
            if (!renderer) setFallback(true);
            landed = true;
            timers.forEach(clearTimeout);
            setPhase('outcome');
            complete();
        };
        if (reducedDiceMotion()) { finishDice(job.id); return; }
        // Loading/GPU failures fall back to readable results, never a stuck roll.
        later(() => { if (!landed) fail(); }, 5000);
        const startRenderer = ({ createDiceRenderer }: typeof import('./renderer')) => {
            if (disposed || landed || !canvas.current) return;
            try {
                const scale = job.throw?.durationScale ?? 1;
                renderer = createDiceRenderer(canvas.current, { values: roll.values, kept: roll.kept, theme, background,
                    sides: roll.sides, keptIndices: roll.keptIndices,
                    duration: (mode === 'quick' ? 650 : 1650) * scale, centerDuration: (mode === 'quick' ? 300 : 850) * scale,
                    gesture: job.gesture ?? job.throw?.gesture, seed: job.throw?.seed,
                    sharedTable: true, onImpact: playDiceImpact, onLanded: land, onError: fail });
            } catch (error) { fail(error); }
        };
        const cached = loadedRenderer();
        if (cached) startRenderer(cached);
        else void loadRenderer().then(startRenderer).catch(fail);
        return () => { disposed = true; timers.forEach(clearTimeout); renderer?.dispose(); };
    }, [job, mode, theme, background, playback]);
    const revealed = phase !== 'rolling';
    const stage = <>
        <div className="dice-tray-canvas" key={job.id} ref={canvas} />
        {!revealed && <span className="dice-tray-rolling">Rolling {diceNotation(roll)}…</span>}
        {fallback && <div className="dice-tray-fallback" aria-hidden="true">{roll.values.map((value, i) =>
            <span key={i} className={keptDice(roll).includes(i) ? 'is-kept' : ''}>{value}<small> d{roll.sides?.[i] ?? 20}</small></span>)}</div>}
        <DiceLandingEffects value={natural} sides={roll.sides?.[roll.kept]} count={keptDice(roll).length} landed={revealed && !skipped} duration={burstMs} />
        {onThrow && phase === 'outcome' && <ThrowSurface onThrow={onThrow} showHint={false} dice={readyFormula ?? diceNotation(roll)} theme={theme} />}
    </>;
    if (playback) {
        const prompt = job.prompt ?? {
            name: roll.who, label: roll.label, reason: roll.reason, dice: diceNotation(roll), minimized: false,
            eyebrow: job.source === 'initiative' ? 'Combat begins · Your roll' : roll.rollMode ? `Your roll · ${roll.rollMode}` : 'Your roll',
            check: dc !== undefined && roll.modifier !== undefined ? { dc: Number(dc), modifier: roll.modifier, rollMode: roll.rollMode } : undefined,
        };
        return <RollTrayFrame trayRef={tray} prompt={prompt} appearance={appearance} minimized={minimized} roll={roll} phase={phase}
            interaction={countdown.interaction}
            onMinimize={() => minimizeDice(!minimized)} continuation={!!job.prompt} label={`${roll.who} · ${roll.label}`}
            className={revealed && isD20 && natural === 20 ? 'is-twenty' : revealed && isD20 && natural === 1 ? 'is-one' : ''}
            action={<button type="button" className="dice-tray-roll-btn" disabled={closing}
                onClick={() => phase === 'outcome' ? complete() : skip.current()} aria-label={phase === 'outcome' ? 'Continue after roll' : 'Skip dice animation'}>
                {phase === 'outcome' ? 'Continue' : 'Skip'}
            </button>}
            footer={phase === 'outcome' && !closing ? <div className="dice-tray-countdown"><RollCountdown countdown={countdown} /></div> : null}>
            {stage}
        </RollTrayFrame>;
    }
    return (
        <section className={`dice-tray${minimized ? ' is-minimized' : ''}${revealed && isD20 && natural === 20 ? ' is-twenty' : ''}${revealed && isD20 && natural === 1 ? ' is-one' : ''}`}
            style={diceAppearanceStyle(appearance)} data-dice-color={theme} data-dice-background={background} aria-label={`${roll.who} · ${roll.label}`}>
            <header className="dice-tray-heading">
                <div>{(job.source === 'initiative' || roll.rollMode) && <span className="dice-tray-eyebrow">{job.source === 'initiative' ? 'Combat begins' : `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}`}</span>}
                    <p><strong>{roll.who}</strong><span> · {roll.label}</span></p>
                    {roll.reason && <p className="dice-roll-reason">{roll.reason}</p>}</div>
                <div className="dice-tray-controls">
                    {onThrow && phase === 'outcome' && <button type="button" className="dice-tray-roll-btn" onClick={() => onThrow()}>Roll dice</button>}
                    {phase !== 'outcome' && <button type="button" onClick={() => skip.current()} aria-label="Skip dice animation">Skip</button>}
                    <button type="button" onClick={() => minimizeDice(!minimized)} aria-label={minimized ? 'Expand dice tray' : 'Minimize dice tray'}
                        aria-expanded={!minimized} aria-controls={stageId}>{minimized ? 'Expand' : 'Minimize'}
                        <IconChevronDown size={14} className={minimized ? 'dice-tray-chevron is-up' : 'dice-tray-chevron'} /></button>
                </div>
            </header>
            <RollTable roll={roll} phase={phase} compact={minimized} stageProps={{ id: stageId }}
                check={dc !== undefined && roll.modifier !== undefined ? { dc: Number(dc), modifier: roll.modifier, rollMode: roll.rollMode } : undefined}>
                {stage}
            </RollTable>
        </section>
    );
}
