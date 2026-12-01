/**
 * One campaign: start or join a session, manage the party (add, remove,
 * AI allies), the narrator voice, and the campaign itself.
 */
import { useCallback, useEffect, useState } from 'react';
import { IconBot, IconEdit, IconPin, IconPlay, IconPlus, IconSettings, IconTrash, IconX } from '../components/icons';
import { AppHeader, StatusBanner } from '../components/shell';
import {
    Avatar, Badge, Button, confirmDialog, cx, Field, formatDate, HpBar, IconButton, inputClass, Modal, SectionTitle, Spinner, Toggle,
} from '../components/ui';
import { api } from '../lib/api';
import type { CampaignDetail, CampaignListItem, CharacterView, PartyMember, SessionSummary, TtsVoice } from '../lib/types';
import { VoiceEditorModal } from '../play/VoiceEditor';
import { Link, navigate } from '../router';
import { attempt, useApp } from '../store/app';

function EditCampaign({ detail, onClose, onSaved }: { detail: CampaignDetail; onClose: () => void; onSaved: () => void }) {
    const c = detail.campaign;
    const [name, setName] = useState(c.name);
    const [setting, setSetting] = useState(c.setting ?? '');
    const [notes, setNotes] = useState(c.dm_notes ?? '');
    const [busy, setBusy] = useState(false);
    const fromTemplate = !!detail.gameState.templateId;
    const save = async () => {
        setBusy(true);
        const ok = await attempt(() => api.updateCampaign(c.id, { name: name.trim(), setting, ...(fromTemplate ? {} : { dm_notes: notes }) }));
        setBusy(false);
        if (ok) { onSaved(); onClose(); }
    };
    return (
        <Modal title="Edit campaign" onClose={onClose} wide
            footer={<><Button tone="ghost" onClick={onClose}>Cancel</Button><Button tone="blue" disabled={!name.trim()} busy={busy} onClick={save}>Save</Button></>}>
            <div className="space-y-4">
                <Field label="Name"><input className={inputClass} value={name} onChange={e => setName(e.target.value)} /></Field>
                <Field label="Setting"><textarea className={cx(inputClass, 'resize-none')} rows={4} value={setting} onChange={e => setSetting(e.target.value)} /></Field>
                {!fromTemplate && (
                    <Field label="DM notes" hint="Secret plans for the DM: villains, twists, what's really going on. Players never see these.">
                        <textarea className={cx(inputClass, 'resize-none')} rows={4} value={notes} onChange={e => setNotes(e.target.value)} />
                    </Field>
                )}
                <p className="text-[11px] text-dim">Changes reach the DM in new sessions; a session that's already running keeps the setup it started with.</p>
            </div>
        </Modal>
    );
}

