/**
 * Shared campaign management sections used by both CampaignPage (lobby setup)
 * and the Settings modal's Campaign tab (live-session management).
 */
import { useEffect, useState } from 'react';
import { IconBot, IconPlus, IconSettings, IconX } from './icons';
import {
    Avatar, Badge, Button, confirmDialog, cx, Field, HpBar, IconButton, inputClass, Modal, SectionTitle, Spinner, Toggle,
} from './ui';
import { api } from '../lib/api';
import type { AllyChattiness, CampaignDetail, CampaignListItem, CharacterView, GameState, PartyMember, TtsVoice } from '../lib/types';
import { VoiceEditorModal } from '../play/VoiceEditor';
import { Link, navigate } from '../router';
import { attempt, useApp } from '../store/app';

export function EditCampaignModal({ detail, onClose, onSaved }: {
    detail: CampaignDetail;
    onClose: () => void;
    onSaved: () => void;
}) {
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
                <p className="text-[11px] text-dim">An active DM keeps the setup it started with. Updated setting and notes take effect when the server next loads this campaign.</p>
            </div>
        </Modal>
    );
}

function AvailableCompanions({ campaignId, party, onAdded, onNavigate }: {
    campaignId: string;
    party: PartyMember[];
    onAdded: (p: PartyMember[]) => void;
    onNavigate?: () => void;
}) {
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
            <SectionTitle action={
                <Button size="sm" tone="ghost" onClick={() => { onNavigate?.(); navigate(`/characters/new?campaign=${campaignId}`); }}>
                    <IconPlus size={14} /> Create character
                </Button>
            }>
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
                                            <div className="truncate">
                                                In{' '}
                                                <Link
                                                    className="text-sky-300 underline"
                                                    to={`/campaigns/${otherCampaign.id}?manage=1`}
                                                    onClick={() => onNavigate?.()}
                                                >
                                                    {otherCampaign.name}
                                                </Link>
                                            </div>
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

function MemberRow({ c, mine, onRemove, onNavigate }: {
    c: PartyMember;
    mine: boolean;
    onRemove: () => void;
    onNavigate?: () => void;
}) {
    const hp = c.hp_current ?? c.hp_max ?? 0;
    const max = c.hp_max ?? 0;
    return (
        <div className={cx('flex items-center gap-3 px-3 py-2.5 rounded-xl border', mine ? 'bg-sky-500/[0.07] border-sky-400/30' : 'bg-surface border-line')}>
            <Link to={`/characters/${c.id}`} onClick={() => onNavigate?.()} className="flex items-center gap-3 flex-1 min-w-0">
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
            {c.auto_combat && <Badge tone="green" className="shrink-0"><IconBot size={12} /> AI ally</Badge>}
            <IconButton label={`Remove ${c.name} from the party`} onClick={onRemove} className="hover:text-red-300!"><IconX size={15} /></IconButton>
        </div>
    );
}

export function CampaignPartyManager({ campaignId, party, onPartyChange, onNavigate }: {
    campaignId: string;
    party: PartyMember[];
    onPartyChange: (characters: PartyMember[]) => void;
    onNavigate?: () => void;
}) {
    const me = useApp(s => s.me);
    return (
        <>
            {party.length === 0 ? (
                <p className="px-4 py-5 rounded-2xl border border-dashed border-line text-dim text-sm">
                    Nobody yet. Players join when they sit down; choose companions below.
                </p>
            ) : (
                <div className="space-y-2">
                    {party.map(c => (
                        <MemberRow key={c.id} c={c} mine={c.id === me?.id} onNavigate={onNavigate}
                            onRemove={async () => {
                                if (!await confirmDialog(<>Remove <b>{c.name}</b> from this party? They stay in your library.</>, { confirmLabel: 'Remove', danger: true })) return;
                                const p = await attempt(() => api.removeFromParty(campaignId, c.id));
                                if (p) onPartyChange(p);
                            }} />
                    ))}
                </div>
            )}
            <AvailableCompanions key={campaignId} campaignId={campaignId} party={party} onAdded={onPartyChange} onNavigate={onNavigate} />
        </>
    );
}

const ALLY_CHATTINESS_OPTIONS: { value: AllyChattiness; label: string; hint: string }[] = [
    { value: 'off', label: 'Off', hint: 'AI allies stay quiet both in and out of combat.' },
    { value: 'combat_only', label: 'Combat only', hint: 'AI allies call out their combat moves, but stay quiet out of combat.' },
    { value: 'addressed', label: 'When addressed', hint: 'AI allies call out combat moves and reply when you talk to them directly.' },
    { value: 'balanced', label: 'Balanced', hint: 'AI allies reply when addressed and occasionally react after DM turns on standout moments.' },
    { value: 'lively', label: 'Lively', hint: 'AI allies chime in more often after DM turns with short tabletop banter.' },
];

export function CampaignAllySettings({ detail, onChange }: {
    detail: CampaignDetail;
    onChange: (gameState: GameState) => void;
}) {
    const [saving, setSaving] = useState(false);
    const current: AllyChattiness = detail.gameState.allyChattiness ?? 'balanced';
    const currentOption = ALLY_CHATTINESS_OPTIONS.find(o => o.value === current) ?? ALLY_CHATTINESS_OPTIONS[3];

    const update = async (next: AllyChattiness) => {
        if (saving || next === current) return;
        setSaving(true);
        const res = await attempt(() => api.setAllyChattiness(detail.campaign.id, next));
        setSaving(false);
        if (res) onChange(res.gameState);
    };

    return (
        <div className="rounded-2xl bg-surface border border-line">
            <div className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                    <div className="text-sm text-ink">AI ally chattiness</div>
                    <div className="text-[11px] text-dim mt-0.5">{currentOption.hint}</div>
                </div>
                <select
                    aria-label="AI ally chattiness"
                    disabled={saving}
                    value={current}
                    onChange={e => void update(e.target.value as AllyChattiness)}
                    className="bg-bg border border-line rounded-lg px-2.5 py-1.5 text-sm text-ink shrink-0"
                >
                    {ALLY_CHATTINESS_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                </select>
            </div>
        </div>
    );
}

export function CampaignVoiceSettings({ detail, onChange }: {
    detail: CampaignDetail;
    onChange: (tts: CampaignDetail['tts']) => void;
}) {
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
