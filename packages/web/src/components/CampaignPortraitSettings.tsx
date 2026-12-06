import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { socket } from '../lib/socket';
import type { CampaignPortrait, PortraitInfo } from '../lib/types';
import { DEFAULT_DM_PORTRAIT } from '../play/portrait-expressions';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';
import { IconImage, IconSparkle } from './icons';
import { describePortraitProgress, Lightbox } from './sheet/Portraits';
import { Button, cx, inputClass, Spinner, Toggle } from './ui';

/** Shared by the Campaign settings tab and the campaign management page. */
export function CampaignPortraitSettings({ campaignId, initial }: { campaignId: string; initial?: CampaignPortrait[] }) {
    const [portraits, setPortraits] = useState(initial ?? []);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState('dm');
    const profile = portraits.find(p => p.subject === selected) ?? portraits[0];
    const [appearance, setAppearance] = useState(profile?.appearance ?? '');
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState<number | null>(null);
    const status = useApp(s => s.status);
    const progress = useApp(s => profile ? s.portraits[profile.progressId] : undefined);
    const generationError = useApp(s => profile ? s.portraitErrors[profile.progressId] : undefined);
    const running = !!profile?.generating || !!progress;

    const accept = (next: CampaignPortrait[]) => {
        setPortraits(next);
        const finished = new Set(next.filter(p => !p.generating).map(p => p.progressId));
        useApp.setState(state => Object.keys(state.portraits).some(id => finished.has(id))
            ? { portraits: Object.fromEntries(Object.entries(state.portraits).filter(([id]) => !finished.has(id))) } : state);
        if (usePlay.getState().campaignId === campaignId) usePlay.setState({ campaignPortraits: next });
    };

    useEffect(() => {
        let live = true;
        const load = () => api.campaignPortraits(campaignId).then(next => {
            if (live) { accept(next); setError(null); }
        }).catch(err => { if (live) setError((err as Error).message); });
        void load();
        const unsubscribe = socket.subscribe(msg => {
            if (msg.type === 'campaign_portraits' && msg.campaignId === campaignId) { accept(msg.portraits); setError(null); }
        });
        // Recover progress/completion after a missed socket event or reconnect.
        const timer = setInterval(() => { if (running) void load(); }, 3000);
        return () => { live = false; unsubscribe(); clearInterval(timer); };
    }, [campaignId, running]);

    useEffect(() => { setAppearance(profile?.appearance ?? ''); setOpen(null); }, [profile?.subject, profile?.appearance]);

    const save = async (enabled?: boolean) => {
        if (!profile) return;
        accept(await api.updateCampaignPortrait(campaignId, profile.subject, { appearance: appearance.trim(), ...(enabled === undefined ? {} : { enabled }) }));
    };
    const act = async (action: () => Promise<void>) => {
        setBusy(true); setError(null);
        try { await action(); } catch (err) { setError((err as Error).message); }
        finally { setBusy(false); }
    };
    const generate = async (mode: 'preview' | 'full' | 'expressions') => {
        if (!profile) return;
        await save();
        useApp.getState().clearPortraitError(profile.progressId);
        await api.generateCampaignPortraits(campaignId, profile.subject, mode);
        accept(await api.campaignPortraits(campaignId));
    };

    if (!profile) return <div className="text-xs text-dim" role={error ? 'alert' : 'status'}>{error ?? <><Spinner size={14} /> Loading portraits…</>}</div>;
    const isDm = profile.subject === 'dm';
    const main = profile.portraits.find(p => p.key === 'main')?.url ?? (isDm ? DEFAULT_DM_PORTRAIT : null);
    const images: PortraitInfo[] = [...profile.portraits].sort((a, b) => a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.label.localeCompare(b.label));
    if (!images.some(p => p.key === 'main') && main) images.unshift({ key: 'main', label: profile.name, url: main });
    const hasMain = profile.portraits.some(p => p.key === 'main');
    const view = describePortraitProgress(progress);

    return <div className="min-w-0 rounded-2xl border border-line bg-surface p-4 space-y-4">
        <div className="flex items-center gap-3">
            <div className="flex-1 min-w-0">
                <label htmlFor="campaign-portrait-subject" className="text-sm text-ink">DM & NPC portraits</label>
                <p className="text-[11px] text-dim mt-0.5">Saved for this campaign. Expressions follow the speaker’s acting cues.</p>
            </div>
            {isDm && <Toggle label="Show DM portrait" checked={profile.enabled} disabled={busy || running}
                onChange={enabled => void act(() => save(enabled))} />}
        </div>
        <select id="campaign-portrait-subject" value={profile.subject} onChange={e => setSelected(e.target.value)}
            className={inputClass} disabled={busy}>
            {portraits.map(p => <option key={p.subject} value={p.subject}>{p.name}</option>)}
        </select>
        <div className="flex flex-col sm:flex-row gap-4">
            {main && <button type="button" aria-label={`Preview ${profile.name} portrait`} onClick={() => setOpen(0)} className="shrink-0 self-center sm:self-start">
                <img src={main} alt={profile.name} className="size-32 rounded-xl object-cover border border-gold/30" />
            </button>}
            <div className="flex-1 min-w-0 space-y-2">
                <label htmlFor="campaign-portrait-appearance" className="text-xs text-dim">Appearance</label>
                <textarea id="campaign-portrait-appearance" value={appearance} onChange={e => setAppearance(e.target.value)}
                    disabled={busy || running} maxLength={4000} rows={4} className={cx(inputClass, 'resize-y')}
                    placeholder="Describe the face, hair, clothing, and art style…" />
                <Button size="sm" tone="neutral" disabled={busy || running || !appearance.trim() || appearance.trim() === profile.appearance}
                    onClick={() => void act(() => save())}>Save appearance</Button>
            </div>
        </div>
        {status?.images.enabled ? <div className="flex flex-wrap gap-2">
            <Button size="sm" tone="violet" disabled={busy || running || !appearance.trim()} onClick={() => void act(() => generate('preview'))}>
                <IconImage size={14} /> {hasMain ? 'New portrait' : 'Generate portrait'}
            </Button>
            <Button size="sm" tone="green" disabled={busy || running || !appearance.trim()} onClick={() => void act(() => generate(hasMain ? 'expressions' : 'full'))}>
                <IconSparkle size={14} /> {hasMain ? 'Generate expressions' : 'Generate full set'}
            </Button>
            <p className="w-full text-[11px] text-dim">Twelve expressions including neutral. A new portrait replaces the current expression set; generating expressions keeps the base portrait.</p>
        </div> : <p className="text-[11px] text-dim">Set up image generation in Settings → Providers to create a custom portrait and expressions.</p>}
        {running && <div role="status" className="rounded-lg bg-surface2 px-3 py-2">
            <div className="flex justify-between gap-2 text-[11px] text-dim mb-1"><span>{view.label}</span><span>{view.counter}</span></div>
            <progress aria-label="Portrait generation" max={100} value={view.percent} className="w-full h-1.5 accent-violet-400" />
        </div>}
        {(error || generationError) && <p role="alert" className="text-xs text-red-300">{error ?? generationError}</p>}
        {images.length > 1 && <div className="flex gap-2 overflow-x-auto pb-2" aria-label="Portrait expressions">
            {images.map((p, i) => <button type="button" key={p.key} onClick={() => setOpen(i)} className="shrink-0 text-center">
                <img src={p.url} alt={p.label} className="size-14 rounded-lg border border-line object-cover" loading="lazy" />
                <span className="block text-[10px] text-dim mt-1">{p.label}</span>
            </button>)}
        </div>}
        {open !== null && <Lightbox images={images} start={open} onClose={() => setOpen(null)} />}
    </div>;
}
