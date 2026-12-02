/**
 * The campaigns your character can play in, and pre-built adventures to start
 * one from. Your character joins a campaign's party when you start it here,
 * or when you sit down at one of its sessions.
 */
import { useEffect, useState } from 'react';
import { IconChevronRight, IconPlus, IconTrash } from '../components/icons';
import { AppHeader, StatusBanner } from '../components/shell';
import { RestartServerButton } from '../components/ServerControl';
import { Avatar, Badge, Button, confirmDialog, Field, formatDate, IconButton, inputClass, Modal, SectionTitle, Spinner, cx } from '../components/ui';
import { api } from '../lib/api';
import type { CampaignListItem, CampaignTemplate } from '../lib/types';
import { Link, navigate } from '../router';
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
        const campaign = await attempt(() => api.createCampaign({ name: name.trim(), setting: setting.trim() || undefined, characterId: useApp.getState().me?.id }));
        if (campaign) navigate(`/campaigns/${campaign.id}`);
        setBusy(false);
    };
    return (
        <Modal title="New campaign" onClose={onClose}
            footer={<><Button tone="ghost" onClick={onClose}>Cancel</Button><Button tone="red" disabled={!name.trim()} busy={busy} onClick={create}>Create</Button></>}>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (name.trim()) void create(); }}>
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
        <Link to={`/campaigns/${c.id}`} className="group block px-4 py-3.5 rounded-2xl bg-surface hover:bg-surface2 border border-line transition-colors">
            <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                        <h3 className="font-display text-base text-ink truncate">{c.name}</h3>
                        {mine && <Badge tone="blue" className="shrink-0">In the party</Badge>}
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
                </div>
                <IconButton label={`Delete ${c.name}`} className="opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-red-300!"
                    onClick={e => { e.preventDefault(); e.stopPropagation(); onDelete(); }}>
                    <IconTrash size={15} />
                </IconButton>
            </div>
        </Link>
    );
}

export function CampaignsPage() {
    const [campaigns, setCampaigns] = useState<CampaignListItem[] | null>(null);
    const [templates, setTemplates] = useState<CampaignTemplate[]>([]);
    const [newCampaign, setNewCampaign] = useState(false);
    const [starting, setStarting] = useState<string | null>(null);
    const toast = useApp(s => s.toast);
    const me = useApp(s => s.me);

    const load = () => {
        api.campaigns().then(setCampaigns).catch(err => { setCampaigns([]); toast(err.message, 'error'); });
    };
    useEffect(() => {
        load();
        api.templates().then(setTemplates).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const startTemplate = async (t: CampaignTemplate) => {
        setStarting(t.id);
        const campaign = await attempt(() => api.createFromTemplate(t.id, me?.id));
        if (campaign) navigate(`/campaigns/${campaign.id}`);
        setStarting(null);
    };

    const deleteCampaign = async (c: CampaignListItem) => {
        if (!await confirmDialog(<>Delete <b>{c.name}</b> and all its sessions? Characters stay in your library.</>, { confirmLabel: 'Delete', danger: true })) return;
        if (await attempt(() => api.deleteCampaign(c.id))) load();
    };
    const currentCampaign = campaigns?.find(c => c.characters.some(ch => ch.id === me?.id));

    return (
        <div className="flex-1">
            <AppHeader title="Campaigns" />
            <main className="max-w-2xl mx-auto px-4 py-6 space-y-6">
                <RestartServerButton labelClassName="inline" className="w-full min-h-11 border-line! bg-surface! text-ink! hover:bg-surface2!" />
                <StatusBanner />
                {currentCampaign && (
                    <p className="text-xs text-dim">{me?.name} is adventuring in <Link className="text-sky-300 underline" to={`/campaigns/${currentCampaign.id}`}>{currentCampaign.name}</Link>. Leave that party before starting or joining another campaign.</p>
                )}
                <section>
                    <SectionTitle action={<Button size="sm" tone="red" onClick={() => setNewCampaign(true)}><IconPlus size={14} /> New</Button>}>
                        {me ? `Where will ${me.name} adventure?` : 'Campaigns'}
                    </SectionTitle>
                    {campaigns === null ? <div className="py-8 flex justify-center text-dim"><Spinner /></div>
                        : campaigns.length === 0 ? (
                            <button type="button" onClick={() => setNewCampaign(true)}
                                className="w-full px-4 py-6 rounded-2xl border-2 border-dashed border-line hover:border-red-400/50 hover:bg-red-400/5 text-dim hover:text-red-300 transition-all text-sm">
                                Start your first campaign, or pick an adventure below.
                            </button>
                        ) : (
                            <div className="space-y-2">{campaigns.map(c => <CampaignCard key={c.id} c={c} meId={me?.id} onDelete={() => deleteCampaign(c)} />)}</div>
                        )}
                </section>

                {templates.length > 0 && (
                    <section>
                        <SectionTitle>Ready-made adventures</SectionTitle>
                        <div className="space-y-2">
                            {templates.map(t => (
                                <button key={t.id} type="button" onClick={() => startTemplate(t)} disabled={!!starting}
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
            </main>
            {newCampaign && <NewCampaignDialog onClose={() => setNewCampaign(false)} />}
        </div>
    );
}
