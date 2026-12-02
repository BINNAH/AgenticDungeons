/**
 * Small shared building blocks: buttons, avatars, HP bars, overlays, fields.
 */
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { IconX } from './icons';

export function cx(...parts: (string | false | null | undefined)[]): string {
    return parts.filter(Boolean).join(' ');
}

// ── Buttons ──────────────────────────────────────────────────────────

type Tone = 'red' | 'violet' | 'green' | 'amber' | 'blue' | 'neutral' | 'ghost' | 'danger';

const TONES: Record<Tone, string> = {
    red: 'bg-red-500/15 border-red-500/30 text-red-300 hover:bg-red-500/25',
    violet: 'bg-violet-500/15 border-violet-500/30 text-violet-300 hover:bg-violet-500/25',
    green: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25',
    amber: 'bg-amber-500/15 border-amber-500/30 text-amber-300 hover:bg-amber-500/25',
    blue: 'bg-sky-500/15 border-sky-500/30 text-sky-300 hover:bg-sky-500/25',
    neutral: 'bg-surface2 border-line text-ink hover:bg-raised',
    ghost: 'bg-transparent border-transparent text-dim hover:text-ink hover:bg-surface2',
    danger: 'bg-transparent border-transparent text-red-400/80 hover:text-red-300 hover:bg-red-500/10',
};

export function Button({ tone = 'neutral', size = 'md', className, children, busy, ...rest }:
    ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; size?: 'sm' | 'md' | 'lg'; busy?: boolean }) {
    const sizes = { sm: 'px-2.5 py-1 text-xs rounded-lg', md: 'px-3.5 py-2 text-sm rounded-xl', lg: 'px-5 py-3 text-sm rounded-xl' };
    return (
        <button
            type="button"
            className={cx(
                'inline-flex items-center justify-center gap-2 border font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none select-none',
                sizes[size], TONES[tone], className,
            )}
            disabled={busy || rest.disabled}
            {...rest}
        >
            {busy && <Spinner size={14} />}
            {children}
        </button>
    );
}

export function IconButton({ label, className, children, active, ...rest }:
    ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            className={cx(
                'inline-flex items-center justify-center w-9 h-9 rounded-xl transition-colors shrink-0',
                active ? 'bg-surface2 text-ink' : 'text-dim hover:text-ink hover:bg-surface2',
                className,
            )}
            {...rest}
        >
            {children}
        </button>
    );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
    return (
        <svg className={cx('animate-spin', className)} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
            <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        </svg>
    );
}

export function Badge({ children, tone = 'neutral', className }: { children: ReactNode; tone?: Tone; className?: string }) {
    const t: Record<Tone, string> = {
        red: 'bg-red-500/15 text-red-300', violet: 'bg-violet-500/15 text-violet-300', green: 'bg-emerald-500/15 text-emerald-300',
        amber: 'bg-amber-500/15 text-amber-300', blue: 'bg-sky-500/15 text-sky-300', neutral: 'bg-surface2 text-dim',
        ghost: 'text-dim', danger: 'bg-red-500/15 text-red-300',
    };
    return <span className={cx('inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide leading-none', t[tone], className)}>{children}</span>;
}

// ── Avatars & HP ─────────────────────────────────────────────────────

const AVATAR_SIZES = { xs: 'w-5 h-5 text-[9px]', sm: 'w-7 h-7 text-[11px]', md: 'w-9 h-9 text-sm', lg: 'w-12 h-12 text-base', xl: 'w-20 h-20 text-2xl' };

export function Avatar({ name, url, size = 'sm', tone = 'pc', className, dead }:
    { name: string; url?: string | null; size?: keyof typeof AVATAR_SIZES; tone?: 'pc' | 'npc' | 'dm'; className?: string; dead?: boolean }) {
    const ring = tone === 'npc' ? 'border-red-500/40' : tone === 'dm' ? 'border-gold/50' : 'border-sky-400/35';
    const fill = tone === 'npc' ? 'bg-red-500/15 text-red-300' : tone === 'dm' ? 'bg-gold/15 text-gold' : 'bg-sky-500/15 text-sky-300';
    const base = cx('rounded-full shrink-0 border', AVATAR_SIZES[size], ring, dead && 'grayscale opacity-60', className);
    if (url) return <img src={url} alt={name} className={cx(base, 'object-cover bg-surface2')} loading="lazy" draggable={false} />;
    return <div className={cx(base, fill, 'flex items-center justify-center font-bold select-none')}>{name.charAt(0).toUpperCase() || '?'}</div>;
}

export function hpColor(hp: number, max: number): string {
    const pct = max > 0 ? hp / max : 0;
    return pct > 0.6 ? 'bg-emerald-500' : pct > 0.3 ? 'bg-yellow-500' : 'bg-red-500';
}

/** An HP bar; with `from`, it animates down (or up) from the previous value. */
export function HpBar({ hp, max, from, height = 'h-1.5', className }: { hp: number; max: number; from?: number; height?: string; className?: string }) {
    const pct = (v: number) => (max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0);
    const bar = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (from === undefined || !bar.current) return;
        const el = bar.current;
        el.style.transition = 'none';
        el.style.width = `${pct(from)}%`;
        const t = setTimeout(() => {
            el.style.transition = '';
            el.style.width = `${pct(hp)}%`;
        }, 250);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hp, from, max]);
    return (
        <div className={cx('rounded-full bg-surface2 overflow-hidden', height, className)}>
            <div ref={bar} className={cx('h-full rounded-full transition-[width] duration-1000 ease-out', hpColor(hp, max))} style={{ width: `${pct(hp)}%` }} />
        </div>
    );
}

