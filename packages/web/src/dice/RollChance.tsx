import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { checkChance, type RollCheck } from './check-chance';
import './roll-chance.css';

/** Hover/focus explains the odds; clicking pins the explanation for touch users. */
export function RollChance({ check, dice, markerPosition, odds: providedOdds }: {
    check: RollCheck;
    dice: string;
    markerPosition: number;
    odds?: ReturnType<typeof checkChance>;
}) {
    const odds = providedOdds !== undefined ? providedOdds : checkChance(check, dice);
    const id = useId();
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState({ left: 0, top: 0 });
    const trigger = useRef<HTMLButtonElement>(null);
    const tip = useRef<HTMLDivElement>(null);
    const pinned = useRef(false);
    const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const cancelClose = () => clearTimeout(closeTimer.current);
    const close = () => { cancelClose(); pinned.current = false; setOpen(false); };
    const leave = () => {
        cancelClose();
        closeTimer.current = setTimeout(() => {
            if (!pinned.current && document.activeElement !== trigger.current) setOpen(false);
        }, 150);
    };

    useEffect(() => () => clearTimeout(closeTimer.current), []);
    useLayoutEffect(() => {
        if (!open || !trigger.current || !tip.current) return;
        const rect = trigger.current.getBoundingClientRect();
        const panel = tip.current.getBoundingClientRect();
        setPosition({
            left: Math.max(8, Math.min(rect.left + rect.width / 2 - panel.width / 2, window.innerWidth - panel.width - 8)),
            top: Math.max(8, Math.min(rect.top - panel.height - 8 >= 8 ? rect.top - panel.height - 8 : rect.bottom + 8,
                window.innerHeight - panel.height - 8)),
        });
    }, [open]);
    useEffect(() => {
        if (!open) return;
        const outside = (event: PointerEvent) => {
            if (trigger.current?.contains(event.target as Node) || tip.current?.contains(event.target as Node)) return;
            close();
        };
        const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
        const scroll = (event: Event) => { if (!tip.current?.contains(event.target as Node)) close(); };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', escape, true);
        window.addEventListener('resize', close);
        window.addEventListener('scroll', scroll, true);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', escape, true);
            window.removeEventListener('resize', close);
            window.removeEventListener('scroll', scroll, true);
        };
    }, [open]);

    if (!odds) return null;
    const clamped = Math.max(0, Math.min(100, markerPosition));
    const percent = `${Number(odds.percent.toFixed(2))}%`;
    const modifier = `${check.modifier >= 0 ? '+' : '−'}${Math.abs(check.modifier)}`;
    const modeLabel = odds.mode === 'advantage' ? '2d20 · keep the higher'
        : odds.mode === 'disadvantage' ? '2d20 · keep the lower' : '1d20';
    return <div className="roll-chance">
        <button ref={trigger} type="button" className="roll-chance-trigger"
            style={{ left: `${clamped}%`, transform: `translateX(-${clamped}%)` }}
            aria-expanded={open}
            aria-controls={open ? id : undefined} aria-describedby={open ? id : undefined}
            aria-label={`${percent} chance of success. Show roll breakdown`}
            onMouseEnter={() => { cancelClose(); setOpen(true); }} onMouseLeave={leave}
            onFocus={() => { cancelClose(); setOpen(true); }} onBlur={close}
            onClick={() => { cancelClose(); pinned.current = !pinned.current; setOpen(pinned.current); }}>
            <span className="roll-chance-label">Chance of success</span>
            <span className="roll-chance-info" aria-hidden="true">i</span>
            <strong>{percent}</strong>
        </button>
        {open && createPortal(<div ref={tip} id={id} role="tooltip" className="roll-chance-tooltip" style={position}
            onMouseEnter={cancelClose} onMouseLeave={leave}>
            <strong>{percent} chance of success</strong>
            <dl>
                <div><dt>Target</dt><dd>DC {check.dc}</dd></div>
                <div><dt>Modifier</dt><dd>{modifier}</dd></div>
                <div><dt>{odds.mode === 'normal' ? 'Dice' : odds.mode === 'advantage' ? 'Advantage' : 'Disadvantage'}</dt><dd>{modeLabel}</dd></div>
                {check.bonus && <div><dt>{check.bonus.label}</dt><dd>+{check.bonus.dice}</dd></div>}
            </dl>
            {check.autoFailReason ? <p>Automatically fails: {check.autoFailReason}.</p> : <>
                <p>{odds.mode === 'advantage' ? 'Higher d20' : odds.mode === 'disadvantage' ? 'Lower d20' : 'd20'} {modifier}{check.bonus ? ` + ${check.bonus.dice}` : ''} ≥ {check.dc} to pass.</p>
                <p>{odds.successes} of {odds.outcomes} equally likely outcomes succeed{check.bonus ? ', including every bonus die result' : ''}.</p>
                <p className="roll-chance-rule">Natural 1 and 20 use the total for checks and saves.</p>
            </>}
        </div>, document.body)}
    </div>;
}
