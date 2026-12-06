/**
 * One campaign lobby: join or begin the adventure, invite friends on phones via
 * QR code, manage the party (add, remove, AI allies), portraits, and voice.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CampaignAllySettings, CampaignPartyManager, CampaignVoiceSettings, EditCampaignModal } from '../components/CampaignManagement';
import { CampaignPortraitSettings } from '../components/CampaignPortraitSettings';
import { IconBack, IconEdit, IconPin, IconPlay, IconQrCode, IconTrash } from '../components/icons';
import { LobbyInviteModal } from '../components/InviteModal';
import { StatusBanner } from '../components/shell';
import {
    Badge, Button, confirmDialog, formatDate, SectionTitle, Spinner,
} from '../components/ui';
import { api } from '../lib/api';
import type { CampaignDetail, PartyMember } from '../lib/types';
import { Link, navigate, useLocation } from '../router';
import { attempt, useApp } from '../store/app';

export function CampaignPage({ id }: { id: string }) {
    const [detail, setDetail] = useState<CampaignDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [inviting, setInviting] = useState(false);
    const [creating, setCreating] = useState(false);
    const loadCampaigns = useApp(s => s.loadCampaigns);
    const me = useApp(s => s.me);
    const liveFromStore = useApp(s => s.campaigns?.find(c => c.id === id)?.live);
    const lobbyVersion = useApp(s => s.lobbyVersion[id] ?? 0);
    const { query } = useLocation();
    const managing = query.get('manage') === '1';
    const loadedOnce = useRef(false);

    const load = useCallback((allowRedirect: boolean) => {
        let cancelled = false;
        api.campaign(id).then(async d => {
            if (cancelled) return;
            if (allowRedirect && d.conversation && !managing) {
                const session = await api.openConversation(id);
                if (!cancelled) navigate(`/play/${session.id}`, { replace: true });
                return;
            }
            loadedOnce.current = true;
            setDetail(d);
            setError(null);
        }).catch(err => { if (!cancelled) setError(err.message); });
        return () => { cancelled = true; };
    }, [id, managing]);

    useEffect(() => {
        loadedOnce.current = false;
        return load(true);
    }, [load]);

    // Live-refresh party & conversation status when friends join or leave.
    useEffect(() => {
        if (!loadedOnce.current || lobbyVersion === 0) return;
        return load(false);
    }, [lobbyVersion, load]);

    if (error) {
        return (
            <main className="max-w-3xl mx-auto px-4 sm:px-8 py-12 text-center space-y-4">
                <p className="text-sm text-red-300">{error}</p>
                <Button onClick={() => navigate('/campaigns')}>Back to campaigns</Button>
            </main>
        );
    }
    if (!detail) return <div className="py-20 flex justify-center text-dim"><Spinner size={22} /></div>;

    const { campaign, characters: party, conversation, scene } = detail;
    const live = liveFromStore !== undefined ? liveFromStore : (detail.live ?? null);
    const isLive = !!live && live.onlineCount > 0;
    const setParty = (characters: PartyMember[]) => {
        setDetail(d => d && { ...d, characters });
        void loadCampaigns();
    };

    const continueCampaign = async () => {
        if (live?.sessionId) {
            navigate(`/play/${live.sessionId}`);
            return;
        }
        setCreating(true);
        const session = await attempt(() => api.openConversation(campaign.id));
        setCreating(false);
        if (session) navigate(`/play/${session.id}`);
    };

    const invitePath = live?.sessionId
        ? `/play/${live.sessionId}`
        : conversation
            ? `/play/${conversation.id}`
            : `/campaigns/${campaign.id}`;

    const livePlayerNames = live?.players.map(p => p.name).filter(Boolean) ?? [];

    return (
        <main className="max-w-3xl mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-7">
            <div className="flex items-center justify-between gap-2">
                <Link to="/campaigns" className="inline-flex items-center gap-1 text-xs text-dim hover:text-ink transition-colors -ml-1 px-1 py-0.5 rounded-lg">
                    <IconBack size={14} /><span>Campaigns</span>
                </Link>
                <div className="flex items-center gap-1.5">
                    <Button size="sm" tone="ghost" onClick={() => setInviting(true)}>
                        <IconQrCode size={14} /> Invite players
                    </Button>
                    <Button size="sm" tone="ghost" onClick={() => setEditing(true)}>
                        <IconEdit size={14} /> Edit campaign
                    </Button>
                </div>
            </div>

            <StatusBanner />

            <section className="rounded-2xl bg-surface border border-line p-5 space-y-4">
                <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <h1 className="font-display text-2xl sm:text-3xl text-ink leading-tight">{campaign.name}</h1>
                        {isLive && (
                            <Badge tone="green">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                                Live · {live.onlineCount} playing
                            </Badge>
                        )}
                    </div>
                    {scene && <div className="mt-1.5 text-xs text-gold inline-flex items-center gap-1"><IconPin size={12} /> {scene.adventure !== campaign.name && `${scene.adventure} · `}{scene.location.name}</div>}
                    {campaign.setting && <p className="text-sm text-dim mt-2.5 leading-relaxed whitespace-pre-wrap line-clamp-6">{campaign.setting}</p>}
                    <div className="flex flex-wrap gap-x-3 gap-y-1 mt-3 text-[11px] text-dim">
                        <span>{party.length} in the party</span>
                        <span>Open drop-in table</span>
                        <span>Started {formatDate(campaign.created_at)}</span>
                    </div>
                    {isLive && livePlayerNames.length > 0 && (
                        <div className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.08] px-3 py-2 text-xs text-emerald-200 flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" aria-hidden="true" />
                            <span className="truncate">At the table now: <span className="font-medium text-emerald-100">{livePlayerNames.join(', ')}</span></span>
                        </div>
                    )}
                </div>
                <div className="pt-3 border-t border-line/70 space-y-2">
                    <div className="flex flex-col sm:flex-row gap-2">
                        <Button tone={isLive ? 'green' : 'red'} size="lg" className="flex-1" onClick={continueCampaign} busy={creating}>
                            <IconPlay size={15} /> {isLive ? 'Join live table' : conversation ? 'Continue adventure' : 'Begin the adventure'}
                        </Button>
                        <Button tone="neutral" size="lg" className="sm:shrink-0" onClick={() => setInviting(true)}>
                            <IconQrCode size={15} /> Invite (QR)
                        </Button>
                    </div>
                    <p className="text-[11px] text-dim text-center">
                        {me && !party.some(c => c.id === me.id)
                            ? `${me.name} joins the party when you sit down at the table.`
                            : 'Open lobby — friends on your Wi-Fi can scan the QR and drop in or out anytime.'}
                    </p>
                </div>
            </section>

            <section>
                <SectionTitle>Party</SectionTitle>
                <CampaignPartyManager campaignId={campaign.id} party={party} live={live} onPartyChange={setParty} />
            </section>

            <section>
                <SectionTitle>AI allies</SectionTitle>
                <CampaignAllySettings detail={detail} onChange={gameState => setDetail(d => d && { ...d, gameState })} />
            </section>

            <section>
                <SectionTitle>Portraits</SectionTitle>
                <CampaignPortraitSettings campaignId={campaign.id} initial={detail.campaignPortraits} />
            </section>

            <section>
                <SectionTitle>Voice</SectionTitle>
                <CampaignVoiceSettings detail={detail} onChange={tts => setDetail(d => d && { ...d, tts })} />
            </section>

            <section className="pt-4 border-t border-line">
                <Button tone="danger" size="sm" onClick={async () => {
                    if (!await confirmDialog(<>Delete <b>{campaign.name}</b> and its conversation history? Characters stay in your library.</>, { confirmLabel: 'Delete campaign', danger: true })) return;
                    if (await attempt(() => api.deleteCampaign(campaign.id))) {
                        void loadCampaigns();
                        navigate('/campaigns');
                    }
                }}><IconTrash size={14} /> Delete campaign</Button>
            </section>

            {editing && <EditCampaignModal detail={detail} onClose={() => setEditing(false)} onSaved={() => { load(false); void loadCampaigns(); }} />}
            {inviting && (
                <LobbyInviteModal
                    onClose={() => setInviting(false)}
                    targetPath={invitePath}
                    campaignName={campaign.name}
                    title="Invite to campaign"
                />
            )}
        </main>
    );
}
