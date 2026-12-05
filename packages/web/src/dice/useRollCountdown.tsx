import { useEffect, useRef, useState, type FocusEvent, type PointerEvent, type RefObject } from 'react';

export const ROLL_HOLD_MS = 4000;

/** Count only time spent reading without a hover, keyboard focus, or explicit pause. */
export function useRollCountdown(active: boolean, onDone: () => void, element: RefObject<HTMLElement | null>, canPause = true, duration = ROLL_HOLD_MS) {
    const [remaining, setRemaining] = useState(duration);
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const [held, setHeld] = useState(false);
    const budget = useRef(duration);
    const done = useRef(onDone);
    done.current = onDone;
    const paused = canPause && (hovered || focused || held);

    useEffect(() => {
        if (!active) return;
        // A result can replace the prompt under a stationary pointer or focused button.
        setHovered(!!element.current?.matches(':hover') && matchMedia('(hover: hover)').matches);
        const focus = document.activeElement;
        setFocused(!!focus && !!element.current?.contains(focus) && focus.matches(':focus-visible'));
    }, [active, element]);

    useEffect(() => {
        if (!active || paused) return;
        let previous = performance.now();
        const tick = () => {
            const now = performance.now();
            budget.current = Math.max(0, budget.current - (now - previous));
            previous = now;
            setRemaining(budget.current);
            if (budget.current === 0) {
                clearInterval(timer);
                done.current();
            }
        };
        const timer = setInterval(tick, 50);
        return () => {
            clearInterval(timer);
            budget.current = Math.max(0, budget.current - (performance.now() - previous));
        };
    }, [active, paused]);

    return {
        remaining, duration, paused, held,
        toggleHold: () => setHeld(value => !value),
        interaction: {
            onPointerEnter: (event: PointerEvent<HTMLElement>) => { if (event.pointerType !== 'touch') setHovered(true); },
            onPointerLeave: () => setHovered(false),
            onFocus: (event: FocusEvent<HTMLElement>) => {
                // Pointer clicks focus buttons too; only keyboard focus should hold the timer.
                if (event.target.matches(':focus-visible')) setFocused(true);
            },
            onBlur: (event: FocusEvent<HTMLElement>) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
            },
        },
    };
}

export function RollCountdown({ countdown }: { countdown: ReturnType<typeof useRollCountdown> }) {
    const { paused, held, remaining, duration, toggleHold } = countdown;
    return <>
        <span className="roll-countdown-hint">{paused ? 'Paused' : `Continuing in ${Math.ceil(remaining / 1000)}s`}<span className="roll-countdown-hover-hint"> · Hover to pause</span></span>
        <button type="button" className="roll-countdown-pause" aria-pressed={held} onClick={toggleHold}>
            {held ? 'Resume timer' : 'Pause timer'}
        </button>
        <div className="roll-countdown-progress" role="progressbar" aria-label="Time until the roll continues"
            aria-valuemin={0} aria-valuemax={duration / 1000} aria-valuenow={Math.ceil(remaining / 1000)}
            aria-valuetext={paused ? 'Countdown paused' : `${Math.ceil(remaining / 1000)} seconds remaining`}>
            <span style={{ transform: `scaleX(${remaining / duration})` }} />
        </div>
    </>;
}
