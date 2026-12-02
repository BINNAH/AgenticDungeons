/**
 * Pieces every screen shares: the top bar (with the character you play), the
 * server status banner, and toasts.
 */
import type { ReactNode } from 'react';
import { Link, navigate, useLocation } from '../router';
import { useApp } from '../store/app';
import { IconAlert, IconBack, IconLayers, IconSettings, IconX } from './icons';
import { openSettings } from './SettingsModal';
import { Avatar, cx, IconButton } from './ui';

export function AppHeader({ title, back, actions }: { title?: ReactNode; back?: string; actions?: ReactNode }) {
    const me = useApp(s => s.me);
    const { path } = useLocation();
    return (
        <header className="sticky top-0 z-30 bg-bg/90 backdrop-blur border-b border-line safe-top">
            <div className="max-w-5xl mx-auto flex items-center gap-2 px-3 h-14">
                {back ? (
                    <IconButton label="Back" onClick={() => navigate(back)}><IconBack size={18} /></IconButton>
                ) : (
                    <Link to={me ? '/campaigns' : '/'} className="flex items-center gap-2 pr-1">
                        <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-red-500/25 to-violet-500/25 flex items-center justify-center text-red-300"><IconLayers size={17} /></span>
                    </Link>
                )}
                <div className="flex-1 min-w-0 font-display text-lg text-ink truncate">{title ?? 'AgenticDungeons'}</div>
                {actions}
                <IconButton label="Settings" onClick={() => openSettings()}><IconSettings size={17} /></IconButton>
                {me && path !== '/' && (
                    <Link to="/" title="You play this character. Tap to choose another."
                        className="inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-xl text-xs text-dim hover:text-ink hover:bg-surface2 transition-colors max-w-40">
                        <Avatar name={me.name} url={me.portraitUrl} size="sm" dead={me.died_at != null} /><span className="truncate">{me.name}</span>
                    </Link>
                )}
            </div>
        </header>
    );
}

export function StatusBanner() {
    const status = useApp(s => s.status);
    const error = useApp(s => s.statusError);
    if (error) {
        return (
            <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 flex gap-2.5">
                <IconAlert size={18} className="shrink-0 mt-0.5" /><span>{error}</span>
            </div>
        );
    }
    if (!status || status.dm.ready) return null;
    return (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
            <div className="flex gap-2.5">
                <IconAlert size={18} className="shrink-0 mt-0.5 text-amber-300" />
                <div>
                    <div className="font-semibold">The Dungeon Master isn't set up yet</div>
                    <p className="text-amber-100/80 mt-0.5">{status.dm.hint} Put them in <code className="text-amber-200">.env</code> (see <code className="text-amber-200">.env.example</code>) and restart the server. You can still build campaigns and characters.</p>
                </div>
            </div>
        </div>
    );
}

export function Toasts() {
    const toasts = useApp(s => s.toasts);
    const dismiss = useApp(s => s.dismissToast);
    return (
        <div className="fixed z-[80] bottom-24 sm:bottom-6 inset-x-0 flex flex-col items-center gap-2 px-4 pointer-events-none" aria-live="polite">
            {toasts.map(t => (
                <div key={t.id} className={cx(
                    'pointer-events-auto max-w-md w-full flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm shadow-xl anim-fade-up backdrop-blur',
                    t.tone === 'error' ? 'bg-[#2a1516]/95 border-red-500/35 text-red-100' : t.tone === 'success' ? 'bg-[#11241b]/95 border-emerald-500/35 text-emerald-100' : 'bg-surface2/95 border-line text-ink',
                )}>
                    <span className="flex-1">{t.text}</span>
                    <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="text-dim hover:text-ink"><IconX size={14} /></button>
                </div>
            ))}
        </div>
    );
}
