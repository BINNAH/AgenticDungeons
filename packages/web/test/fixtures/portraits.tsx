/** Isolated visual preview with no real campaign or image-generation requests. */
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { CampaignPortraitSettings } from '../../src/components/CampaignPortraitSettings';
import { DmMessage } from '../../src/play/items';
import { DEFAULT_DM_PORTRAIT } from '../../src/play/portrait-expressions';
import { api } from '../../src/lib/api';
import type { CampaignPortrait } from '../../src/lib/types';
import { usePlay } from '../../src/store/play';
import { useApp } from '../../src/store/app';
import maren from '../../../engine/src/campaigns/goblin-cave/elder-maren.webp';

const profiles: CampaignPortrait[] = [
    { subject: 'dm', progressId: 'preview:dm', name: 'Dungeon Master', enabled: true, generating: false,
        appearance: 'A mischievous cartoon demon storyteller with crimson skin, curved horns, pointed ears, glowing amber eyes, and a sly fanged grin. Dark plum robes, gold trim, an open spellbook, and a warm ember glow.',
        portraits: [{ key: 'main', label: 'Neutral', url: DEFAULT_DM_PORTRAIT }] },
    { subject: 'npc:maren', progressId: 'preview:maren', name: 'Elder Maren', enabled: true, generating: false,
        appearance: 'A resolute village elder.', portraits: [{ key: 'main', label: 'Neutral', url: maren }] },
];
api.campaignPortraits = async () => profiles;
api.updateCampaignPortrait = async (_id, subject, input) => {
    Object.assign(profiles.find(p => p.subject === subject)!, input);
    usePlay.setState({ campaignPortraits: [...profiles] });
    return [...profiles];
};
api.generateCampaignPortraits = async () => ({ started: true });
usePlay.setState({ campaignId: 'preview', campaignPortraits: profiles });
useApp.setState({ status: { dm: { ready: true, model: 'Preview' }, tts: { enabled: false }, images: { enabled: true, provider: 'Preview' } } });

createRoot(document.getElementById('root')!).render(
    <main className="w-full min-w-0 max-w-2xl mx-auto px-4 py-6 space-y-6">
        <header><h1 className="font-display text-2xl text-gold">Campaign settings</h1><p className="text-xs text-dim mt-1">The Lost Herd · Portraits</p></header>
        <CampaignPortraitSettings campaignId="preview" initial={profiles} />
        <section className="border-t border-line pt-5">
            <DmMessage item={{ kind: 'dm', key: 'preview', text: '*(warm)* Welcome back, adventurers. The lanterns of Millhaven glow through the evening mist.\n\n**Elder Maren** *(thoughtful)*: "I hoped you would return before nightfall."', thinking: '', streaming: false, timestamp: 1 }} />
        </section>
    </main>,
);
