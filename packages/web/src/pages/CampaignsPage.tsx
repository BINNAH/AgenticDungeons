/**
 * The campaigns your character can play in, and pre-built adventures to start
 * one from. Your character joins a campaign's party when you start it here,
 * or when you sit down at one of its sessions.
 */
import { useEffect, useState } from 'react';
import { IconChevronRight, IconPlus, IconSettings, IconTrash } from '../components/icons';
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

function NewCampaignDialog({ currentCampaign, onClose }: { currentCampaign?: CampaignListItem; onClose: () => void }) {
    const [name, setName] = useState('');
    const [setting, setSetting] = useState('');
    const [busy, setBusy] = useState(false);
    const create = async () => {
        setBusy(true);
        const campaign = await attempt(() => api.createCampaign({ name: name.trim(), setting: setting.trim() || undefined,
            characterId: useApp.getState().me?.id, leaveCampaignId: currentCampaign?.id }));
        if (campaign) {
            void useApp.getState().loadCampaigns();
            navigate(`/campaigns/${campaign.id}`);
        }
        setBusy(false);
    };
    return (
        <Modal title="New campaign" onClose={onClose}
            footer={<><Button tone="ghost" onClick={onClose}>Cancel</Button><Button tone="red" disabled={!name.trim()} busy={busy} onClick={create}>{currentCampaign ? 'Leave and start new' : 'Create campaign'}</Button></>}>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (name.trim()) void create(); }}>
                {currentCampaign && <p className="rounded-xl border border-amber-400/25 bg-amber-500/10 p-3 text-sm text-amber-100">
                    Your character will leave <b>{currentCampaign.name}</b> to start this adventure. That campaign and its conversation stay saved for the other players and for later.
                </p>}
                <p className="text-xs text-dim">Your starting party recovers fully. Each character can belong to one campaign at a time.</p>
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
    return (
        <div className="group px-4 py-3.5 rounded-2xl bg-surface hover:bg-surface2 border border-line transition-colors">
            <div className="flex items-start gap-3">
                <Link to={`/campaigns/${c.id}`} className="flex-1 min-w-0" aria-label={`${mine ? 'Continue' : 'Open'} ${c.name}`}>
                    <div className="flex items-center gap-2">
                        <h3 className="font-display text-base text-ink truncate">{c.name}</h3>
                        {mine && <Badge tone="blue" className="shrink-0">Current campaign</Badge>}
                    </div>
                    {c.setting && <p className="text-xs text-dim mt-0.5 line-clamp-2">{c.setting}</p>}
                    <div className="flex items-center gap-2 mt-2.5">
                        {c.characters.length > 0 && (
                            <span className="flex -space-x-1.5">
                                {c.characters.slice(0, 5).map(ch => <Avatar key={ch.id} name={ch.name} url={ch.portraitUrl} size="sm" className="border-2 border-surface!" />)}
                            </span>
                        )}
                        <span className="text-[11px] text-dim">{c.characters.length ? `${c.characters.length} in the party · ` : ''}{formatDate(c.updated_at)}</span>
                    </div>
                    <div className="mt-3 text-xs text-sky-300 inline-flex items-center gap-1">{mine ? 'Continue adventure' : 'Open campaign'}<IconChevronRight size={13} /></div>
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
    const [starting, setStarting] = useState<string | null>(null);
    const me = useApp(s => s.me);
    const { query } = useLocation();
    const currentCampaign = campaigns?.find(c => c.characters.some(ch => ch.id === me?.id));
    const otherCampaigns = campaigns?.filter(c => c.id !== currentCampaign?.id);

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
        if (currentCampaign && !await confirmDialog(<>Leave <b>{currentCampaign.name}</b> and start <b>{t.name}</b>? Your previous campaign and its conversation stay saved.</>, { confirmLabel: 'Leave and start new' })) return;
        setStarting(t.id);
        const campaign = await attempt(() => api.createFromTemplate(t.id, me?.id, currentCampaign?.id));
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
                title={currentCampaign ? 'Your campaign' : 'Choose a campaign'}
                subtitle={me ? `Playing as ${me.name}. ${currentCampaign ? 'Pick up where you left off, or start a new adventure.' : 'Join an adventure or create your own.'}` : 'Your worlds and ongoing adventures.'}
                actions={
                    <Button tone="red" disabled={campaigns === null || !!campaignsError} onClick={() => setNewCampaign(true)}>
                        <IconPlus size={15} /> New campaign
                    </Button>
                }
            />

            <StatusBanner />

            {campaignsError && (
                <p className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{campaignsError}</p>
            )}

            {currentCampaign && (
                <section>
                    <SectionTitle>Current adventure</SectionTitle>
                    <CampaignCard c={currentCampaign} meId={me?.id} onDelete={() => deleteCampaign(currentCampaign)} />
                    <p className="mt-2 text-xs text-dim">One campaign at a time. Starting a new adventure leaves this party and keeps its story saved.</p>
                </section>
            )}

            {(!currentCampaign || !!otherCampaigns?.length) && <section>
                <SectionTitle>{currentCampaign ? 'Other saved campaigns' : 'Saved campaigns'}</SectionTitle>
                {campaigns === null ? <div className="py-10 flex justify-center text-dim"><Spinner /></div>
                    : campaigns.length === 0 ? (
                        <button type="button" onClick={() => setNewCampaign(true)}
                            className="w-full px-4 py-8 rounded-2xl border-2 border-dashed border-line hover:border-red-400/50 hover:bg-red-400/5 text-dim hover:text-red-300 transition-all text-sm">
                            Start your first campaign, or pick an adventure below.
                        </button>
                    ) : (
                        <div className="space-y-2.5">{otherCampaigns?.map(c => <CampaignCard key={c.id} c={c} meId={me?.id} onDelete={() => deleteCampaign(c)} />)}</div>
                    )}
            </section>}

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
            {newCampaign && campaigns !== null && !campaignsError && <NewCampaignDialog currentCampaign={currentCampaign} onClose={() => setNewCampaign(false)} />}
        </main>
    );
}
