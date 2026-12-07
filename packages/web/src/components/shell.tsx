/**
 * Persistent app chrome shared across every lobby screen: the collapsible left
 * sidebar (matching the play screen's SessionSidebar), right-side scrolling
 * workspace, page header helper, server status banner, and toasts.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, match, useLocation } from '../router';
import { useApp } from '../store/app';
import { useSettings } from '../store/settings';
import { IconAlert, IconBack, IconMap, IconPlus, IconQrCode, IconSettings, IconSidebar, IconSparkle, IconUsers, IconX } from './icons';
import { LobbyInviteModal } from './InviteModal';
import { openProviderWizard, useProviderConfigAvailable } from './ProviderSetup';
import { openSettings } from './SettingsModal';
import { Avatar, Button, cx } from './ui';
import './app-shell.css';

function ConnectionStatus() {
    const connection = useApp(s => s.connection);
    const ok = connection === 'open';
    const label = ok ? 'Connected' : connection === 'closed' ? 'Offline' : 'Reconnecting…';
    return (
        <div className="app-sidebar-status">
            <div className="app-sidebar-connection" role="status" aria-label={label} title={label}>
                <span className={cx('w-2 h-2 rounded-full shrink-0', ok ? 'bg-emerald-400' : connection === 'closed' ? 'bg-red-400 animate-pulse' : 'bg-amber-400 animate-pulse')} />
                <span className="app-sidebar-label">{label}</span>
            </div>
        </div>
    );
}

export function AppSidebar({ menuOpen, setMenuOpen }: { menuOpen: boolean; setMenuOpen: (open: boolean) => void }) {
    const { path } = useLocation();
    const me = useApp(s => s.me);
    const campaigns = useApp(s => s.campaigns);
    const { sidebarCollapsed, set } = useSettings();
    const [inviteOpen, setInviteOpen] = useState(false);
    const id = useId();
    const sidebar = useRef<HTMLElement>(null);

    const charMatch = match('/characters/:id', path);
    const campaignMatch = match('/campaigns/:id', path);
    const isNewChar = !!match('/characters/new', path);
    const isCampaigns = !!match('/campaigns', path);
    const isViewingMe = !!(me && charMatch?.id === me.id);
    const isCharacters = path === '/' || (!me && !isNewChar && !charMatch) || (!!charMatch && !isNewChar && !isViewingMe);
    const liveCampaigns = campaigns?.filter(c => c.live && c.live.onlineCount > 0) ?? [];
    const liveIds = new Set(liveCampaigns.map(c => c.id));
    const myCampaigns = campaigns?.filter(c => !liveIds.has(c.id) && c.characters.some(ch => ch.id === me?.id)) ?? [];
    const sidebarCampaigns = [...liveCampaigns, ...myCampaigns];

    // Close the mobile drawer on navigation or when crossing to desktop width.
    useEffect(() => { setMenuOpen(false); }, [path, setMenuOpen]);
    useEffect(() => {
        const media = window.matchMedia('(max-width: 640px)');
        const update = () => { if (!media.matches) setMenuOpen(false); };
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, [setMenuOpen]);

    useEffect(() => {
        if (!menuOpen) return;
        const panel = sidebar.current;
        panel?.querySelector<HTMLButtonElement>('.app-sidebar-close')?.focus();
        const keydown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); setMenuOpen(false); }
            if (event.key !== 'Tab' || !panel) return;
            const controls = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]')].filter(el => el.getClientRects().length > 0 && el.tabIndex >= 0);
            const first = controls[0], last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        };
        panel?.addEventListener('keydown', keydown);
        return () => panel?.removeEventListener('keydown', keydown);
    }, [menuOpen, setMenuOpen]);

    return (
        <>
            {menuOpen && <button type="button" className="app-sidebar-backdrop" aria-label="Close navigation" tabIndex={-1} onClick={() => setMenuOpen(false)} />}
            <aside ref={sidebar} id={id} className={cx('app-sidebar', sidebarCollapsed && 'is-collapsed', menuOpen && 'is-open')}
                aria-label="Main navigation" role={menuOpen ? 'dialog' : undefined} aria-modal={menuOpen ? true : undefined}>
                <div className="app-sidebar-top">
                    <Link to="/" className="app-sidebar-label app-sidebar-brand">AgenticDungeons</Link>
                    <button type="button" className="app-sidebar-collapse" title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!sidebarCollapsed}
                        onClick={() => set({ sidebarCollapsed: !sidebarCollapsed })}><IconSidebar size={18} /></button>
                    <button type="button" className="app-sidebar-close" aria-label="Close navigation" onClick={() => setMenuOpen(false)}><IconX size={18} /></button>
                </div>

                <nav className="app-sidebar-nav" aria-label="Primary">
                    <Link to="/" className="app-sidebar-item" aria-current={isCharacters ? 'page' : undefined} title="Characters">
                        <IconUsers size={17} /><span className="app-sidebar-label">Characters</span>
                    </Link>
                    <Link to="/characters/new" className="app-sidebar-item" aria-current={isNewChar ? 'page' : undefined} title="New character">
                        <IconPlus size={17} /><span className="app-sidebar-label">New character</span>
                    </Link>
                </nav>

                {me && (
                    <div className="app-sidebar-campaigns">
                        <div className="app-sidebar-section-head"><span>Playing as</span></div>
                        <Link to={`/characters/${me.id}`} className="app-sidebar-hero" aria-current={isViewingMe ? 'page' : undefined}
                            title={`${me.name} — Character sheet`}>
                            <Avatar name={me.name} url={me.portraitUrl} size="sm" dead={me.died_at != null} />
                            <span className="app-sidebar-label min-w-0 flex-1">
                                <span className="block text-xs font-medium text-ink truncate">{me.name}</span>
                                <span className="block text-[10px] text-dim truncate">
                                    {[me.class, `Lv ${me.level}`].filter(Boolean).join(' · ') || 'Active character'}
                                </span>
                            </span>
                        </Link>
                        <Link to="/campaigns" className="app-sidebar-item" aria-current={isCampaigns ? 'page' : undefined} title="Campaigns">
                            <IconMap size={17} /><span className="app-sidebar-label">{sidebarCampaigns.length ? 'Campaigns' : 'Open lobby'}</span>
                        </Link>
                        {sidebarCampaigns.map(c => {
                            const isLive = !!c.live && c.live.onlineCount > 0;
                            return (
                                <Link key={c.id} to={isLive ? `/play/${c.live!.sessionId}` : `/campaigns/${c.id}`} className="app-sidebar-campaign-item app-sidebar-label"
                                    aria-current={campaignMatch?.id === c.id ? 'page' : undefined}
                                    title={isLive ? `Join live table: ${c.name} (${c.live!.onlineCount} playing)` : `Open ${c.name}`}>
                                    <span className={cx('app-sidebar-campaign-dot', isLive ? 'bg-emerald-400 animate-pulse' : 'bg-sky-400')} aria-hidden="true" />
                                    <span className="truncate flex-1">{c.name}</span>
                                    {isLive && (
                                        <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold leading-none shrink-0">
                                            {c.live!.onlineCount}
                                        </span>
                                    )}
                                </Link>
                            );
                        })}
                    </div>
                )}

                <div className="app-sidebar-footer">
                    <button type="button" className="app-sidebar-item" title="Join on phone" aria-label="Join on phone"
                        onClick={() => { setMenuOpen(false); setInviteOpen(true); }}>
                        <IconQrCode size={17} /><span className="app-sidebar-label">Join on phone</span>
                    </button>
                    <button type="button" className="app-sidebar-item" title="Settings" aria-label="Settings"
                        onClick={() => { setMenuOpen(false); openSettings(); }}>
                        <IconSettings size={17} /><span className="app-sidebar-label">Settings</span>
                    </button>
                    <ConnectionStatus />
                </div>
            </aside>
            {inviteOpen && (
                <LobbyInviteModal
                    onClose={() => setInviteOpen(false)}
                    targetPath="/campaigns"
                    title="Join on phone"
                    description="Scan on a phone connected to the same Wi-Fi to open the lobby and drop into any active table."
                />
            )}
        </>
    );
}

export function AppShell({ children }: { children: ReactNode }) {
    const [menuOpen, setMenuOpen] = useState(false);
    const { path } = useLocation();
    const me = useApp(s => s.me);
    const scroller = useRef<HTMLDivElement>(null);

    useEffect(() => {
        scroller.current?.scrollTo(0, 0);
    }, [path]);

    return (
        <div className="app-shell">
            <AppSidebar menuOpen={menuOpen} setMenuOpen={setMenuOpen} />
            <div className="app-main" inert={menuOpen}>
                <header className="app-mobile-bar">
                    <button type="button" className="app-mobile-launcher" aria-label="Open navigation" title="Open navigation"
                        aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}><IconSidebar size={19} /></button>
                    <Link to="/" className="flex-1 min-w-0 font-display text-base text-gold truncate">AgenticDungeons</Link>
                    {me && (
                        <Link to={`/characters/${me.id}`} title={`${me.name}'s sheet`}
                            className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-xl text-xs text-dim hover:text-ink hover:bg-surface2 transition-colors max-w-36">
                            <Avatar name={me.name} url={me.portraitUrl} size="xs" dead={me.died_at != null} />
                            <span className="truncate">{me.name}</span>
                        </Link>
                    )}
                </header>
                <div ref={scroller} className="app-main-scroll">
                    {children}
                </div>
            </div>
        </div>
    );
}

/** Consistent top heading inside the right-hand workspace panel. */
export function PageHeader({ title, subtitle, back, backLabel, actions }: {
    title: ReactNode;
    subtitle?: ReactNode;
    back?: string;
    backLabel?: string;
    actions?: ReactNode;
}) {
    return (
        <div className="space-y-3">
            {back && (
                <Link to={back} className="inline-flex items-center gap-1 text-xs text-dim hover:text-ink transition-colors -ml-1 px-1 py-0.5 rounded-lg">
                    <IconBack size={14} /><span>{backLabel ?? 'Back'}</span>
                </Link>
            )}
            <div className="flex items-start justify-between gap-4 flex-wrap">
                <div className="min-w-0 flex-1 basis-full sm:basis-64">
                    <h1 className="font-display text-2xl sm:text-3xl text-ink leading-tight">{title}</h1>
                    {subtitle && <p className="text-sm text-dim mt-1">{subtitle}</p>}
                </div>
                {actions && <div className="flex max-w-full flex-wrap items-center gap-2 shrink-0">{actions}</div>}
            </div>
        </div>
    );
}

export function StatusBanner() {
    const status = useApp(s => s.status);
    const error = useApp(s => s.statusError);
    const canConfigure = useProviderConfigAvailable();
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
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex gap-2.5 flex-1 min-w-0">
                    <IconAlert size={18} className="shrink-0 mt-0.5 text-amber-300" />
                    <div>
                        <div className="font-semibold">The Dungeon Master isn't set up yet</div>
                        {canConfigure ? (
                            <p className="text-amber-100/80 mt-0.5">
                                Connect a cloud AI provider or a local server right here, or edit <code className="text-amber-200">.env</code> and restart. You can still build campaigns and characters meanwhile.
                            </p>
                        ) : (
                            <p className="text-amber-100/80 mt-0.5">
                                {status.dm.hint} Put them in <code className="text-amber-200">.env</code> (see <code className="text-amber-200">.env.example</code>) and restart the server. You can still build campaigns and characters.
                            </p>
                        )}
                    </div>
                </div>
                {canConfigure && (
                    <Button
                        tone="amber"
                        size="sm"
                        className="shrink-0 self-start sm:self-center"
                        onClick={() => openProviderWizard()}
                    >
                        <IconSparkle size={14} />
                        Set up DM model
                    </Button>
                )}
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
