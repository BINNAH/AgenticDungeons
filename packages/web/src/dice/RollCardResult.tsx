import { useEffect, useRef, useState } from 'react';
import { DEFAULT_DICE_APPEARANCE } from '@agentic-dungeons/engine/dice-appearance';
import { playDiceImpact, unlockSfx } from '../audio/sfx';
import { IconRefresh } from '../components/icons';
import { useSettings } from '../store/settings';
import { DiceLandingEffects } from './DiceLandingEffects';
import { RollTable } from './RollTable';
import { RollContext } from './RollContext';
import { reducedDiceMotion } from './presentation';
import type { DiceRenderer } from './renderer';
import { diceNotation, type DiceRoll } from './rolls';
import { canRenderDice } from './dice-types';
import { diceSnapshot, diceSnapshotKey, recordedDiceThrow, rememberDiceSnapshot, rememberDiceThrow } from './snapshots';
import { diceAppearanceStyle } from './themes';
import { useAiRollPreparation } from './use-roll-preparation';
import { fallbackRecordedThrow } from './gesture';
import type { RecordedThrow } from '../lib/types';

type Phase = 'rolling' | 'die' | 'total' | 'outcome';

/** The throw and its permanent result occupy the same space in the transcript. */
export function RollCardResult({ roll, animate = false, onDone, toolCallId }: {
    roll: DiceRoll; animate?: boolean; onDone?: () => void; toolCallId?: string;
}) {
    const mode = useSettings(s => s.dice);
    const keptIndices = roll.keptIndices ?? [roll.kept];
    const singleD20 = keptIndices.length === 1 && (roll.sides?.[roll.kept] ?? 20) === 20;
    const render3D = canRenderDice(roll.values, roll.sides);
    const natural = roll.values[roll.kept];
    const key = diceSnapshotKey(roll);
    const cardKey = toolCallId ? `${toolCallId}:${key}` : key;
    const [activeKey, setActiveKey] = useState(cardKey);
    const [replay, setReplay] = useState(0);
    const [fallbackThrow, setFallbackThrow] = useState<RecordedThrow>(() =>
        roll.throw ?? recordedDiceThrow(toolCallId) ?? fallbackRecordedThrow(cardKey));
    if (activeKey !== cardKey) {
        setActiveKey(cardKey);
        setReplay(0);
        setFallbackThrow(roll.throw ?? recordedDiceThrow(toolCallId) ?? fallbackRecordedThrow(cardKey));
    }
    const recorded = roll.throw ?? recordedDiceThrow(toolCallId) ?? fallbackThrow;
    const replaying = replay > 0;
    const activeAnimate = animate || replaying;
    const canReplay = render3D && mode !== 'off' && !reducedDiceMotion();
    const preparing = useAiRollPreparation(roll.who, animate && !replaying && mode !== 'off' && !reducedDiceMotion(), key);
    const canvas = useRef<HTMLDivElement>(null);
    const latest = useRef({ roll, onDone, recorded, toolCallId });
    latest.current = { roll, onDone, recorded, toolCallId };
    const skip = useRef(() => {});
    const [phase, setPhase] = useState<Phase>(activeAnimate ? 'rolling' : 'outcome');
    const [image, setImage] = useState(() => !activeAnimate && render3D ? diceSnapshot(roll) : undefined);
    const [fallback, setFallback] = useState(!render3D);

    useEffect(() => {
        if (preparing) return;
        const { roll: currentRoll, recorded: currentThrow, toolCallId: currentToolId } = latest.current;
        if (currentToolId) rememberDiceThrow(currentToolId, currentThrow);
        const moving = activeAnimate && mode !== 'off' && !reducedDiceMotion();
        const cached = render3D && !moving ? diceSnapshot(currentRoll) : undefined;
        setImage(cached || undefined);
        setFallback(!render3D);
        setPhase(moving ? 'rolling' : 'outcome');
        let disposed = false, landed = false, completed = false;
        let renderer: DiceRenderer | undefined;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const later = (fn: () => void, ms: number) => timers.push(setTimeout(() => { if (!disposed) fn(); }, ms));
        const complete = () => {
            if (disposed || completed || !animate || replaying) return;
            completed = true;
            latest.current.onDone?.();
        };
        const capture = () => {
            if (!renderer) return;
            try {
                const still = renderer.snapshot();
                rememberDiceSnapshot(currentRoll, still);
                setImage(still);
            } catch { setFallback(true); }
            renderer.dispose(); renderer = undefined;
        };
        const land = () => {
            if (disposed || landed) return;
            landed = true;
            capture();
            setPhase('die');
            later(() => setPhase('total'), mode === 'quick' ? 120 : 280);
            later(() => setPhase('outcome'), mode === 'quick' ? 250 : 550);
            later(complete, mode === 'quick' ? 700 : 1250);
        };
        const fail = () => {
            if (disposed) return;
            renderer?.dispose(); renderer = undefined;
            setFallback(true);
            if (moving) land();
        };
        skip.current = () => {
            if (disposed) return;
            renderer?.finish();
            // finish() lands and captures the canvas; loading failures use readable dice.
            if (!landed) { landed = true; setFallback(true); }
            timers.forEach(clearTimeout);
            setPhase('outcome');
            complete();
        };
        const media = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;
        const motionChanged = () => { if (media?.matches && moving) skip.current(); };
        media?.addEventListener('change', motionChanged);
        if (!moving) complete();
        if (render3D && !cached) {
            // A stalled import or unavailable GPU must not leave the story waiting.
            later(() => { if (!landed) fail(); }, 5000);
            void import('./renderer').then(({ createDiceRenderer }) => {
                if (disposed || landed || !canvas.current) return;
                const { color: theme, background } = currentRoll.appearance ?? DEFAULT_DICE_APPEARANCE;
                const scale = currentThrow.durationScale ?? 1;
                renderer = createDiceRenderer(canvas.current, {
                    values: currentRoll.values, kept: currentRoll.kept, sides: currentRoll.sides, keptIndices: currentRoll.keptIndices, theme, background, sharedTable: true,
                    duration: (mode === 'quick' ? 650 : 1650) * scale,
                    centerDuration: (mode === 'quick' ? 300 : 850) * scale,
                    gesture: currentThrow.gesture,
                    seed: currentThrow.seed,
                    onImpact: moving ? playDiceImpact : () => {}, onLanded: moving ? land : () => {}, onError: fail,
                });
                if (!moving) { renderer.finish(); landed = true; capture(); }
            }).catch(fail);
        } else if (moving) land();
        return () => {
            disposed = true;
            timers.forEach(clearTimeout);
            media?.removeEventListener('change', motionChanged);
            renderer?.dispose();
        };
    }, [cardKey, animate, replay, replaying, activeAnimate, mode, render3D, preparing]);

    const startReplay = () => {
        if (!canReplay || phase !== 'outcome') return;
        unlockSfx();
        setReplay(count => count + 1);
    };

    const revealed = !preparing && phase !== 'rolling';
    const droppedSome = keptIndices.length < roll.values.length;
    const tableLabel = revealed
        ? `Rolled ${roll.values.join(' and ')}${droppedSome ? `; kept ${keptIndices.map(i => roll.values[i]).join(' and ')}` : ''}`
        : preparing ? 'Preparing to roll' : 'Rolling dice';
    return <section className={`dice-tray dice-roll-card${revealed && singleD20 && natural === 20 ? ' is-twenty' : ''}${revealed && singleD20 && natural === 1 ? ' is-one' : ''}`}
        style={diceAppearanceStyle(roll.appearance)} aria-label={`${roll.who} · ${roll.label}`}>
        <header className="dice-tray-heading">
            <RollContext name={roll.who} label={roll.label} reason={roll.reason}
                eyebrow={roll.rollMode && `${roll.rollMode}${roll.advantage ? ` · ${roll.advantage}` : ''}`} />
            {activeAnimate && phase !== 'outcome'
                ? <button type="button" disabled={preparing} onClick={() => skip.current()} aria-label="Skip dice animation">Skip</button>
                : canReplay && phase === 'outcome' && <button type="button" className="dice-roll-card-replay" onClick={startReplay}
                    aria-label="Replay dice roll" title="Replay roll"><IconRefresh size={12} /> Replay</button>}
        </header>
        <RollTable roll={roll} phase={preparing ? 'rolling' : phase} compact
            stageClassName="dice-roll-card-table" stageProps={{ role: 'img', 'aria-label': tableLabel }}>
            {render3D && <div className="dice-tray-canvas" key={replay} ref={canvas} />}
            {!preparing && image && <img className="dice-roll-card-snapshot" src={image} alt="" />}
            {!revealed && <span className="dice-tray-rolling">{preparing ? 'Preparing to roll' : 'Rolling'} {diceNotation(roll)}…</span>}
            {revealed && !image && (fallback || !activeAnimate) && <DiceFallback roll={roll} />}
            <DiceLandingEffects value={natural} landed={activeAnimate && revealed} count={keptIndices.length}
                sides={roll.sides?.[roll.kept]} duration={mode === 'quick' ? 600 : 1100} compact />
        </RollTable>
    </section>;
}

/** Readable without WebGL, and for die shapes the d20 renderer does not support. */
export function DiceFallback({ roll }: { roll: DiceRoll }) {
    const keptSet = new Set(roll.keptIndices ?? [roll.kept]);
    return <>{roll.values.map((value, i) => {
        const kept = keptSet.has(i);
        const dieSides = roll.sides?.[i];
        return <div key={i} className={`dice-roll-card-slot${kept ? ' is-kept' : ''}`}>
            <svg className={`dice-roll-card-die${kept ? ' is-kept' : ''}`} viewBox="0 0 100 112" aria-hidden="true">
                <path className="dice-roll-card-hull" d="M50 3 96 29 96 82 50 109 4 82 4 29Z" />
                <path d="M50 3 24 35 4 29M50 3 76 35 96 29M24 35H76L50 81ZM24 35 4 82 50 81 96 82 76 35M4 82 50 109 50 81M50 109 96 82" />
                <text x="50" y="54" textAnchor="middle" dominantBaseline="middle">{value}</text>
            </svg>
            {dieSides !== undefined && dieSides !== 20 && <span className="dice-roll-card-sides" aria-hidden="true">d{dieSides}</span>}
        </div>;
    })}</>;
}
