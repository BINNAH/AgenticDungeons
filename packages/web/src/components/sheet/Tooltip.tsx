/**
 * Hover (desktop) or tap (phone) popover for SRD details on gear and spells.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../ui';

export function Tooltip({ content, children, className }: { content: ReactNode | null; children: ReactNode; className?: string }) {
    const [open, setOpen] = useState(false);
    const pinned = useRef(false);
    const trigger = useRef<HTMLDivElement>(null);
    const tip = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: 0, top: 0 });

    const place = useCallback(() => {
        const r = trigger.current?.getBoundingClientRect();
        if (!r) return;
        const width = Math.min(320, window.innerWidth - 16);
        let left = r.right + 8;
        if (left + width > window.innerWidth - 8) left = r.left - width - 8;
        if (left < 8) left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
        const top = left === r.right + 8 || left === r.left - width - 8 ? r.top : r.bottom + 6;
        setPos({ left, top });
    }, []);

    useLayoutEffect(() => {
        if (!open || !tip.current) return;
        const t = tip.current.getBoundingClientRect();
        if (t.bottom > window.innerHeight - 8) setPos(p => ({ ...p, top: Math.max(8, window.innerHeight - t.height - 8) }));
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const close = (e: Event) => {
            if (e.type === 'pointerdown' && (trigger.current?.contains(e.target as Node) || tip.current?.contains(e.target as Node))) return;
            pinned.current = false;
            setOpen(false);
        };
        document.addEventListener('pointerdown', close, true);
        window.addEventListener('scroll', close, true);
        return () => {
            document.removeEventListener('pointerdown', close, true);
            window.removeEventListener('scroll', close, true);
        };
    }, [open]);

    if (!content) return <div className={className}>{children}</div>;
    return (
        <div
            ref={trigger}
            className={cx('cursor-pointer', className)}
            onMouseEnter={() => { if (!pinned.current) { place(); setOpen(true); } }}
            onMouseLeave={() => { if (!pinned.current) setOpen(false); }}
            onClick={e => {
                e.stopPropagation();
                if (open && pinned.current) { pinned.current = false; setOpen(false); }
                else { pinned.current = true; place(); setOpen(true); }
            }}
        >
            {children}
            {open && createPortal(
                <div ref={tip} className="fixed z-[90] w-[min(320px,calc(100vw-16px))] p-3.5 rounded-xl border border-[#2d3340] shadow-2xl shadow-black/60 bg-gradient-to-br from-[#1a1d23] to-[#15171c] anim-fade-in pointer-events-none"
                    style={{ left: pos.left, top: pos.top }}>
                    {content}
                </div>,
                document.body,
            )}
        </div>
    );
}

export function TipRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="flex justify-between gap-2">
            <span className="text-dim shrink-0">{label}</span>
            <span className="text-ink text-right">{value}</span>
        </div>
    );
}

export function TipDivider() {
    return <div className="h-px bg-white/[0.06]" />;
}
