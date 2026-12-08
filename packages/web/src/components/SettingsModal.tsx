/**
 * Unified, sectioned Settings modal accessible from every screen.
 * Desktop uses a left section rail; mobile uses top tabs.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { DiceAppearanceSettings } from '../dice/DiceAppearanceSettings';
import { api } from '../lib/api';
import type { CampaignDetail, PartyMember } from '../lib/types';
import { navigate } from '../router';
import { attempt, useApp } from '../store/app';
import { browserPlayer, myCharacterIds, usePlay } from '../store/play';
import { useSettings, type BattleRollAdvance, type DiceMode, type DmThinkingMode, type VoiceInputMode } from '../store/settings';
import { CampaignAllySettings, CampaignPartyManager, CampaignVoiceSettings, EditCampaignModal } from './CampaignManagement';
import { CampaignPortraitSettings } from './CampaignPortraitSettings';
import { IconDice, IconEdit, IconLayers, IconMap, IconPin, IconRefresh, IconSettings, IconTrash, IconVolume, IconX } from './icons';
import { ProviderConfigSection, ProviderSetupWizardModal, useProviderConfigAvailable } from './ProviderSetup';
import { openServerRestartModal, useServerControlInfo } from './ServerControl';
import { Button, confirmDialog, cx, formatDate, IconButton, SectionTitle, Spinner, Toggle } from './ui';
import './settings-modal.css';

export type SettingsSection = 'audio' | 'dice' | 'providers' | 'general' | 'campaign';

const BASE_SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
    { id: 'audio', label: 'Audio', icon: <IconVolume size={16} /> },
    { id: 'dice', label: 'Dice', icon: <IconDice size={16} /> },
    { id: 'general', label: 'General', icon: <IconSettings size={16} /> },
];

const PROVIDERS_SECTION: { id: SettingsSection; label: string; icon: ReactNode } = {
    id: 'providers',
    label: 'Providers',
    icon: <IconLayers size={16} />,
};

const CAMPAIGN_SECTION: { id: SettingsSection; label: string; icon: ReactNode } = {
    id: 'campaign',
    label: 'Campaign',
    icon: <IconMap size={16} />,
};

const useSettingsModal = create<{ open: boolean; section: SettingsSection }>(() => ({
    open: false,
    section: 'audio',
}));

export function openSettings(section?: SettingsSection): void {
    useSettingsModal.setState(prev => {
        const next = section ?? prev.section;
        return {
            open: true,
            section: next === 'campaign' && !usePlay.getState().campaignId ? 'audio' : next,
        };
    });
}

export function closeSettings(): void {
    useSettingsModal.setState({ open: false });
}

function SettingRow({ label, hint, control }: { label: string; hint: string; control: ReactNode }) {
    return (
        <div className="flex items-center gap-3 py-3 border-b border-line last:border-0">
            <div className="flex-1 min-w-0">
                <div className="text-sm text-ink">{label}</div>
                <div className="text-[11px] text-dim mt-0.5">{hint}</div>
            </div>
            <div className="shrink-0">{control}</div>
        </div>
    );
}

function AudioSection() {
    const s = useSettings();
    const status = useApp(st => st.status);
    const sessionId = usePlay(st => st.sessionId);
    const ttsEnabled = usePlay(st => st.ttsEnabled);

    const dmVoiceHint = !status?.tts.enabled
        ? 'Voice is off on the server (TTS_PROVIDER).'
        : sessionId && !ttsEnabled
            ? 'Voice is off for this campaign (see the Campaign tab).'
            : 'Hear narration and NPC dialogue on this device.';

    return (
        <div className="settings-section">
            <div className="settings-section-header">
                <h3>Audio</h3>
                <p>Voice input, narration, and sound effects on this device.</p>
            </div>
            <div>
                <div className="py-3 border-b border-line">
                    <label htmlFor="voice-input-mode" className="block text-sm text-ink">Voice input mode</label>
                    <p className="text-[11px] text-dim mt-0.5">Tap the mic to speak, or hold it and release to finish.</p>
                    <select id="voice-input-mode" value={s.voiceInputMode}
                        onChange={e => s.set({ voiceInputMode: e.target.value as VoiceInputMode })}
                        className="mt-2 max-w-full bg-bg border border-line rounded-lg px-2.5 py-1.5 text-sm text-ink">
                        <option value="review">Review before sending</option>
                        <option value="auto">Send automatically after speaking</option>
                    </select>
                </div>
                <SettingRow label="Spacebar push-to-talk" hint="Hold Space to speak when you aren’t typing or using another control. Release to finish."
                    control={<Toggle label="Spacebar push-to-talk" checked={s.pushToTalkKey} onChange={v => s.set({ pushToTalkKey: v })} />} />
                <SettingRow
                    label="DM and NPC voices"
                    hint={dmVoiceHint}
                    control={<Toggle label="DM voice" checked={s.voice} onChange={v => { s.set({ voice: v }); if (v) browserPlayer.unlock(); }} />}
                />
                <SettingRow
                    label="Player voices"
                    hint="Hear each player’s messages in their character’s selected voice."
                    control={<Toggle label="Player voices" checked={s.playerVoice} onChange={v => { s.set({ playerVoice: v }); if (v) browserPlayer.unlock(); }} />}
                />
                <SettingRow
                    label="Hear my character"
                    hint="Play your own messages on this device too."
                    control={<Toggle label="Hear my character" checked={s.hearSelf} onChange={v => s.set({ hearSelf: v })} />}
                />
                <SettingRow
                    label="Sound effects"
                    hint="Dice, hits, and fanfares."
                    control={<Toggle label="Sound effects" checked={s.sfx} onChange={v => s.set({ sfx: v })} />}
                />
            </div>
        </div>
    );
}

function DiceSection() {
    const s = useSettings();
    const me = useApp(st => st.me);
    const sessionId = usePlay(st => st.sessionId);
    const party = usePlay(st => st.party);
    const players = usePlay(st => st.players);

    const sessionOwned = sessionId ? party.filter(c => myCharacterIds(players).includes(c.id)) : [];
    const characters = sessionOwned.length > 0 ? sessionOwned : me ? [me] : [];
    const [selectedId, setSelectedId] = useState<string | null>(characters[0]?.id ?? null);
    const active = characters.find(c => c.id === selectedId) ?? characters[0] ?? null;

    const playbackControls = (
        <div>
            <SettingRow
                label="Dice & battle animations"
                hint="3D dice, then the result. Quick speeds up rolls; Instant skips animation."
                control={
                    <select
                        aria-label="Dice animations"
                        value={s.dice}
                        onChange={e => s.set({ dice: e.target.value as DiceMode })}
                        className="bg-bg border border-line rounded-lg px-2.5 py-1.5 text-sm text-ink"
                    >
                        <option value="full">Cinematic</option>
                        <option value="quick">Quick</option>
                        <option value="off">Instant</option>
                    </select>
                }
            />
            <div className="pt-2 flex flex-wrap gap-x-4 gap-y-2">
                <a href="/diceroll" target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline">
                    Open dice playground ↗
                </a>
                <a href="/initiative-preview" target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline">
                    Compare initiative designs ↗
                </a>
            </div>
        </div>
    );

    return (
        <div className="settings-section-dice">
            {characters.length > 1 && (
                <div className="settings-character-switcher" role="group" aria-label="Choose character">
                    {characters.map(c => (
                        <button
                            key={c.id}
                            type="button"
                            aria-pressed={active?.id === c.id}
                            onClick={() => setSelectedId(c.id)}
                            className={cx(
                                'px-3 py-1 rounded-full border text-xs font-medium transition-colors',
                                active?.id === c.id
                                    ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                    : 'bg-bg border-line text-dim hover:text-ink',
                            )}
                        >
                            {c.name}
                        </button>
                    ))}
                </div>
            )}
            {active ? (
                <DiceAppearanceSettings
                    key={active.id}
                    character={active}
                    showHeading={false}
                    extraControls={playbackControls}
                    onChanged={updated => {
                        if (updated.id === useApp.getState().me?.id) useApp.getState().chooseCharacter(updated);
                    }}
                />
            ) : (
                <div className="space-y-4">
                    <div className="rounded-xl border border-line bg-bg/50 px-4 py-3 text-xs text-dim">
                        Choose a character to customize their dice color and rolling tray.
                    </div>
                    {playbackControls}
                </div>
            )}
        </div>
    );
}

function GeneralSection() {
    const s = useSettings();
    const serverInfo = useServerControlInfo();

    return (
        <div className="settings-section">
            <div className="settings-section-header">
                <h3>General</h3>
                <p>Table pacing, chat display, and server controls.</p>
            </div>
            <div>
                <SettingRow
                    label="DM thinking"
                    hint="Show the DM’s behind-the-scenes reasoning on each turn."
                    control={
                        <select
                            aria-label="DM thinking"
                            value={s.dmThinking}
                            onChange={e => s.set({ dmThinking: e.target.value as DmThinkingMode })}
                            className="bg-bg border border-line rounded-lg px-2.5 py-1.5 text-sm text-ink"
                        >
                            <option value="hidden">Hidden</option>
                            <option value="collapsed">Collapsed</option>
                            <option value="expanded">Expanded</option>
                        </select>
                    }
                />
                <SettingRow
                    label="After battle rolls"
                    hint="Continue after four seconds; hover, focus, or tap Pause timer to read longer. You can also choose to always wait."
                    control={
                        <select
                            aria-label="After battle rolls"
                            value={s.battleRollAdvance}
                            onChange={e => s.set({ battleRollAdvance: e.target.value as BattleRollAdvance })}
                            className="bg-bg border border-line rounded-lg px-2.5 py-1.5 text-sm text-ink"
                        >
                            <option value="confirm">Wait to continue</option>
                            <option value="auto">Auto-continue</option>
                        </select>
                    }
                />
            </div>

            {serverInfo && (
                <div className="mt-6 pt-5 border-t border-line">
                    <div className="rounded-xl border border-red-500/25 bg-red-500/[0.06] p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                        <div className="flex-1 min-w-0">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-red-300/80 mb-1">Server</div>
                            <div className="text-sm font-medium text-ink">Restart server</div>
                            <p className="text-[11px] text-dim mt-0.5">
                                Reload server code and settings. Everyone will briefly disconnect; saved campaigns and characters stay in place.
                            </p>
                        </div>
                        <Button
                            tone="red"
                            size="sm"
                            className="shrink-0 self-start sm:self-center"
                            onClick={() => { closeSettings(); openServerRestartModal(); }}
                        >
                            <IconRefresh size={14} />
                            Restart server
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}

function CampaignSection({ campaignId, onClose }: { campaignId: string; onClose: () => void }) {
    const campaignName = usePlay(st => st.campaignName);
    const refreshParty = usePlay(st => st.refreshParty);
    const loadCampaigns = useApp(st => st.loadCampaigns);

    const [detail, setDetail] = useState<CampaignDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);

    const load = useCallback(() => {
        let cancelled = false;
        api.campaign(campaignId).then(d => {
            if (cancelled) return;
            setDetail(d);
            setError(null);
        }).catch(err => {
            if (!cancelled) setError((err as Error).message);
        });
        return () => { cancelled = true; };
    }, [campaignId]);

    useEffect(load, [load]);

    const handlePartyChange = (characters: PartyMember[]) => {
        setDetail(d => d && { ...d, characters });
        if (usePlay.getState().campaignId === campaignId) usePlay.setState({ party: characters });
        void loadCampaigns();
    };

    const handleTtsChange = (tts: CampaignDetail['tts']) => {
        setDetail(d => d && { ...d, tts });
        if (usePlay.getState().campaignId === campaignId) usePlay.setState({ ttsEnabled: tts.enabled });
    };

    const handleGameStateChange = (gameState: CampaignDetail['gameState']) => {
        setDetail(d => d && { ...d, gameState });
        if (usePlay.getState().campaignId === campaignId) usePlay.setState({ gameState });
    };

    const handleDelete = async () => {
        if (!detail) return;
        const { campaign } = detail;
        if (!await confirmDialog(<>Delete <b>{campaign.name}</b> and its conversation history? Characters stay in your library.</>, { confirmLabel: 'Delete campaign', danger: true })) return;
        if (await attempt(() => api.deleteCampaign(campaign.id))) {
            onClose();
            void loadCampaigns();
            navigate('/campaigns');
        }
    };

    return (
        <div className="settings-section space-y-6">
            <div className="settings-section-header flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <h3>{detail?.campaign.name || campaignName || 'Campaign'}</h3>
                    <p>Manage this campaign’s details, party, portraits, and narrator voice.</p>
                </div>
                {detail && (
                    <Button size="sm" tone="neutral" className="shrink-0" onClick={() => setEditing(true)}>
                        <IconEdit size={13} /> Edit details
                    </Button>
                )}
            </div>

            {error ? (
                <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200 flex items-center gap-3">
                    <span className="flex-1">Couldn’t load campaign settings. {error}</span>
                    <Button size="sm" onClick={() => { setError(null); load(); }}>Retry</Button>
                </div>
            ) : !detail ? (
                <div role="status" className="py-10 flex items-center justify-center gap-2 text-xs text-dim">
                    <Spinner size={18} /> Loading campaign…
                </div>
            ) : (
                <>
                    {(detail.scene || detail.campaign.setting) && (
                        <div className="rounded-xl bg-bg/50 border border-line px-4 py-3 space-y-1.5">
                            {detail.scene && (
                                <div className="text-xs text-gold inline-flex items-center gap-1">
                                    <IconPin size={12} />
                                    {detail.scene.adventure !== detail.campaign.name && `${detail.scene.adventure} · `}
                                    {detail.scene.location.name}
                                </div>
                            )}
                            {detail.campaign.setting && (
                                <p className="text-xs text-dim leading-relaxed whitespace-pre-wrap line-clamp-4">{detail.campaign.setting}</p>
                            )}
                            <div className="flex flex-wrap gap-x-3 gap-y-1 pt-0.5 text-[11px] text-dim/80">
                                <span>{detail.characters.length} in the party</span>
                                <span>Started {formatDate(detail.campaign.created_at)}</span>
                            </div>
                        </div>
                    )}

                    <section>
                        <SectionTitle>Party</SectionTitle>
                        <CampaignPartyManager
                            campaignId={detail.campaign.id}
                            party={detail.characters}
                            live={detail.live}
                            onPartyChange={handlePartyChange}
                            onNavigate={onClose}
                        />
                    </section>

                    <section>
                        <SectionTitle>AI allies</SectionTitle>
                        <CampaignAllySettings detail={detail} onChange={handleGameStateChange} />
                    </section>

                    <section>
                        <SectionTitle>Portraits</SectionTitle>
                        <CampaignPortraitSettings campaignId={campaignId} initial={detail.campaignPortraits} />
                    </section>

                    <section>
                        <SectionTitle>Voice</SectionTitle>
                        <CampaignVoiceSettings detail={detail} onChange={handleTtsChange} />
                    </section>

                    <div className="pt-4 border-t border-line">
                        <div className="rounded-xl border border-red-500/25 bg-red-500/[0.06] p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                            <div className="flex-1 min-w-0">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-red-300/80 mb-1">Danger zone</div>
                                <div className="text-sm font-medium text-ink">Delete campaign</div>
                                <p className="text-[11px] text-dim mt-0.5">
                                    Remove this campaign and its conversation history. Characters stay in your library.
                                </p>
                            </div>
                            <Button
                                tone="red"
                                size="sm"
                                className="shrink-0 self-start sm:self-center"
                                onClick={handleDelete}
                            >
                                <IconTrash size={14} />
                                Delete campaign
                            </Button>
                        </div>
                    </div>

                    {editing && (
                        <EditCampaignModal
                            detail={detail}
                            onClose={() => setEditing(false)}
                            onSaved={() => {
                                load();
                                void refreshParty();
                                void loadCampaigns();
                            }}
                        />
                    )}
                </>
            )}
        </div>
    );
}

export function SettingsModalContent({ section, onSection, onClose, dialogRef }: {
    section: SettingsSection;
    onSection: (section: SettingsSection) => void;
    onClose: () => void;
    dialogRef?: RefObject<HTMLDivElement | null>;
}) {
    const titleId = useId();
    const panelId = useId();
    const campaignId = usePlay(st => st.campaignId);
    const providersAvailable = useProviderConfigAvailable();
    const sections = [
        ...BASE_SECTIONS.slice(0, 2),
        ...(providersAvailable ? [PROVIDERS_SECTION] : []),
        ...BASE_SECTIONS.slice(2),
        ...(campaignId ? [CAMPAIGN_SECTION] : []),
    ];
    const activeSection: SettingsSection =
        (section === 'campaign' && !campaignId) || (section === 'providers' && !providersAvailable)
            ? 'audio'
            : section;

    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="settings-dialog anim-sheet-up sm:anim-pop-in"
        >
            <div className="settings-header">
                <h2 id={titleId} className="flex-1 font-display text-lg text-ink">Settings</h2>
                <IconButton label="Close" onClick={onClose}><IconX /></IconButton>
            </div>
            <div className="settings-body">
                <div className="settings-nav" role="tablist" aria-label="Settings sections">
                    {sections.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            role="tab"
                            id={`${panelId}-tab-${item.id}`}
                            aria-selected={activeSection === item.id}
                            aria-controls={`${panelId}-panel`}
                            className="settings-nav-item"
                            onClick={() => onSection(item.id)}
                        >
                            {item.icon}
                            <span>{item.label}</span>
                        </button>
                    ))}
                </div>
                <div
                    id={`${panelId}-panel`}
                    role="tabpanel"
                    aria-labelledby={`${panelId}-tab-${activeSection}`}
                    className="settings-pane"
                >
                    {activeSection === 'audio' && <AudioSection />}
                    {activeSection === 'dice' && <DiceSection />}
                    {activeSection === 'providers' && providersAvailable && <ProviderConfigSection onClose={onClose} />}
                    {activeSection === 'general' && <GeneralSection />}
                    {activeSection === 'campaign' && campaignId && <CampaignSection campaignId={campaignId} onClose={onClose} />}
                </div>
            </div>
        </div>
    );
}

function SettingsModalDialog({ section, onSection, onClose }: {
    section: SettingsSection;
    onSection: (section: SettingsSection) => void;
    onClose: () => void;
}) {
    const dialogRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const dialogs = document.querySelectorAll('[role="dialog"]');
            if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== dialogRef.current) return;
            onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    useEffect(() => {
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = prev; };
    }, []);

    return createPortal(
        <div className="settings-overlay">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px] anim-fade-in" onClick={onClose} />
            <SettingsModalContent section={section} onSection={onSection} onClose={onClose} dialogRef={dialogRef} />
        </div>,
        document.body,
    );
}

/** App-wide settings modal host (also mounts the guided provider setup wizard). */
export function SettingsHost() {
    const { open, section } = useSettingsModal();
    return (
        <>
            {open && (
                <SettingsModalDialog
                    section={section}
                    onSection={next => useSettingsModal.setState({ section: next })}
                    onClose={closeSettings}
                />
            )}
            <ProviderSetupWizardModal />
        </>
    );
}
