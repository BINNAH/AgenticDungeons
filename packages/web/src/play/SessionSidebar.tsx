import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { IconDoor, IconSettings, IconSidebar, IconX } from '../components/icons';
import { openSettings } from '../components/SettingsModal';
import { Avatar, cx } from '../components/ui';
import { Link, navigate } from '../router';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';
import { useSettings } from '../store/settings';

function SidebarButton({ label, icon, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: ReactNode }) {
    return <button type="button" className="session-sidebar-button" title={label} aria-label={label} {...props}>
        {icon}<span className="session-sidebar-label">{children ?? label}</span>
    </button>;
}

function SessionStatus() {
    const connection = useApp(s => s.connection);
    const seated = usePlay(s => s.seated);
    const context = usePlay(s => s.context);
    const ok = connection === 'open' && seated;
    const label = ok ? 'Connected' : 'Reconnecting…';
    const memory = context?.tokens && context.window ? {
        pct: Math.min(100, Math.round(context.tokens / context.window * 100)),
        hint: `The DM's memory: ${context.tokens.toLocaleString()} of ${context.window.toLocaleString()} tokens. Older turns get summarized when it fills up.`,
    } : null;
    return <div className="session-sidebar-status">
        <div className="session-connection" role="status" aria-label={label} title={label}>
            <span className={cx('w-2 h-2 rounded-full shrink-0', ok ? 'bg-emerald-400' : connection === 'closed' ? 'bg-red-400 animate-pulse' : 'bg-amber-400 animate-pulse')} />
            <span className="session-sidebar-label">{label}</span>
        </div>
        {memory && <div className="session-context session-sidebar-label" title={memory.hint}>
            <span>DM memory</span><span>{memory.pct}%</span>
            <div><span className={memory.pct > 80 ? 'bg-amber-400' : 'bg-sky-400/70'} style={{ width: `${memory.pct}%` }} /></div>
        </div>}
    </div>;
}

export interface SessionPanelItem {
    id: string;
    label: string;
    icon: ReactNode;
    active: boolean;
    controlsId?: string;
    ariaLabel: string;
    onSelect: (launcher: HTMLButtonElement) => void;
}

export function SessionSidebar({ menuOpen, setMenuOpen, onOpenSettings, panelItems }: {
    menuOpen: boolean; setMenuOpen: (open: boolean) => void;
    onOpenSettings?: () => void;
    panelItems?: SessionPanelItem[];
}) {
    const title = usePlay(s => s.sessionTitle);
    const campaignName = usePlay(s => s.campaignName);
    const campaignId = usePlay(s => s.campaignId);
    const me = useApp(s => s.me);
    const characterPanel = panelItems?.find(item => item.id === 'character');
    const { sidebarCollapsed, set } = useSettings();
    const id = useId();
    const sidebar = useRef<HTMLElement>(null);
    const launcher = useRef<HTMLButtonElement>(null);

    // Close the phone menu at the desktop breakpoint; the rail is now visible.
    useEffect(() => {
        const media = window.matchMedia('(max-width: 640px)');
        const update = () => { if (!media.matches) setMenuOpen(false); };
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, [setMenuOpen]);
    useEffect(() => {
        if (!menuOpen) return;
        const panel = sidebar.current;
        panel?.querySelector<HTMLButtonElement>('.session-sidebar-close')?.focus();
        const keydown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); setMenuOpen(false); }
            if (event.key !== 'Tab' || !panel) return;
            const controls = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]')].filter(el => el.getClientRects().length > 0 && el.tabIndex >= 0);
            const first = controls[0], last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        };
        panel?.addEventListener('keydown', keydown);
        return () => {
            panel?.removeEventListener('keydown', keydown);
            if (launcher.current?.getClientRects().length) launcher.current.focus();
            else panel?.querySelector<HTMLButtonElement>('.session-sidebar-collapse')?.focus();
        };
    }, [menuOpen, setMenuOpen]);

    return <>
        <button ref={launcher} type="button" className="session-menu-launcher" aria-label="Open session menu" title="Open session menu"
            aria-controls={id} aria-expanded={menuOpen} hidden={menuOpen} onClick={() => setMenuOpen(true)}><IconSidebar size={19} /></button>
        {menuOpen && <button type="button" className="session-sidebar-backdrop" aria-label="Close session menu" tabIndex={-1} onClick={() => setMenuOpen(false)} />}
        <aside ref={sidebar} id={id} className={cx('session-sidebar', sidebarCollapsed && 'is-collapsed', menuOpen && 'is-open')}
            aria-label="Session menu" role={menuOpen ? 'dialog' : undefined} aria-modal={menuOpen ? true : undefined}>
            <div className="session-sidebar-top">
                <Link to="/" className="session-sidebar-label session-sidebar-brand">AgenticDungeons</Link>
                <button type="button" className="session-sidebar-collapse" title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!sidebarCollapsed}
                    onClick={() => set({ sidebarCollapsed: !sidebarCollapsed })}><IconSidebar size={18} /></button>
                <button type="button" className="session-sidebar-close" aria-label="Close session menu" onClick={() => setMenuOpen(false)}><IconX size={18} /></button>
            </div>
            <div className="session-sidebar-campaign">
                <h2 className="session-sidebar-label" title={campaignName || title}>{campaignName || title || 'Adventure'}</h2>
                <Link to="/" className="session-sidebar-exit" title="Exit to characters" aria-label="Exit to characters"><IconDoor size={16} /></Link>
            </div>
            {me && <div className="session-sidebar-identity">
                <div className="session-sidebar-label session-sidebar-eyebrow">Playing as</div>
                <button type="button" className="session-sidebar-hero" title={`${me.name} — Character sheet`}
                    aria-label={`${me.name}'s character sheet`}
                    aria-expanded={characterPanel ? characterPanel.active : undefined}
                    aria-controls={characterPanel?.active ? characterPanel.controlsId : undefined}
                    onClick={event => {
                        setMenuOpen(false);
                        if (characterPanel) characterPanel.onSelect(event.currentTarget);
                        else navigate(`/characters/${me.id}`);
                    }}>
                    <Avatar name={me.name} url={me.portraitUrl} size="sm" dead={me.died_at != null} />
                    <span className="session-sidebar-label min-w-0 flex-1">
                        <span className="block text-xs font-medium text-ink truncate">{me.name}</span>
                        <span className="block text-[10px] text-dim truncate">{[me.class, `Lv ${me.level}`].filter(Boolean).join(' · ')}</span>
                    </span>
                </button>
            </div>}
            <SidebarButton label="Manage campaign" icon={<IconSettings size={17} />} onClick={() => navigate(campaignId ? `/campaigns/${campaignId}?manage=1` : '/campaigns')} />
            {panelItems && panelItems.length > 0 && (
                <nav className="session-sidebar-panels" aria-label="Session views">
                    {panelItems.map(item => (
                        <SidebarButton key={item.id} label={item.ariaLabel} icon={item.icon}
                            aria-controls={item.active ? item.controlsId : undefined} aria-expanded={item.active}
                            onClick={event => item.onSelect(event.currentTarget)}>
                            {item.label}
                        </SidebarButton>
                    ))}
                </nav>
            )}
            <div className="session-sidebar-footer">
                <SidebarButton label="Settings" icon={<IconSettings size={17} />}
                    onClick={() => { setMenuOpen(false); (onOpenSettings ?? (() => openSettings()))(); }}>Settings</SidebarButton>
                <SessionStatus />
            </div>
        </aside>
    </>;
}
