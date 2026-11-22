/**
 * Home: your campaigns (and pre-built adventures to start one from) and
 * your character library.
 */
import { useEffect, useState } from 'react';
import { IconChevronRight, IconPlus, IconTrash } from '../components/icons';
import { AppHeader, StatusBanner } from '../components/shell';
import { Avatar, Badge, Button, confirmDialog, Field, formatDate, IconButton, inputClass, Modal, SectionTitle, Spinner, cx } from '../components/ui';
import { api } from '../lib/api';
import type { CampaignListItem, CampaignTemplate, CharacterView } from '../lib/types';
import { Link, navigate } from '../router';
import { attempt, useApp } from '../store/app';

const IDEAS = [
    { name: 'Dark Fantasy Adventure', setting: 'A grim, low-magic world where danger lurks in every shadow.' },
    { name: 'Tavern One-Shot', setting: 'A lighthearted evening at The Rusty Tankard. Anything can happen.' },
    { name: 'Dungeon Crawl', setting: 'A classic delve into ancient ruins full of traps, monsters, and treasure.' },
    { name: 'Political Intrigue', setting: 'A city of noble houses, secret alliances, and deadly ambition.' },
];

export function NewCampaignDialog({ onClose }: { onClose: () => void }) {
    const [name, setName] = useState('');
    const [setting, setSetting] = useState('');
    const [busy, setBusy] = useState(false);
    const create = async () => {
        setBusy(true);
        const campaign = await attempt(() => api.createCampaign({ name: name.trim(), setting: setting.trim() || undefined }));
        setBusy(false);
        if (campaign) navigate(`/campaigns/${campaign.id}`);
    };
    return (
        <Modal title="New campaign" onClose={onClose}
            footer={<><Button tone="ghost" onClick={onClose}>Cancel</Button><Button tone="red" disabled={!name.trim()} busy={busy} onClick={create}>Create</Button></>}>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (name.trim()) void create(); }}>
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

function CampaignCard({ c, onDelete }: { c: CampaignListItem; onDelete: () => void }) {
    return (
        <Link to={`/campaigns/${c.id}`} className="group block px-4 py-3.5 rounded-2xl bg-surface hover:bg-surface2 border border-line transition-colors">
            <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                    <h3 className="font-display text-base text-ink truncate">{c.name}</h3>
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

export function CharacterRow({ c, onDelete, right }: { c: CharacterView; onDelete?: () => void; right?: React.ReactNode }) {
    return (
        <Link to={`/characters/${c.id}`} className="group flex items-center gap-3 px-3.5 py-3 rounded-2xl bg-surface hover:bg-surface2 border border-line transition-colors">
            <Avatar name={c.name} url={c.portraitUrl} size="lg" dead={c.died_at != null} />
            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink truncate">{c.name}</span>
                    <Badge tone="violet">Lv {c.level}</Badge>
                    {c.died_at != null && <Badge tone="red">Dead</Badge>}
                </div>
                <div className="text-xs text-dim mt-0.5 truncate">
                    {[c.race, c.class].filter(Boolean).join(' ')}{c.hp_max != null && ` · HP ${c.hp_max}`}{c.ac != null && ` · AC ${c.ac}`}
                </div>
            </div>
            {right}
            {onDelete && (
                <IconButton label={`Delete ${c.name}`} className="opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-red-300!"
                    onClick={e => { e.preventDefault(); e.stopPropagation(); onDelete(); }}>
                    <IconTrash size={15} />
                </IconButton>
            )}
        </Link>
    );
}

export function HomePage() {
    const [campaigns, setCampaigns] = useState<CampaignListItem[] | null>(null);
    const [characters, setCharacters] = useState<CharacterView[] | null>(null);
    const [templates, setTemplates] = useState<CampaignTemplate[]>([]);
    const [newCampaign, setNewCampaign] = useState(false);
    const [starting, setStarting] = useState<string | null>(null);
    const toast = useApp(s => s.toast);

    const load = () => {
        api.campaigns().then(setCampaigns).catch(err => { setCampaigns([]); toast(err.message, 'error'); });
        api.characters().then(setCharacters).catch(() => setCharacters([]));
    };
    useEffect(() => {
        load();
        api.templates().then(setTemplates).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const startTemplate = async (t: CampaignTemplate) => {
        setStarting(t.id);
        const campaign = await attempt(() => api.createFromTemplate(t.id));
        setStarting(null);
        if (campaign) navigate(`/campaigns/${campaign.id}`);
    };

    const deleteCampaign = async (c: CampaignListItem) => {
        if (!await confirmDialog(<>Delete <b>{c.name}</b> and all its sessions? Characters stay in your library.</>, { confirmLabel: 'Delete', danger: true })) return;
        if (await attempt(() => api.deleteCampaign(c.id))) load();
    };

    const deleteCharacter = async (c: CharacterView) => {
        if (!await confirmDialog(<>Delete <b>{c.name}</b>? They'll leave every party they're in.</>, { confirmLabel: 'Delete', danger: true })) return;
        if (await attempt(() => api.deleteCharacter(c.id))) load();
    };

    return (
        <div className="flex-1">
            <AppHeader />
            <main className="max-w-5xl mx-auto px-4 py-6 space-y-6">
                <StatusBanner />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
                    <section>
                        <SectionTitle action={<Button size="sm" tone="red" onClick={() => setNewCampaign(true)}><IconPlus size={14} /> New</Button>}>Campaigns</SectionTitle>
                        {campaigns === null ? <div className="py-8 flex justify-center text-dim"><Spinner /></div>
                            : campaigns.length === 0 ? (
                                <button type="button" onClick={() => setNewCampaign(true)}
                                    className="w-full px-4 py-6 rounded-2xl border-2 border-dashed border-line hover:border-red-400/50 hover:bg-red-400/5 text-dim hover:text-red-300 transition-all text-sm">
                                    Start your first campaign, or pick an adventure below.
                                </button>
                            ) : (
                                <div className="space-y-2">{campaigns.map(c => <CampaignCard key={c.id} c={c} onDelete={() => deleteCampaign(c)} />)}</div>
                            )}

                        {templates.length > 0 && (
                            <div className="mt-6">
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
                            </div>
                        )}
                    </section>

                    <section>
                        <SectionTitle action={<Button size="sm" tone="violet" onClick={() => navigate('/characters/new')}><IconPlus size={14} /> New</Button>}>Characters</SectionTitle>
                        {characters === null ? <div className="py-8 flex justify-center text-dim"><Spinner /></div>
                            : characters.length === 0 ? (
                                <button type="button" onClick={() => navigate('/characters/new')}
                                    className="w-full px-4 py-6 rounded-2xl border-2 border-dashed border-line hover:border-violet-400/50 hover:bg-violet-400/5 text-dim hover:text-violet-300 transition-all text-sm">
                                    Create your first hero
                                </button>
                            ) : (
                                <div className="space-y-2">{characters.map(c => <CharacterRow key={c.id} c={c} onDelete={() => deleteCharacter(c)} />)}</div>
                            )}
                    </section>
                </div>
            </main>
            {newCampaign && <NewCampaignDialog onClose={() => setNewCampaign(false)} />}
        </div>
    );
}
