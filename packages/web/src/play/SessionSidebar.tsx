import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { IconBack, IconChat, IconMusic, IconMute, IconSettings, IconSidebar, IconSword, IconUsers, IconVolume, IconX } from '../components/icons';
import { RestartServerButton } from '../components/ServerControl';
import { cx } from '../components/ui';
import { navigate } from '../router';
import { useApp } from '../store/app';
import { browserPlayer, usePlay } from '../store/play';
import { useSettings } from '../store/settings';

export type SessionView = 'combat' | 'chat';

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

export function SessionSidebar({ view, battleAvailable, battleStatus, contentId, menuOpen, setMenuOpen, onView, onOpenTable, onOpenSettings }: {
    view: SessionView; battleAvailable: boolean; battleStatus?: string; contentId: string;
    menuOpen: boolean; setMenuOpen: (open: boolean) => void; onView: (view: SessionView) => void;
    onOpenTable?: () => void; onOpenSettings?: () => void;
}) {
    const title = usePlay(s => s.sessionTitle);
    const campaignName = usePlay(s => s.campaignName);
    const campaignId = usePlay(s => s.campaignId);
    const ttsEnabled = usePlay(s => s.ttsEnabled);
    const ttsServer = useApp(s => s.status?.tts.enabled);
    const { voice, sfx, sidebarCollapsed, combatChat, set } = useSettings();
    const id = useId();
    const sidebar = useRef<HTMLElement>(null);
    const launcher = useRef<HTMLButtonElement>(null);
    const tabs = useRef<Partial<Record<SessionView, HTMLButtonElement | null>>>({});
    const session = campaignName && title.startsWith(campaignName) ? title.slice(campaignName.length).replace(/^\s*[\u2014\u2013-]\s*/, '') : title;
    const choose = (next: SessionView) => { onView(next); setMenuOpen(false); };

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
                <span className="session-sidebar-label session-sidebar-brand">AgenticDungeons</span>
                <button type="button" className="session-sidebar-collapse" title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!sidebarCollapsed}
                    onClick={() => set({ sidebarCollapsed: !sidebarCollapsed })}><IconSidebar size={18} /></button>
                <button type="button" className="session-sidebar-close" aria-label="Close session menu" onClick={() => setMenuOpen(false)}><IconX size={18} /></button>
            </div>
            <div className="session-sidebar-campaign session-sidebar-label">
                <div title={campaignName || title}>{campaignName || title || 'Session'}</div>
                {campaignName && session && <span title={session}>{session}</span>}
            </div>
            <SidebarButton label="Back to the campaign" icon={<IconBack size={17} />} onClick={() => navigate(campaignId ? `/campaigns/${campaignId}` : '/campaigns')}>Back to campaign</SidebarButton>
            <div className="session-sidebar-navigation">
                <div role="tablist" aria-label="Session view" aria-orientation="vertical">
                    {(['combat', 'chat'] as const).filter(tab => tab !== 'combat' || battleAvailable).map(tab =>
                        <button key={tab} ref={node => { tabs.current[tab] = node; }} type="button" role="tab"
                            className="session-sidebar-button" id={`${contentId}-${tab}-tab`} aria-selected={view === tab} aria-controls={contentId}
                            aria-label={tab === 'combat' ? 'Combat' : 'Chat'} title={tab === 'combat' ? battleStatus ?? 'Combat' : 'Chat'}
                            tabIndex={view === tab ? 0 : -1} onClick={() => choose(tab)} onKeyDown={event => {
                                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                                event.preventDefault();
                                const next = !battleAvailable || event.key === 'End' ? 'chat' : event.key === 'Home' ? 'combat' : tab === 'combat' ? 'chat' : 'combat';
                                onView(next); tabs.current[next]?.focus();
                            }}>
                            {tab === 'combat' ? <IconSword size={18} /> : <IconChat size={18} />}
                            <span className="session-sidebar-label">{tab === 'combat' ? 'Combat' : 'Chat'}
                                {tab === 'combat' && battleStatus && <small>{battleStatus}</small>}
                            </span>
                        </button>)}
                </div>
                <SidebarButton label="Open table details" icon={<IconUsers size={18} />} disabled={!onOpenTable}
                    onClick={() => { setMenuOpen(false); onOpenTable?.(); }}>Table</SidebarButton>
                {view === 'combat' && <SidebarButton label={combatChat ? 'Hide combat chat log' : 'Show combat chat log'} icon={<IconChat size={15} />}
                    aria-expanded={combatChat} aria-controls={`${contentId}-chat`} onClick={() => set({ combatChat: !combatChat })}>
                    {combatChat ? 'Hide chat log' : 'Show chat log'}
                </SidebarButton>}
            </div>
            <div className="session-sidebar-footer">
                {ttsServer && ttsEnabled && <SidebarButton label={voice ? 'Mute the DM voice' : 'Hear the DM voice'}
                    icon={voice ? <IconVolume size={17} /> : <IconMute size={17} />} aria-pressed={voice}
                    onClick={() => { set({ voice: !voice }); if (!voice) browserPlayer.unlock(); }}>DM voice <small>{voice ? 'On' : 'Off'}</small></SidebarButton>}
                <SidebarButton label={sfx ? 'Mute sound effects' : 'Turn sound effects on'} icon={<IconMusic size={17} />} aria-pressed={sfx}
                    onClick={() => set({ sfx: !sfx })}>Sound effects <small>{sfx ? 'On' : 'Off'}</small></SidebarButton>
                <SidebarButton label="Settings on this device" icon={<IconSettings size={17} />} disabled={!onOpenSettings}
                    onClick={() => { setMenuOpen(false); onOpenSettings?.(); }}>Settings</SidebarButton>
                <RestartServerButton className="session-sidebar-button" labelClassName="session-sidebar-label" onOpen={() => setMenuOpen(false)} />
                <SessionStatus />
            </div>
        </aside>
    </>;
}
