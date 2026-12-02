import { useId, useRef, useState, type PointerEvent } from 'react';
import { unlockSfx } from '../audio/sfx';
import { readThrow, type PointerSample, type ThrowBounds, type ThrowGesture } from './gesture';

interface Drag { id: number; start: PointerSample; samples: PointerSample[]; bounds: ThrowBounds }

/** Pointer capture keeps a mouse or finger throw intact even past the tray edge. */
export function ThrowSurface({ onThrow, empty = false }: { onThrow: (gesture?: ThrowGesture) => void; empty?: boolean }) {
    const drag = useRef<Drag | null>(null);
    const [aim, setAim] = useState<{ x: number; y: number; endX: number; endY: number; width: number; height: number; power: number } | null>(null);
    const marker = useId();
    const sample = (event: PointerEvent): PointerSample => ({ x: event.clientX, y: event.clientY, time: event.timeStamp });
    const cancel = () => { drag.current = null; setAim(null); };
    const move = (event: PointerEvent) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        const point = sample(event);
        current.samples.push(point);
        current.samples = current.samples.filter(p => p.time >= point.time - 150);
        const { left, top, width, height } = current.bounds;
        setAim({ x: current.start.x - left, y: current.start.y - top, endX: point.x - left, endY: point.y - top,
            width, height, power: readThrow(current.start, current.samples, current.bounds)?.power ?? 0 });
    };
    return <div className={`dice-throw-surface${aim ? ' is-aiming' : ''}`} role="button" tabIndex={0}
        aria-label="Throw dice: drag and release, or press Enter" onContextMenu={event => event.preventDefault()}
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
        {empty && !aim && <svg className="dice-throw-emblem" viewBox="0 0 100 110" aria-hidden="true">
            <path d="M50 3 95 29 95 81 50 107 5 81 5 29Z M50 3 24 67 95 81 50 3 M5 29 76 67 50 107 24 67 5 29 M24 67 76 67 95 29 M50 3 76 67" />
        </svg>}
        {aim && <svg className="dice-throw-aim" viewBox={`0 0 ${aim.width} ${aim.height}`} aria-hidden="true">
            <defs><marker id={marker} markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0 0 8 4 0 8Z" fill="currentColor" /></marker></defs>
            <circle cx={aim.x} cy={aim.y} r="8" fill="none" stroke="currentColor" strokeWidth="2" />
            <line x1={aim.x} y1={aim.y} x2={aim.endX} y2={aim.endY} stroke="currentColor" strokeWidth="3" markerEnd={`url(#${marker})`} />
        </svg>}
        <span className="dice-throw-hint">{aim ? 'Release to throw · Esc to cancel' : 'Drag or swipe to throw'}
            {aim ? <span className="dice-throw-power"><span style={{ width: `${15 + aim.power * 85}%` }} /></span>
                : <small>{empty ? 'Faster swipe, bigger toss. Or use Roll dice.' : 'Throw another test roll. Faster swipe, bigger toss.'}</small>}</span>
    </div>;
}
