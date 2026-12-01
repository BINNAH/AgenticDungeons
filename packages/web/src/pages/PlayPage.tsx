/**
 * The session fills the viewport. Party and scene details open on demand.
 */
import { useEffect, useState } from 'react';
import { IconX } from '../components/icons';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { Button, Drawer, IconButton, Modal, Toggle } from '../components/ui';
import { TablePanel } from '../play/TablePanel';
import { PlaySurface } from '../play/PlaySurface';
import { Link, navigate } from '../router';
import { useApp } from '../store/app';
import { browserPlayer, usePlay } from '../store/play';
import { useSettings, type DiceMode } from '../store/settings';

function TableSettings({ onClose }: { onClose: () => void }) {
    const s = useSettings();
    const ttsEnabled = usePlay(st => st.ttsEnabled);
    const status = useApp(st => st.status);
    const campaignId = usePlay(st => st.campaignId);
    const row = (label: string, hint: string, control: React.ReactNode) => (
        <div className="flex items-center gap-3 py-3 border-b border-line last:border-0">
            <div className="flex-1">
                <div className="text-sm text-ink">{label}</div>
                <div className="text-[11px] text-dim">{hint}</div>
            </div>
            {control}
        </div>
    );
    return (
        <Modal title="On this device" onClose={onClose}>
            {row('DM voice', !status?.tts.enabled ? 'Voice is off on the server (TTS_PROVIDER).' : ttsEnabled ? 'Hear the narration here.' : 'Voice is off for this campaign (campaign settings).',
                <Toggle label="DM voice" checked={s.voice} onChange={v => { s.set({ voice: v }); if (v) browserPlayer.unlock(); }} />)}
            {row('Sound effects', 'Dice, hits, and fanfares.', <Toggle label="Sound effects" checked={s.sfx} onChange={v => s.set({ sfx: v })} />)}
            {row('Battle animations', 'Rolls play over the characters. Initiative rolls together.', (
                <select value={s.dice} onChange={e => s.set({ dice: e.target.value as DiceMode })} className="bg-bg border border-line rounded-lg px-2 py-1.5 text-sm text-ink">
                    <option value="full">Cinematic</option>
                    <option value="quick">Quick</option>
                    <option value="off">Instant</option>
                </select>
            ))}
            {campaignId && <div className="pt-3"><Link to={`/campaigns/${campaignId}`} className="text-xs text-accent hover:underline">Campaign settings (party, narrator voice) →</Link></div>}
        </Modal>
    );
}

/** Party and location details remain available at every screen size. */
function PanelSheet({ onClose, onOpenCharacter }: { onClose: () => void; onOpenCharacter: (id: string) => void }) {
    return (
        <Drawer side="left" label="Table details" onClose={onClose}>
            <div className="flex items-center gap-2 px-3 h-12 border-b border-line shrink-0">
                <IconButton label="Close table details" onClick={onClose}><IconX /></IconButton>
                <span className="font-display text-ink">Your table</span>
            </div>
            <div className="flex-1 overflow-y-auto p-3 safe-bottom"><TablePanel onOpenCharacter={onOpenCharacter} /></div>
        </Drawer>
    );
}

export function PlayPage({ sessionId }: { sessionId: string }) {
    const open = usePlay(s => s.open);
    const close = usePlay(s => s.close);
    const loadError = usePlay(s => s.loadError);
    const campaignId = usePlay(s => s.campaignId);
    const party = usePlay(s => s.party);
    const gameState = usePlay(s => s.gameState);
    const dyingPCs = gameState?.dyingPCs;
    const notice = usePlay(s => s.notice);
    const dismissNotice = usePlay(s => s.dismissNotice);
    const toast = useApp(s => s.toast);

    const [sheet, setSheet] = useState(false);
    const [settings, setSettingsOpen] = useState(false);
    const [characterId, setCharacterId] = useState<string | null>(null);

    useEffect(() => {
        void open(sessionId);
        return () => close();
    }, [sessionId, open, close]);

    useEffect(() => {
        if (!notice) return;
        toast(notice, 'error');
        dismissNotice();
    }, [notice, toast, dismissNotice]);

    const character = party.find(c => c.id === characterId);
    const openCharacter = (id: string) => { setSheet(false); setCharacterId(id); };

    if (loadError) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
                <p className="text-sm text-red-300">{loadError}</p>
                <Button onClick={() => navigate('/campaigns')}>Back to campaigns</Button>
            </div>
        );
    }

    return (
        <div className="h-dvh flex flex-col overflow-hidden">
            <PlaySurface key={sessionId} sessionId={sessionId} onOpenTable={() => setSheet(true)} onOpenSettings={() => setSettingsOpen(true)} />

            {sheet && <PanelSheet onClose={() => setSheet(false)} onOpenCharacter={openCharacter} />}
            {settings && <TableSettings onClose={() => setSettingsOpen(false)} />}
            {character && (
                <Drawer side="left" label={`${character.name}'s character sheet`} onClose={() => setCharacterId(null)}>
                    <div className="flex items-center gap-2 px-3 h-12 border-b border-line shrink-0">
                        <IconButton label="Close" onClick={() => setCharacterId(null)}><IconX /></IconButton>
                        <span className="flex-1 font-display text-ink truncate">{character.name}</span>
                        <Link to={`/characters/${character.id}`} className="text-xs text-accent hover:underline px-2">Edit</Link>
                    </div>
                    <div className="flex-1 overflow-y-auto">
                        <CharacterSheet character={character} dying={dyingPCs?.[character.id]} gameState={gameState} campaignId={campaignId} />
                    </div>
                </Drawer>
            )}
        </div>
    );
}