function AvailableCompanions({ campaignId, party, onAdded }: { campaignId: string; party: PartyMember[]; onAdded: (p: PartyMember[]) => void }) {
    const [library, setLibrary] = useState<CharacterView[] | null>(null);
    const [campaigns, setCampaigns] = useState<CampaignListItem[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [retry, setRetry] = useState(0);
    const [addingId, setAddingId] = useState<string | null>(null);
    useEffect(() => {
        let cancelled = false;
        Promise.all([api.characters(), api.campaigns()]).then(([characters, saved]) => {
            if (cancelled) return;
            setLibrary(characters);
            setCampaigns(saved);
            setError(null);
        }).catch(err => { if (!cancelled) setError(err.message); });
        return () => { cancelled = true; };
    }, [party, retry]);
    const elsewhere = new Map(campaigns.filter(c => c.id !== campaignId).flatMap(c => c.characters.map(ch => [ch.id, c] as const)));
    const inParty = new Set(party.map(c => c.id));
    const available = (library?.filter(c => !inParty.has(c.id) && c.died_at == null) ?? [])
        .sort((a, b) => Number(elsewhere.has(a.id)) - Number(elsewhere.has(b.id)));
    const add = async (characterId: string) => {
        if (addingId) return;
        setAddingId(characterId);
        const members = await attempt(() => api.addToParty(campaignId, characterId));
        if (members) onAdded(members);
        else setRetry(r => r + 1);
        setAddingId(null);
    };
    return (
        <div className="mt-4 pt-3 border-t border-line/60">
            <SectionTitle action={<Button size="sm" tone="ghost" onClick={() => navigate(`/characters/new?campaign=${campaignId}`)}><IconPlus size={14} /> Create character</Button>}>
                Available companions
            </SectionTitle>
            <p className="text-[11px] text-dim mb-2">Click a character to add them as an AI ally. Joining as that character switches them to player control.</p>
            {error ? (
                <div role="alert" className="flex items-center gap-3 py-2 text-xs text-red-300">
                    <span className="flex-1">Couldn't load companions. {error}</span>
                    <Button size="sm" onClick={() => setRetry(r => r + 1)}>Retry</Button>
                </div>
            ) : library === null ? <div role="status" className="py-4 flex items-center justify-center gap-2 text-xs text-dim"><Spinner /> Loading companions…</div>
                : available.length === 0 ? <p className="text-xs text-dim py-3">No other living characters in your library. Create a character to add a companion.</p>
                    : (
                        <div role="region" aria-label="Available companions" tabIndex={0}
                            className="flex gap-2 overflow-x-auto overscroll-x-contain snap-x snap-proximity p-1 -mx-1 pb-3 rounded-xl">
                            {available.map(c => {
                                const otherCampaign = elsewhere.get(c.id);
                                const cardClass = 'w-64 max-w-[85%] shrink-0 snap-start flex items-center gap-3 px-3 py-3 rounded-xl border border-dashed border-line bg-surface/40 text-left';
                                return otherCampaign ? (
                                    <div key={c.id} className={cardClass}>
                                        <Avatar name={c.name} url={c.portraitUrl} size="lg" className="opacity-40" />
                                        <div className="flex-1 min-w-0 text-[11px] text-dim">
                                            <div className="text-sm font-medium truncate">{c.name}</div>
                                            <div className="truncate">In <Link className="text-sky-300 underline" to={`/campaigns/${otherCampaign.id}`}>{otherCampaign.name}</Link></div>
                                            <p className="mt-1">Remove them there to add here.</p>
                                        </div>
                                    </div>
                                ) : (
                                    <button key={c.id} type="button" disabled={addingId !== null} aria-busy={addingId === c.id}
                                        aria-label={`Add ${c.name} to the party as an AI ally`} onClick={() => add(c.id)}
                                        className={cx(cardClass, 'group hover:bg-violet-500/10 hover:border-violet-400/50 focus-visible:bg-violet-500/10 transition-colors disabled:opacity-50 disabled:pointer-events-none')}>
                                        <Avatar name={c.name} url={c.portraitUrl} size="lg" className="opacity-60 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                                        <div className="flex-1 min-w-0">
                                            <div className="text-sm text-ink font-medium truncate">{c.name}</div>
                                            <div className="text-[11px] text-dim truncate">{[c.race, c.class, `Lv ${c.level}`].filter(Boolean).join(' · ')}</div>
                                            <span className="mt-1 inline-flex items-center gap-1 text-[10px] text-violet-300">
                                                {addingId === c.id ? <><Spinner size={12} /> Adding…</> : <><IconPlus size={12} /> Add to party</>}
                                            </span>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}
        </div>
    );
}

function SessionRow({ s, onDelete }: { s: SessionSummary; onDelete: () => void }) {
    return (
        <Link to={`/play/${s.id}`} className="group flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-surface hover:bg-surface2 border border-line transition-colors">
            <span className={cx('w-2 h-2 rounded-full shrink-0', s.online ? 'bg-emerald-400 animate-pulse' : 'bg-raised')} />
            <div className="flex-1 min-w-0">
                <div className="text-sm text-ink truncate">{s.title}</div>
                <div className="text-[11px] text-dim">
                    {s.online ? <span className="text-emerald-300">{s.online} at the table · </span> : null}
                    {s.message_count} messages · {formatDate(s.updated_at)}
                </div>
            </div>
            <IconButton label="Delete session" className="opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-red-300!"
                onClick={e => { e.preventDefault(); e.stopPropagation(); onDelete(); }}>
                <IconTrash size={14} />
            </IconButton>
            <IconPlay size={14} className="text-dim group-hover:text-ink" />
        </Link>
    );
}

function MemberRow({ c, mine, onAlly, onRemove }: { c: PartyMember; mine: boolean; onAlly: (v: boolean) => void; onRemove: () => void }) {
    const hp = c.hp_current ?? c.hp_max ?? 0;
    const max = c.hp_max ?? 0;
    return (
        <div className={cx('flex items-center gap-3 px-3 py-2.5 rounded-xl border', mine ? 'bg-sky-500/[0.07] border-sky-400/30' : 'bg-surface border-line')}>
            <Link to={`/characters/${c.id}`} className="flex items-center gap-3 flex-1 min-w-0">
                <Avatar name={c.name} url={c.portraitUrl} size="lg" dead={c.died_at != null} />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-ink truncate">{c.name}</span>
                        {mine && <Badge tone="blue">You</Badge>}
                        {c.died_at != null && <Badge tone="red">Dead</Badge>}
                    </div>
                    <div className="text-[11px] text-dim truncate">{[c.race, c.class, `Lv ${c.level}`].filter(Boolean).join(' · ')} · AC {c.ac ?? '—'}</div>
                    <div className="flex items-center gap-2 mt-1">
                        <HpBar hp={hp} max={max} className="w-24" />
                        <span className="text-[10px] font-mono text-dim">{hp}/{max}</span>
                    </div>
                </div>
            </Link>
            <label className="flex flex-col items-center gap-1 shrink-0" title="An AI ally: the DM runs their combat turns automatically. Leave off for characters a player controls.">
                <Toggle label={`${c.name} is an AI ally`} checked={c.auto_combat} onChange={onAlly} />
                <span className="text-[9px] text-dim uppercase tracking-wide inline-flex items-center gap-0.5"><IconBot size={10} /> AI ally</span>
            </label>
            <IconButton label={`Remove ${c.name} from the party`} onClick={onRemove} className="hover:text-red-300!"><IconX size={15} /></IconButton>
        </div>
    );
}

function VoiceSettings({ detail, onChange }: { detail: CampaignDetail; onChange: (tts: CampaignDetail['tts']) => void }) {
    const status = useApp(s => s.status);
    const [voices, setVoices] = useState<TtsVoice[]>([]);
    const [editing, setEditing] = useState(false);
    useEffect(() => { if (status?.tts.enabled) api.voices().then(r => setVoices(r.voices)).catch(() => {}); }, [status?.tts.enabled]);
    if (!status) return null;
    if (!status.tts.enabled) {
        return <p className="text-xs text-dim">Voice is off on the server. Set <code>TTS_PROVIDER</code> in <code>.env</code> (the built-in Kokoro voice needs no setup) and restart.</p>;
    }
    const update = async (input: { enabled?: boolean; dmVoice?: string | null }) => {
        const tts = await attempt(() => api.setCampaignTts(detail.campaign.id, input));
        if (tts) onChange(tts);
    };
    return (
        <div className="rounded-2xl bg-surface border border-line divide-y divide-line">
            <div className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1">
                    <div className="text-sm text-ink">Narrate the DM aloud</div>
                    <div className="text-[11px] text-dim">Each player can still mute it on their own device.</div>
                </div>
                <Toggle label="Narration" checked={detail.tts.enabled} onChange={v => update({ enabled: v })} />
            </div>
            <div className="flex items-center gap-2 px-4 py-3">
                <div className="flex-1">
                    <div className="text-sm text-ink">Narrator voice</div>
                    <div className="text-[11px] text-dim">Saved for all campaigns on this server.</div>
                </div>
                <select className="bg-bg border border-line rounded-lg px-2 py-1.5 text-sm text-ink max-w-48" disabled={!detail.tts.enabled}
                    value={detail.tts.dmVoice ?? ''} onChange={e => update({ dmVoice: e.target.value || null })}>
                    <option value="">Default ({status.tts.defaultVoice})</option>
                    {voices.map(v => <option key={v.id} value={v.id}>{v.name}{v.accent ? ` (${v.accent})` : ''}</option>)}
                </select>
                <IconButton
                    label="Tune narrator speed and style"
                    disabled={!detail.tts.enabled}
                    onClick={() => setEditing(true)}
                >
                    <IconSettings size={15} />
                </IconButton>
            </div>
            {editing && (
                <VoiceEditorModal
                    campaignId={detail.campaign.id}
                    speaker={null}
                    onClose={() => setEditing(false)}
                    onSaved={saved => onChange({ ...detail.tts, dmVoice: saved.voice === saved.defaultVoice ? null : saved.voice })}
                />
            )}
        </div>
    );
}

export function CampaignPage({ id }: { id: string }) {
    const [detail, setDetail] = useState<CampaignDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [creating, setCreating] = useState(false);
    const me = useApp(s => s.me);

    const load = useCallback(() => {
        api.campaign(id).then(d => { setDetail(d); setError(null); }).catch(err => setError(err.message));
    }, [id]);
    useEffect(load, [load]);
    // Keep "N at the table" fresh while this page is open.
    useEffect(() => {
        const t = setInterval(load, 15_000);
        return () => clearInterval(t);
    }, [load]);

    if (error) {
        return (
            <div className="flex-1"><AppHeader back="/campaigns" />
                <div className="max-w-md mx-auto p-6 text-center space-y-4"><p className="text-sm text-red-300">{error}</p><Button onClick={() => navigate('/campaigns')}>Back</Button></div>
            </div>
        );
    }
    if (!detail) return <div className="flex-1"><AppHeader back="/campaigns" /><div className="py-16 flex justify-center text-dim"><Spinner size={22} /></div></div>;

    const { campaign, characters: party, sessions, scene } = detail;
    const live = sessions.filter(s => s.online);
    const setParty = (characters: PartyMember[]) => setDetail(d => d && { ...d, characters });

    const newSession = async () => {
        setCreating(true);
        const session = await attempt(() => api.createSession(campaign.id));
        setCreating(false);
        if (session) navigate(`/play/${session.id}`);
    };

    return (
        <div className="flex-1">
            <AppHeader back="/campaigns" title={campaign.name}
                actions={<IconButton label="Edit campaign" onClick={() => setEditing(true)}><IconEdit size={16} /></IconButton>} />
            <main className="max-w-2xl mx-auto px-4 py-6 space-y-7">
                <StatusBanner />
                <section className="rounded-2xl bg-surface border border-line p-4">
                    <h1 className="font-display text-2xl text-ink">{campaign.name}</h1>
                    {scene && <div className="mt-1 text-xs text-gold inline-flex items-center gap-1"><IconPin size={12} /> {scene.adventure !== campaign.name && `${scene.adventure} · `}{scene.location.name}</div>}
                    {campaign.setting && <p className="text-sm text-dim mt-2 leading-relaxed whitespace-pre-wrap line-clamp-6">{campaign.setting}</p>}
                    <div className="flex gap-3 mt-3 text-[11px] text-dim">
                        <span>{party.length} in the party</span><span>{sessions.length} session{sessions.length === 1 ? '' : 's'}</span><span>Started {formatDate(campaign.created_at)}</span>
                    </div>
                </section>

                <section className="space-y-2">
                    {live.map(s => (
                        <Button key={s.id} tone="green" size="lg" className="w-full" onClick={() => navigate(`/play/${s.id}`)}>
                            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" /> Join “{s.title}” · {s.online} at the table
                        </Button>
                    ))}
                    <Button tone="red" size="lg" className="w-full" onClick={newSession} busy={creating}>
                        <IconPlay size={15} /> {sessions.length ? 'New session' : 'Begin the adventure'}
                    </Button>
                    {me && !party.some(c => c.id === me.id) && (
                        <p className="text-[11px] text-dim text-center">{me.name} joins the party when you sit down at the table.</p>
                    )}
                </section>

                <section>
                    <SectionTitle>Party</SectionTitle>
                    {party.length === 0 ? (
                        <p className="px-4 py-5 rounded-2xl border border-dashed border-line text-dim text-sm">
                            Nobody yet. Players join when they sit down; choose companions below.
                        </p>
                    ) : (
                        <div className="space-y-2">
                            {party.map(c => (
                                <MemberRow key={c.id} c={c} mine={c.id === me?.id}
                                    onAlly={async v => { const p = await attempt(() => api.setAlly(campaign.id, c.id, v)); if (p) setParty(p); }}
                                    onRemove={async () => {
                                        if (!await confirmDialog(<>Remove <b>{c.name}</b> from this party? They stay in your library.</>, { confirmLabel: 'Remove', danger: true })) return;
                                        const p = await attempt(() => api.removeFromParty(campaign.id, c.id));
                                        if (p) setParty(p);
                                    }} />
                            ))}
                        </div>
                    )}
                    <AvailableCompanions key={campaign.id} campaignId={campaign.id} party={party} onAdded={setParty} />
                </section>

                {sessions.length > 0 && (
                    <section>
                        <SectionTitle>Sessions</SectionTitle>
                        <div className="space-y-1.5">
                            {sessions.map(s => (
                                <SessionRow key={s.id} s={s} onDelete={async () => {
                                    if (!await confirmDialog(<>Delete the session <b>{s.title}</b>? Its chat history is lost; the campaign's progress (location, HP, loot) stays.</>, { confirmLabel: 'Delete', danger: true })) return;
                                    if (await attempt(() => api.deleteSession(s.id))) load();
                                }} />
                            ))}
                        </div>
                    </section>
                )}

                <section>
                    <SectionTitle>Voice</SectionTitle>
                    <VoiceSettings detail={detail} onChange={tts => setDetail(d => d && { ...d, tts })} />
                </section>

                <section className="pt-4 border-t border-line">
                    <Button tone="danger" size="sm" onClick={async () => {
                        if (!await confirmDialog(<>Delete <b>{campaign.name}</b> and all its sessions? Characters stay in your library.</>, { confirmLabel: 'Delete campaign', danger: true })) return;
                        if (await attempt(() => api.deleteCampaign(campaign.id))) navigate('/campaigns');
                    }}><IconTrash size={14} /> Delete campaign</Button>
                </section>
            </main>
            {editing && <EditCampaign detail={detail} onClose={() => setEditing(false)} onSaved={load} />}
        </div>
    );
}
