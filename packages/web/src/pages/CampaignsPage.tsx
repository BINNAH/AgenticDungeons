/**
 * Open lobby & campaigns: see live active tables right now, resume your
 * adventures, drop into any open campaign with any hero, or start a new one.
 */
import { useEffect, useState } from 'react';
import { IconChevronRight, IconPlay, IconPlus, IconQrCode, IconSettings, IconTrash } from '../components/icons';
import { LobbyInviteModal } from '../components/InviteModal';
import { PageHeader, StatusBanner } from '../components/shell';
import { Avatar, Badge, Button, confirmDialog, Field, formatDate, IconButton, inputClass, Modal, SectionTitle, Spinner, cx } from '../components/ui';
import { api } from '../lib/api';
import type { CampaignListItem, CampaignTemplate } from '../lib/types';
import { Link, navigate, useLocation } from '../router';
import { attempt, useApp } from '../store/app';

const IDEAS = [
    { name: 'Dark Fantasy Adventure', setting: 'A grim, low-magic world where danger lurks in every shadow.' },
    { name: 'Tavern One-Shot', setting: 'A lighthearted evening at The Rusty Tankard. Anything can happen.' },
    { name: 'Dungeon Crawl', setting: 'A classic delve into ancient ruins full of traps, monsters, and treasure.' },
    { name: 'Political Intrigue', setting: 'A city of noble houses, secret alliances, and deadly ambition.' },
];

function NewCampaignDialog({ onClose }: { onClose: () => void }) {
    const [name, setName] = useState('');
    const [setting, setSetting] = useState('');
    const [busy, setBusy] = useState(false);
    const create = async () => {
        setBusy(true);
        const campaign = await attempt(() => api.createCampaign({
            name: name.trim(),
            setting: setting.trim() || undefined,
            characterId: useApp.getState().me?.id,
        }));
        if (campaign) {
            void useApp.getState().loadCampaigns();
            navigate(`/campaigns/${campaign.id}`);
        }
        setBusy(false);
    };
    return (
        <Modal title="New campaign" onClose={onClose}
            footer={<><Button tone="ghost" onClick={onClose}>Cancel</Button><Button tone="red" disabled={!name.trim()} busy={busy} onClick={create}>Create campaign</Button></>}>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (name.trim()) void create(); }}>
                <p className="text-xs text-dim">Your hero joins the starting party and recovers fully. Characters can join any open campaign anytime.</p>
                <Field label="Name"><input className={inputClass} value={name} onChange={e => setName(e.target.value)} placeholder="The Sunken Crown" autoFocus /></Field>
                <Field label="Setting" hint="The world and tone. The DM builds the story from this.">
                    <textarea className={cx(inputClass, 'resize-none')} rows={3} value={setting} onChange={e => setSetting(e.target.value)} placeholder="A dark fantasy world where magic is rare and dangerous…" />
                </Field>
                <div>
                    <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Ideas</div>
                    <div className="space-y-1">
                        {IDEAS.map(t => (
                            <button key={t.name} type="button" onClick={() => { setName(t.name); setSetting(t.setting); }}
                                className="w-full text-left px-3 py-2 rounded-lg text-xs text-dim hover:bg-surface2 hover:text-ink transition-colors">
                                <span className="font-medium text-ink/90">{t.name}</span> · {t.setting}
                            </button>
                        ))}
                    </div>
                </div>
            </form>
        </Modal>
    );
}

