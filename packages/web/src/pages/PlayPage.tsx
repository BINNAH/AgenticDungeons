/**
 * The session fills the viewport. Party and scene details open on demand.
 */
import { useEffect, useState } from 'react';
import { IconBack, IconMusic, IconMute, IconSettings, IconUsers, IconVolume, IconX } from '../components/icons';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { RestartServerButton } from '../components/ServerControl';
import { Button, cx, Drawer, IconButton, Modal, Toggle } from '../components/ui';
import { TablePanel } from '../play/TablePanel';
import { PlaySurface } from '../play/PlaySurface';
import { Link, navigate } from '../router';
import { useApp } from '../store/app';
import { browserPlayer, usePlay } from '../store/play';
import { useSettings, type DiceMode } from '../store/settings';

/** "The Goblin Cave — 11/21/2026" under a "The Goblin Cave" title reads as just "11/21/2026". */
function sessionLabel(title: string, campaignName: string): string {
    const rest = title.startsWith(campaignName) ? title.slice(campaignName.length).replace(/^\s*[\u2014\u2013-]\s*/, '') : title;
    return rest || title;
}

function ConnectionDot() {
    const state = useApp(s => s.connection);
    const seated = usePlay(s => s.seated);
    const ok = state === 'open' && seated;
    return (
        <span className="inline-flex items-center gap-1.5 text-[11px] text-dim" title={ok ? 'Connected' : 'Reconnecting…'}>
            <span className={cx('w-2 h-2 rounded-full', ok ? 'bg-emerald-400' : state === 'closed' ? 'bg-red-400 animate-pulse' : 'bg-amber-400 animate-pulse')} />
            {!ok && <span className="hidden sm:inline">Reconnecting…</span>}
        </span>
    );
}

function ContextMeter() {
    const context = usePlay(s => s.context);
    if (!context?.tokens || !context.window) return null;
    const pct = Math.min(100, Math.round((context.tokens / context.window) * 100));
    return (
        <span className="hidden md:inline-flex items-center gap-1.5 text-[10px] text-dim" title={`The DM's memory: ${context.tokens.toLocaleString()} of ${context.window.toLocaleString()} tokens. Older turns get summarized when it fills up.`}>
            <span className="w-12 h-1.5 rounded-full bg-surface2 overflow-hidden">
                <span className={cx('block h-full rounded-full', pct > 80 ? 'bg-amber-400' : 'bg-sky-400/70')} style={{ width: `${pct}%` }} />
            </span>
            {pct}%
        </span>
    );
}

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
        <Drawer label="Table details" onClose={onClose}>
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
    const title = usePlay(s => s.sessionTitle);
    const campaignName = usePlay(s => s.campaignName);
    const campaignId = usePlay(s => s.campaignId);
    const party = usePlay(s => s.party);
    const gameState = usePlay(s => s.gameState);
    const dyingPCs = gameState?.dyingPCs;
    const notice = usePlay(s => s.notice);
    const dismissNotice = usePlay(s => s.dismissNotice);
    const ttsEnabled = usePlay(s => s.ttsEnabled);
    const ttsServer = useApp(s => s.status?.tts.enabled);
    const voice = useSettings(s => s.voice);
    const sfx = useSettings(s => s.sfx);
    const setSettings = useSettings(s => s.set);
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
            <header className="flex items-center gap-1.5 px-2 h-12 border-b border-line bg-bg shrink-0 safe-top">
                <IconButton label="Back to the campaign" onClick={() => navigate(campaignId ? `/campaigns/${campaignId}` : '/campaigns')}><IconBack size={18} /></IconButton>
                <div className="flex-1 min-w-0 leading-tight">
                    <div className="font-display text-[15px] text-ink truncate">{campaignName || title || 'Session'}</div>
                    {campaignName && title && <div className="text-[11px] text-dim truncate">{sessionLabel(title, campaignName)}</div>}
                </div>
                <ContextMeter />
                <button type="button" onClick={() => setSheet(true)} aria-label="Open table details"
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs text-dim hover:text-ink hover:bg-surface2">
                    <IconUsers size={17} /><span className="hidden sm:inline">Table</span>
                </button>
                <ConnectionDot />
                <RestartServerButton />
                {ttsServer && ttsEnabled && (
                    <IconButton label={voice ? 'Mute the DM voice' : 'Hear the DM voice'} active={voice}
                        onClick={() => { setSettings({ voice: !voice }); if (!voice) browserPlayer.unlock(); }}>
                        {voice ? <IconVolume size={17} /> : <IconMute size={17} />}
                    </IconButton>
                )}
                <span className="hidden sm:contents">
                    <IconButton label={sfx ? 'Mute sound effects' : 'Turn sound effects on'} active={sfx} onClick={() => setSettings({ sfx: !sfx })}>
                        <span className="relative"><IconMusic size={16} />{!sfx && <span className="absolute inset-0 flex items-center justify-center"><span className="w-5 h-0.5 bg-current rotate-45" /></span>}</span>
                    </IconButton>
                </span>
                <IconButton label="Settings on this device" onClick={() => setSettingsOpen(true)}><IconSettings size={17} /></IconButton>
            </header>

            <PlaySurface key={sessionId} sessionId={sessionId} />

            {sheet && <PanelSheet onClose={() => setSheet(false)} onOpenCharacter={openCharacter} />}
            {settings && <TableSettings onClose={() => setSettingsOpen(false)} />}
            {character && (
                <Drawer label={`${character.name}'s character sheet`} onClose={() => setCharacterId(null)}>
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