// ── Overlays ─────────────────────────────────────────────────────────

function useEscape(onClose: () => void, dialogRef?: React.RefObject<HTMLElement | null>) {
    useEffect(() => {
        const h = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (dialogRef?.current) {
                const dialogs = document.querySelectorAll('[role="dialog"]');
                if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== dialogRef.current) return;
            }
            onClose();
        };
        window.addEventListener('keydown', h);
        return () => window.removeEventListener('keydown', h);
    }, [onClose, dialogRef]);
}

function useLockScroll() {
    useEffect(() => {
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = prev; };
    }, []);
}

/** Centered dialog on wide screens, bottom sheet on phones. */
export function Modal({ title, onClose, children, footer, wide, zClass = 'z-[60]' }:
    { title?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; zClass?: string }) {
    const dialogRef = useRef<HTMLDivElement>(null);
    useEscape(onClose, dialogRef);
    useLockScroll();
    const id = useId();
    return createPortal(
        <div className={cx('fixed inset-0 flex items-end sm:items-center justify-center', zClass)}>
            <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px] anim-fade-in" onClick={onClose} />
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={title ? id : undefined}
                className={cx(
                    'relative w-full bg-surface border border-line shadow-2xl flex flex-col max-h-[92dvh]',
                    'rounded-t-2xl sm:rounded-2xl anim-sheet-up sm:anim-pop-in',
                    wide ? 'sm:max-w-2xl' : 'sm:max-w-md',
                )}>
                {title && (
                    <div className="flex items-center gap-2 px-4 pt-4 pb-2 shrink-0">
                        <h2 id={id} className="flex-1 font-display text-lg text-ink">{title}</h2>
                        <IconButton label="Close" onClick={onClose}><IconX /></IconButton>
                    </div>
                )}
                <div className="px-4 pb-4 overflow-y-auto">{children}</div>
                {footer && <div className="px-4 py-3 border-t border-line flex gap-2 justify-end shrink-0 safe-bottom">{footer}</div>}
            </div>
        </div>,
        document.body,
    );
}

/** A side panel, full screen on phones. */
export function Drawer({ onClose, children, label, side = 'right' }: { onClose: () => void; children: ReactNode; label: string; side?: 'left' | 'right' }) {
    useEscape(onClose);
    return createPortal(
        <div className={cx('fixed inset-0 z-40 flex', side === 'left' ? 'justify-start' : 'justify-end')}>
            <div className="absolute inset-0 bg-black/50 anim-fade-in" onClick={onClose} />
            <aside aria-label={label} className={cx('relative w-full sm:w-[440px] h-full bg-bg border-line shadow-2xl flex flex-col', side === 'left' ? 'border-r anim-slide-right' : 'border-l anim-slide-left')}>
                {children}
            </aside>
        </div>,
        document.body,
    );
}

// ── Confirm dialog ───────────────────────────────────────────────────

interface ConfirmRequest {
    message: ReactNode;
    confirmLabel: string;
    danger: boolean;
    resolve: (ok: boolean) => void;
}

const useConfirmStore = create<{ request: ConfirmRequest | null }>(() => ({ request: null }));

export function confirmDialog(message: ReactNode, opts: { confirmLabel?: string; danger?: boolean } = {}): Promise<boolean> {
    return new Promise(resolve => {
        useConfirmStore.setState({ request: { message, confirmLabel: opts.confirmLabel ?? 'OK', danger: opts.danger ?? false, resolve } });
    });
}

export function ConfirmHost() {
    const request = useConfirmStore(s => s.request);
    if (!request) return null;
    const done = (ok: boolean) => {
        useConfirmStore.setState({ request: null });
        request.resolve(ok);
    };
    return (
        <Modal onClose={() => done(false)} zClass="z-[70]"
            footer={<>
                <Button tone="ghost" onClick={() => done(false)}>Cancel</Button>
                <Button tone={request.danger ? 'red' : 'blue'} onClick={() => done(true)} autoFocus>{request.confirmLabel}</Button>
            </>}>
            <div className="pt-5 text-sm text-ink leading-relaxed">{request.message}</div>
        </Modal>
    );
}

// ── Form fields ──────────────────────────────────────────────────────

export const inputClass = 'w-full px-3 py-2.5 rounded-xl bg-bg border border-line text-sm text-ink placeholder:text-dim/60 focus:outline-none focus:border-sky-400/50 transition-colors';

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
    return (
        <label className="block">
            <span className="block text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">{label}</span>
            {children}
            {hint && <span className="block text-[11px] text-dim mt-1">{hint}</span>}
        </label>
    );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-2 mb-2.5">
            <h3 className="text-[11px] font-semibold text-dim uppercase tracking-wider">{children}</h3>
            {action}
        </div>
    );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
    return (
        <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
            onClick={() => onChange(!checked)}
            className={cx('relative w-10 h-6 rounded-full transition-colors shrink-0 disabled:opacity-40', checked ? 'bg-emerald-500/70' : 'bg-raised')}>
            <span className={cx('absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-4')} />
        </button>
    );
}

export function formatDate(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
    if (days === 0 && d.getDate() === now.getDate()) return `Today ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    if (days < 2 && d.getDate() === now.getDate() - 1) return 'Yesterday';
    if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