function CampaignCard({ c, meId, onDelete }: { c: CampaignListItem; meId?: string; onDelete: () => void }) {
    const mine = c.characters.some(ch => ch.id === meId);
    const live = c.live && c.live.onlineCount > 0 ? c.live : null;
    const liveNames = live?.players.map(p => p.name).filter(Boolean) ?? [];
    const targetTo = live ? `/play/${live.sessionId}` : `/campaigns/${c.id}`;
    return (
        <div className={cx(
            'group px-4 py-3.5 rounded-2xl border transition-colors',
            live
                ? 'bg-emerald-500/[0.06] hover:bg-emerald-500/[0.1] border-emerald-500/35'
                : 'bg-surface hover:bg-surface2 border-line',
        )}>
            <div className="flex items-start gap-3">
                <Link to={targetTo} className="flex-1 min-w-0" aria-label={`${live ? 'Join live table' : mine ? 'Continue' : 'Join'} ${c.name}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-display text-base text-ink truncate">{c.name}</h3>
                        {live && (
                            <Badge tone="green" className="shrink-0">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                                Live · {live.onlineCount} playing
                            </Badge>
                        )}
                        {mine && <Badge tone="blue" className="shrink-0">In party</Badge>}
                    </div>
                    {live && liveNames.length > 0 && (
                        <p className="text-xs text-emerald-200/90 mt-1 truncate">
                            At the table: {liveNames.join(', ')}
                        </p>
                    )}
                    {c.setting && <p className="text-xs text-dim mt-0.5 line-clamp-2">{c.setting}</p>}
                    <div className="flex items-center gap-2 mt-2.5">
                        {c.characters.length > 0 && (
                            <span className="flex -space-x-1.5">
                                {c.characters.slice(0, 5).map(ch => <Avatar key={ch.id} name={ch.name} url={ch.portraitUrl} size="sm" className="border-2 border-surface!" />)}
                            </span>
                        )}
                        <span className="text-[11px] text-dim">{c.characters.length ? `${c.characters.length} in the party · ` : ''}{formatDate(c.updated_at)}</span>
                    </div>
                    <div className={cx('mt-3 text-xs inline-flex items-center gap-1 font-medium', live ? 'text-emerald-300' : 'text-sky-300')}>
                        {live ? <><IconPlay size={12} /> Join live table</> : mine ? 'Continue adventure' : 'Join campaign'}
                        <IconChevronRight size={13} />
                    </div>
                </Link>
                <IconButton label={`Manage ${c.name}`} onClick={() => navigate(`/campaigns/${c.id}?manage=1`)}><IconSettings size={15} /></IconButton>
                <IconButton label={`Delete ${c.name}`} className="opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-red-300!"
                    onClick={onDelete}>
                    <IconTrash size={15} />
                </IconButton>
            </div>
        </div>
    );
}

export function CampaignsPage() {
    const campaigns = useApp(s => s.campaigns);
    const campaignsError = useApp(s => s.campaignsError);
    const loadCampaigns = useApp(s => s.loadCampaigns);
    const [templates, setTemplates] = useState<CampaignTemplate[]>([]);
    const [newCampaign, setNewCampaign] = useState(false);
    const [inviting, setInviting] = useState(false);
    const [starting, setStarting] = useState<string | null>(null);
    const me = useApp(s => s.me);
    const { query } = useLocation();

    const liveCampaigns = campaigns?.filter(c => c.live && c.live.onlineCount > 0) ?? [];
    const liveIds = new Set(liveCampaigns.map(c => c.id));
    const myCampaigns = campaigns?.filter(c => !liveIds.has(c.id) && c.characters.some(ch => ch.id === me?.id)) ?? [];
    const openCampaigns = campaigns?.filter(c => !liveIds.has(c.id) && !c.characters.some(ch => ch.id === me?.id)) ?? [];

    useEffect(() => {
        void loadCampaigns();
        api.templates().then(setTemplates).catch(() => {});
    }, [loadCampaigns]);

    useEffect(() => {
        if (query.get('new') !== '1') return;
        setNewCampaign(true);
        navigate('/campaigns', { replace: true });
    }, [query]);

    const startTemplate = async (t: CampaignTemplate) => {
        setStarting(t.id);
        const campaign = await attempt(() => api.createFromTemplate(t.id, me?.id));
        if (campaign) {
            void loadCampaigns();
            navigate(`/campaigns/${campaign.id}`);
        }
        setStarting(null);
    };

    const deleteCampaign = async (c: CampaignListItem) => {
        if (!await confirmDialog(<>Delete <b>{c.name}</b> and its conversation history? Characters stay in your library.</>, { confirmLabel: 'Delete', danger: true })) return;
        if (await attempt(() => api.deleteCampaign(c.id))) void loadCampaigns();
    };

    return (
        <main className="max-w-3xl mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-7">
            <PageHeader
                title="Open lobby"
                subtitle={me ? `Playing as ${me.name}. Jump into any live table, continue a campaign, or start a new adventure.` : 'Open tables and ongoing adventures.'}
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Button tone="neutral" onClick={() => setInviting(true)}>
                            <IconQrCode size={15} /> Join on phone
                        </Button>
                        <Button tone="red" disabled={campaigns === null || !!campaignsError} onClick={() => setNewCampaign(true)}>
                            <IconPlus size={15} /> New campaign
                        </Button>
                    </div>
                }
            />

            <StatusBanner />

            {campaignsError && (
                <p className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{campaignsError}</p>
            )}

            {liveCampaigns.length > 0 && (
                <section aria-label="Live tables">
                    <SectionTitle action={
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                            Drop in anytime
                        </span>
                    }>
                        Live tables
                    </SectionTitle>
                    <div className="space-y-2.5">
                        {liveCampaigns.map(c => <CampaignCard key={c.id} c={c} meId={me?.id} onDelete={() => deleteCampaign(c)} />)}
                    </div>
                </section>
            )}

            {myCampaigns.length > 0 && (
                <section>
                    <SectionTitle>Your campaigns</SectionTitle>
                    <div className="space-y-2.5">
                        {myCampaigns.map(c => <CampaignCard key={c.id} c={c} meId={me?.id} onDelete={() => deleteCampaign(c)} />)}
                    </div>
                </section>
            )}

            {(campaigns === null || campaigns.length === 0 || openCampaigns.length > 0) && (
                <section>
                    <SectionTitle>{myCampaigns.length > 0 || liveCampaigns.length > 0 ? 'Other open campaigns' : 'Open campaigns'}</SectionTitle>
                    {campaigns === null ? <div className="py-10 flex justify-center text-dim"><Spinner /></div>
                        : campaigns.length === 0 ? (
                            <button type="button" onClick={() => setNewCampaign(true)}
                                className="w-full px-4 py-8 rounded-2xl border-2 border-dashed border-line hover:border-red-400/50 hover:bg-red-400/5 text-dim hover:text-red-300 transition-all text-sm">
                                Start your first campaign, or pick an adventure below.
                            </button>
                        ) : (
                            <div className="space-y-2.5">{openCampaigns.map(c => <CampaignCard key={c.id} c={c} meId={me?.id} onDelete={() => deleteCampaign(c)} />)}</div>
                        )}
                </section>
            )}

            {templates.length > 0 && (
                <section>
                    <SectionTitle>Ready-made adventures</SectionTitle>
                    <div className="space-y-2.5">
                        {templates.map(t => (
                            <button key={t.id} type="button" onClick={() => startTemplate(t)} disabled={!!starting || campaigns === null || !!campaignsError}
                                className="group w-full text-left px-4 py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/10 to-transparent border border-emerald-500/20 hover:border-emerald-400/40 transition-colors disabled:opacity-60">
                                <div className="flex items-start gap-3">
                                    <span className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-lg shrink-0">⚔️</span>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="font-display text-base text-emerald-200">{t.name}</span>
                                            <Badge tone="green">Lv {t.level_range[0]}–{t.level_range[1]}</Badge>
                                            {t.recommended_players && <Badge>{t.recommended_players} players</Badge>}
                                        </div>
                                        <p className="text-xs text-dim mt-1 leading-relaxed">{t.description}</p>
                                    </div>
                                    {starting === t.id ? <Spinner className="text-emerald-300 mt-1" /> : <IconChevronRight className="text-emerald-400/50 group-hover:text-emerald-300 mt-1 shrink-0" />}
                                </div>
                            </button>
                        ))}
                    </div>
                </section>
            )}
            {newCampaign && campaigns !== null && !campaignsError && <NewCampaignDialog onClose={() => setNewCampaign(false)} />}
            {inviting && (
                <LobbyInviteModal
                    onClose={() => setInviting(false)}
                    targetPath="/campaigns"
                    title="Join on phone"
                    description="Scan on a phone connected to the same Wi-Fi to open the lobby and drop into any active table."
                />
            )}
        </main>
    );
}
