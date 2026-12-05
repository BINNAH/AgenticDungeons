import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { unlockSfx } from '../audio/sfx';
import { readThrow, type PointerSample, type ThrowBounds, type ThrowGesture } from './gesture';

interface Drag { id: number; start: PointerSample; samples: PointerSample[]; bounds: ThrowBounds }

/** Pointer capture keeps a mouse or finger throw intact even past the tray edge. */
export function ThrowSurface({ onThrow, empty = false, showHint = true, modifier }: {
    onThrow: (gesture?: ThrowGesture) => void; empty?: boolean; showHint?: boolean; modifier?: number;
}) {
    const drag = useRef<Drag | null>(null);
    const [touch, setTouch] = useState<{ x: number; y: number; width: number; height: number; trail: string } | null>(null);
    const frame = useRef(0);
    const fade = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(fade.current); }, []);
    const sample = (event: PointerEvent): PointerSample => ({ x: event.clientX, y: event.clientY, time: event.timeStamp });
    const cancel = () => {
        drag.current = null; cancelAnimationFrame(frame.current); frame.current = 0;
        clearTimeout(fade.current); setTouch(null);
    };
    const move = (event: PointerEvent) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        const point = sample(event);
        current.samples.push(point);
        current.samples = current.samples.filter(p => p.time >= point.time - 150);
        // Preserve every input sample for the flick; paint feedback once per frame.
        if (!frame.current) frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            if (drag.current !== current) return;
            const last = current.samples.at(-1)!;
            const { left, top, width, height } = current.bounds;
            setTouch({ x: last.x - left, y: last.y - top, width, height,
                trail: current.samples.filter(p => p.time >= last.time - 65).map(p => `${p.x - left},${p.y - top}`).join(' ') });
            clearTimeout(fade.current);
            fade.current = setTimeout(() => setTouch(value => value ? { ...value, trail: '' } : null), 80);
        });
    };
    return <div className={`dice-throw-surface${touch ? ' is-touching' : ''}`} role="button" tabIndex={0}
        aria-label="Throw dice: flick and release, or press Enter" onContextMenu={event => event.preventDefault()}
        onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || drag.current) return;
            event.preventDefault(); unlockSfx();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            const start = sample(event);
            drag.current = { id: event.pointerId, start, samples: [start], bounds: event.currentTarget.getBoundingClientRect() };
            move(event);
        }} onPointerMove={move}
        onPointerUp={event => {
            const current = drag.current;
            if (!current || event.pointerId !== current.id) return;
            move(event);
            const gesture = readThrow(current.start, current.samples, current.bounds);
            cancel();
            event.currentTarget.releasePointerCapture(event.pointerId);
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
        {empty && !touch && <svg className="dice-throw-emblem" viewBox="0 0 100 110" aria-hidden="true">
            <path d="M50 3 95 29 95 81 50 107 5 81 5 29Z M50 3 24 35 5 29 M50 3 76 35 95 29 M24 35H76L50 81Z M24 35 5 81 50 81 95 81 76 35 M50 81V107" />
            {modifier !== undefined && <text x="50" y="55" textAnchor="middle" dominantBaseline="middle">{modifier >= 0 ? '+' : '−'}{Math.abs(modifier)}</text>}
        </svg>}
        {touch && <svg className="dice-touch-feedback" viewBox={`0 0 ${touch.width} ${touch.height}`} aria-hidden="true">
            {touch.trail && <polyline points={touch.trail} fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" opacity=".18" />}
            <circle cx={touch.x} cy={touch.y} r="17" fill="currentColor" fillOpacity=".08" stroke="currentColor" strokeOpacity=".65" strokeWidth="1.5" />
            <circle cx={touch.x} cy={touch.y} r="3" fill="currentColor" />
        </svg>}
        {showHint && <span className="dice-throw-hint">{touch ? 'Flick, then let go' : 'Flick the dice'}
            <small>{touch ? 'A quick swipe gives them a kick.' : empty ? 'Swipe quickly and release. Or use Roll dice.' : 'Swipe quickly to toss again.'}</small></span>}
    </div>;
}
