import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { unlockSfx } from '../audio/sfx';
import { readThrow, type PointerSample, type ThrowBounds, type ThrowGesture } from './gesture';
import { DEFAULT_DICE_APPEARANCE } from '@agentic-dungeons/engine/dice-appearance';
import type { DiceTheme } from './themes';
import { ReadyDice, type DiceGrab } from './ReadyDice';

interface Drag {
    id: number;
    pointerType: string;
    start: PointerSample;
    samples: PointerSample[];
    bounds: ThrowBounds;
    rest: { x: number; y: number };
    pos: { x: number; y: number };
    target: { x: number; y: number };
}

interface GrabFeedback extends DiceGrab {
    width: number;
    height: number;
    trail: string;
}

const TOUCH_LIFT_PX = 28;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function visualPoint(point: PointerSample, bounds: ThrowBounds) {
    const padX = Math.min(28, bounds.width * .18);
    const padY = Math.min(24, bounds.height * .18);
    return {
        x: clamp(point.x - bounds.left, padX, Math.max(padX, bounds.width - padX)),
        y: clamp(point.y - bounds.top, padY, Math.max(padY, bounds.height - padY)),
    };
}

/** Pointer capture keeps a mouse or finger throw intact even past the tray edge. */
export function ThrowSurface({ onThrow, empty = false, showHint = true, modifier, dice = '1d20', theme = DEFAULT_DICE_APPEARANCE.color }: {
    onThrow: (gesture?: ThrowGesture) => void; empty?: boolean; showHint?: boolean; modifier?: number;
    dice?: string; theme?: DiceTheme;
}) {
    const drag = useRef<Drag | null>(null);
    const poolRef = useRef<HTMLDivElement | null>(null);
    const [grab, setGrab] = useState<GrabFeedback | null>(null);
    const frame = useRef(0);
    const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(settle.current); }, []);

    const sample = (event: PointerEvent, pointerType: string = event.pointerType): PointerSample => ({
        x: event.clientX,
        y: event.clientY - (pointerType === 'touch' ? TOUCH_LIFT_PX : 0),
        time: event.timeStamp,
    });

    const cancel = () => {
        drag.current = null; cancelAnimationFrame(frame.current); frame.current = 0;
        clearTimeout(settle.current); setGrab(null);
    };

    const paint = (current: Drag) => {
        const { left, top, width, height } = current.bounds;
        // Blend quickly toward the pointer so the dice feel weighty without lagging behind a flick.
        current.pos = {
            x: current.pos.x + (current.target.x - current.pos.x) * .62,
            y: current.pos.y + (current.target.y - current.pos.y) * .62,
        };
        const last = current.samples.at(-1)!;
        const recent = current.samples.find(p => p.time >= last.time - 60) ?? current.samples[0];
        const dt = Math.max(16, last.time - recent.time);
        const vx = (last.x - recent.x) / dt;
        const vy = (last.y - recent.y) / dt;
        const trailPoints = current.samples.filter(p => p.time >= last.time - 70);
        const trailSpan = trailPoints.length > 1
            ? Math.hypot(last.x - trailPoints[0].x, last.y - trailPoints[0].y)
            : 0;
        const trail = trailSpan > 16
            ? trailPoints.map(p => `${p.x - left},${p.y - top}`).join(' ')
            : '';
        setGrab({
            x: current.pos.x - current.rest.x,
            y: current.pos.y - current.rest.y,
            tilt: clamp(vx * 14, -22, 22),
            lagX: clamp(-vx * 9, -14, 14),
            lagY: clamp(-vy * 9, -10, 10),
            width,
            height,
            trail,
        });
        clearTimeout(settle.current);
        settle.current = setTimeout(() => {
            setGrab(value => value ? { ...value, tilt: 0, lagX: 0, lagY: 0, trail: '' } : null);
        }, 80);
    };

    const record = (event: PointerEvent) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        const point = sample(event, current.pointerType);
        current.samples.push(point);
        current.samples = current.samples.filter(p => p.time >= point.time - 180);
        current.target = visualPoint(point, current.bounds);
        // Preserve every input sample for the flick; paint grabbed dice once per frame.
        if (!frame.current) frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            if (drag.current !== current) return;
            paint(current);
        });
    };

    return <div className={`dice-throw-surface${grab ? ' is-touching' : ''}`} role="button" tabIndex={0}
        aria-label="Throw dice: grab and flick across the tray, or press Enter" onContextMenu={event => event.preventDefault()}
        onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || drag.current) return;
            event.preventDefault(); unlockSfx();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            const bounds = event.currentTarget.getBoundingClientRect();
            const start = sample(event);
            const poolRect = poolRef.current?.getBoundingClientRect();
            const rest = poolRect && poolRect.width > 0 && poolRect.height > 0
                ? { x: poolRect.left - bounds.left + poolRect.width / 2, y: poolRect.top - bounds.top + poolRect.height / 2 }
                : { x: bounds.width / 2, y: bounds.height / 2 };
            const initial = visualPoint(start, bounds);
            const current: Drag = {
                id: event.pointerId,
                pointerType: event.pointerType,
                start,
                samples: [start],
                bounds,
                rest,
                pos: initial,
                target: initial,
            };
            drag.current = current;
            setGrab({
                x: initial.x - rest.x,
                y: initial.y - rest.y,
                tilt: 0,
                lagX: 0,
                lagY: 0,
                width: bounds.width,
                height: bounds.height,
                trail: '',
            });
        }} onPointerMove={record}
        onPointerUp={event => {
            const current = drag.current;
            if (!current || event.pointerId !== current.id) return;
            const point = sample(event, current.pointerType);
            current.samples.push(point);
            current.samples = current.samples.filter(p => p.time >= point.time - 180);
            const gesture = readThrow(current.start, current.samples, current.bounds);
            cancel();
            event.currentTarget.releasePointerCapture(event.pointerId);
            // Drop back to rest unless the player actually flicked the dice.
            if (gesture) onThrow(gesture);
        }} onPointerCancel={event => { if (event.pointerId === drag.current?.id) cancel(); }}
        onLostPointerCapture={event => { if (event.pointerId === drag.current?.id) cancel(); }} onBlur={cancel}
        onKeyDown={event => {
            if (event.key === 'Escape') { cancel(); return; }
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                if (!event.repeat) { cancel(); unlockSfx(); onThrow(); }
            }
        }}>
        {grab && grab.trail && <svg className="dice-touch-feedback" viewBox={`0 0 ${grab.width} ${grab.height}`} aria-hidden="true">
            <polyline points={grab.trail} fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" opacity=".16" />
        </svg>}
        {(empty || grab) && <ReadyDice dice={dice} theme={theme} modifier={modifier} caption={empty} grab={grab} poolRef={poolRef} />}
        {showHint && !empty && <span className="dice-throw-hint">{grab ? 'Flick, then let go' : 'Grab & flick to roll again'}
            <small>{grab ? 'Release gently to put them back.' : 'Hold, flick, and let go.'}</small></span>}
    </div>;
}
