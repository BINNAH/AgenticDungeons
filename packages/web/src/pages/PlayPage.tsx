/**
 * The table: chat on the left, the combat panel on the right (on phones, a
 * summary strip on top that opens the panel as a bottom sheet).
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconBack, IconMusic, IconMute, IconSettings, IconUsers, IconVolume, IconX } from '../components/icons';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { Button, cx, Drawer, IconButton, Modal, Spinner, Toggle } from '../components/ui';
import { ClaimBar, ClaimDialog, Composer } from '../play/Composer';
import { PhoneStrip, TablePanel } from '../play/TablePanel';
import { SessionIntro, Transcript } from '../play/ChatView';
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
            {row('Dice', 'How rolls are shown in combat.', (
                <select value={s.dice} onChange={e => s.set({ dice: e.target.value as DiceMode })} className="bg-bg border border-line rounded-lg px-2 py-1.5 text-sm text-ink">
                    <option value="full">Big dice</option>
                    <option value="quick">Inline</option>
                    <option value="off">Instant</option>
                </select>
            ))}
            {row('Roll my own dice', 'Off: tap "Roll" for your character\'s rolls.', <Toggle label="Auto-roll" checked={s.autoRoll} onChange={v => s.set({ autoRoll: v })} />)}
            {campaignId && <div className="pt-3"><Link to={`/campaigns/${campaignId}`} className="text-xs text-accent hover:underline">Campaign settings (party, narrator voice) →</Link></div>}
        </Modal>
    );
}

/** The combat panel as a bottom sheet (phones). */
function PanelSheet({ onClose, onOpenCharacter }: { onClose: () => void; onOpenCharacter: (id: string) => void }) {
    useEffect(() => {
        const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', h);
        return () => window.removeEventListener('keydown', h);
    }, [onClose]);
    return createPortal(
        <div className="fixed inset-0 z-40 lg:hidden">
            <div className="absolute inset-0 bg-black/50 anim-fade-in" onClick={onClose} />
            <div className="absolute inset-x-0 bottom-0 max-h-[88dvh] flex flex-col rounded-t-2xl bg-bg border-t border-line shadow-2xl anim-sheet-up">
                <div className="relative flex items-center justify-center py-2.5 shrink-0">
                    <span className="w-10 h-1 rounded-full bg-raised" />
                    <IconButton label="Close" onClick={onClose} className="absolute right-2 top-1"><IconX /></IconButton>
                </div>
                <div className="overflow-y-auto px-3 pb-4 safe-bottom">
                    <TablePanel onOpenCharacter={onOpenCharacter} />
                </div>
            </div>
        </div>,
        document.body,
    );
}

export function PlayPage({ sessionId }: { sessionId: string }) {
    const open = usePlay(s => s.open);
    const close = usePlay(s => s.close);
    const loading = usePlay(s => s.loading);
    const loadError = usePlay(s => s.loadError);
    const items = usePlay(s => s.items);
    const title = usePlay(s => s.sessionTitle);
    const campaignName = usePlay(s => s.campaignName);
    const campaignId = usePlay(s => s.campaignId);
    const party = usePlay(s => s.party);
    const dyingPCs = usePlay(s => s.gameState?.dyingPCs);
    const notice = usePlay(s => s.notice);
    const dismissNotice = usePlay(s => s.dismissNotice);
    const say = usePlay(s => s.say);
    const ttsEnabled = usePlay(s => s.ttsEnabled);
    const ttsServer = useApp(s => s.status?.tts.enabled);
    const voice = useSettings(s => s.voice);
    const sfx = useSettings(s => s.sfx);
    const setSettings = useSettings(s => s.set);
    const toast = useApp(s => s.toast);

    const [sheet, setSheet] = useState(false);
    const [settings, setSettingsOpen] = useState(false);
    const [claims, setClaims] = useState(false);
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
                <Button onClick={() => navigate('/')}>Back to campaigns</Button>
            </div>
        );
    }

    return (
        <div className="h-dvh flex flex-col overflow-hidden">
            <header className="flex items-center gap-1.5 px-2 h-12 border-b border-line bg-bg shrink-0 safe-top">
                <IconButton label="Back to the campaign" onClick={() => navigate(campaignId ? `/campaigns/${campaignId}` : '/')}><IconBack size={18} /></IconButton>
                <div className="flex-1 min-w-0 leading-tight">
                    <div className="font-display text-[15px] text-ink truncate">{campaignName || title || 'Session'}</div>
                    {campaignName && title && <div className="text-[11px] text-dim truncate">{sessionLabel(title, campaignName)}</div>}
                </div>
                <ContextMeter />
                <ConnectionDot />
                <IconButton label="Your characters" onClick={() => setClaims(true)}><IconUsers size={17} /></IconButton>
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

            <div className="flex-1 flex min-h-0">
                <main className="flex-1 flex flex-col min-w-0">
                    <div className="lg:hidden"><PhoneStrip onOpen={() => setSheet(true)} /></div>
                    {loading ? (
                        <div className="flex-1 flex items-center justify-center text-dim"><Spinner size={22} /></div>
                    ) : items.length === 0 ? (
                        <SessionIntro onPick={say} />
                    ) : (
                        <Transcript />
                    )}
                    <ClaimBar />
                    <Composer onOpenClaims={() => setClaims(true)} />
                </main>
                <aside className="hidden lg:block w-[360px] xl:w-[400px] shrink-0 border-l border-line overflow-y-auto p-3 bg-bg">
                    <TablePanel onOpenCharacter={openCharacter} />
                </aside>
            </div>

            {sheet && <PanelSheet onClose={() => setSheet(false)} onOpenCharacter={openCharacter} />}
            {settings && <TableSettings onClose={() => setSettingsOpen(false)} />}
            {claims && <ClaimDialog onClose={() => setClaims(false)} />}
            {character && (
                <Drawer label={`${character.name}'s character sheet`} onClose={() => setCharacterId(null)}>
                    <div className="flex items-center gap-2 px-3 h-12 border-b border-line shrink-0">
                        <IconButton label="Close" onClick={() => setCharacterId(null)}><IconX /></IconButton>
                        <span className="flex-1 font-display text-ink truncate">{character.name}</span>
                        <Link to={`/characters/${character.id}`} className="text-xs text-accent hover:underline px-2">Edit</Link>
                    </div>
                    <div className="flex-1 overflow-y-auto">
                        <CharacterSheet character={character} dying={dyingPCs?.[character.id]} />
                    </div>
                </Drawer>
            )}
        </div>
    );
}
