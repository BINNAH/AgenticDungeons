/**
 * One campaign: resume its conversation, manage the party (add, remove,
 * AI allies), the narrator voice, and the campaign itself.
 */
import { useCallback, useEffect, useState } from 'react';
import { CampaignAllySettings, CampaignPartyManager, CampaignVoiceSettings, EditCampaignModal } from '../components/CampaignManagement';
import { CampaignPortraitSettings } from '../components/CampaignPortraitSettings';
import { IconBack, IconEdit, IconPin, IconPlay, IconTrash } from '../components/icons';
import { StatusBanner } from '../components/shell';
import {
    Button, confirmDialog, formatDate, SectionTitle, Spinner,
} from '../components/ui';
import { api } from '../lib/api';
import type { CampaignDetail, PartyMember } from '../lib/types';
import { Link, navigate, useLocation } from '../router';
import { attempt, useApp } from '../store/app';

export function CampaignPage({ id }: { id: string }) {
    const [detail, setDetail] = useState<CampaignDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [creating, setCreating] = useState(false);
    const loadCampaigns = useApp(s => s.loadCampaigns);
    const me = useApp(s => s.me);
    const otherCampaign = useApp(s => s.campaigns?.find(c => c.id !== id && c.characters.some(ch => ch.id === s.me?.id)));
    const { query } = useLocation();
    const managing = query.get('manage') === '1';

    const load = useCallback(() => {
        let cancelled = false;
        api.campaign(id).then(async d => {
            if (cancelled) return;
            if (d.conversation && !managing && !otherCampaign) {
                const session = await api.openConversation(id);
                if (!cancelled) navigate(`/play/${session.id}`, { replace: true });
                return;
            }
            setDetail(d);
            setError(null);
        }).catch(err => { if (!cancelled) setError(err.message); });
        return () => { cancelled = true; };
    }, [id, managing, otherCampaign]);
    useEffect(load, [load]);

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
    const setParty = (characters: PartyMember[]) => {
        setDetail(d => d && { ...d, characters });
        void loadCampaigns();
    };

    const continueCampaign = async () => {
        setCreating(true);
        const session = await attempt(() => api.openConversation(campaign.id));
        setCreating(false);
        if (session) navigate(`/play/${session.id}`);
    };

    return (
        <main className="max-w-3xl mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-7">
            <div className="flex items-center justify-between gap-2">
                <Link to="/campaigns" className="inline-flex items-center gap-1 text-xs text-dim hover:text-ink transition-colors -ml-1 px-1 py-0.5 rounded-lg">
                    <IconBack size={14} /><span>Campaigns</span>
                </Link>
                <Button size="sm" tone="ghost" onClick={() => setEditing(true)}>
                    <IconEdit size={14} /> Edit campaign
                </Button>
            </div>

            <StatusBanner />

            <section className="rounded-2xl bg-surface border border-line p-5 space-y-4">
                <div>
                    <h1 className="font-display text-2xl sm:text-3xl text-ink leading-tight">{campaign.name}</h1>
                    {scene && <div className="mt-1.5 text-xs text-gold inline-flex items-center gap-1"><IconPin size={12} /> {scene.adventure !== campaign.name && `${scene.adventure} · `}{scene.location.name}</div>}
                    {campaign.setting && <p className="text-sm text-dim mt-2.5 leading-relaxed whitespace-pre-wrap line-clamp-6">{campaign.setting}</p>}
                    <div className="flex flex-wrap gap-x-3 gap-y-1 mt-3 text-[11px] text-dim">
                        <span>{party.length} in the party</span><span>One ongoing adventure</span><span>Started {formatDate(campaign.created_at)}</span>
                    </div>
                </div>
                <div className="pt-3 border-t border-line/70 space-y-2">
                    <Button tone="red" size="lg" className="w-full" onClick={continueCampaign} busy={creating} disabled={!!otherCampaign}>
                        <IconPlay size={15} /> {conversation ? 'Continue adventure' : 'Begin the adventure'}
                    </Button>
                    <p className="text-[11px] text-dim text-center">Your story stays in one conversation. Come back anytime to pick up where you left off.</p>
                    {otherCampaign ? (
                        <p className="text-xs text-dim text-center">Leave <Link className="text-sky-300 underline" to={`/campaigns/${otherCampaign.id}?manage=1`}>{otherCampaign.name}</Link> before joining this party, or choose another character.</p>
                    ) : me && !party.some(c => c.id === me.id) && (
                        <p className="text-[11px] text-dim text-center">{me.name} joins the party when you sit down at the table.</p>
                    )}
                </div>
            </section>

            <section>
                <SectionTitle>Party</SectionTitle>
                <CampaignPartyManager campaignId={campaign.id} party={party} onPartyChange={setParty} />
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

            {editing && <EditCampaignModal detail={detail} onClose={() => setEditing(false)} onSaved={() => { load(); void loadCampaigns(); }} />}
        </main>
    );
}
