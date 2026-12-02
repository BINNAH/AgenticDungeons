/**
 * Unified, sectioned Settings modal accessible from every screen.
 * Desktop uses a left section rail; mobile uses top tabs.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { DiceAppearanceSettings } from '../dice/DiceAppearanceSettings';
import { navigate } from '../router';
import { useApp } from '../store/app';
import { browserPlayer, myCharacterIds, usePlay } from '../store/play';
import { useSettings, type BattleRollAdvance, type DiceMode, type PlayerVoiceMode } from '../store/settings';
import { IconDice, IconRefresh, IconSettings, IconVolume, IconX } from './icons';
import { openServerRestartModal, useServerControlInfo } from './ServerControl';
import { Button, cx, IconButton, Toggle } from './ui';
import './settings-modal.css';

export type SettingsSection = 'audio' | 'dice' | 'general';

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
    { id: 'audio', label: 'Audio', icon: <IconVolume size={16} /> },
    { id: 'dice', label: 'Dice', icon: <IconDice size={16} /> },
    { id: 'general', label: 'General', icon: <IconSettings size={16} /> },
];

const useSettingsModal = create<{ open: boolean; section: SettingsSection }>(() => ({
    open: false,
    section: 'audio',
}));

export function openSettings(section?: SettingsSection): void {
    useSettingsModal.setState(prev => ({ open: true, section: section ?? prev.section }));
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
            ? 'Voice is off for this campaign (campaign settings).'
            : 'Hear narration and NPC dialogue on this device.';

    return (
        <div className="settings-section">
            <div className="settings-section-header">
                <h3>Audio</h3>
                <p>Voice narration and sound effects on this device.</p>
            </div>
            <div>
                <SettingRow
                    label="DM and NPC voices"
                    hint={dmVoiceHint}
                    control={<Toggle label="DM voice" checked={s.voice} onChange={v => { s.set({ voice: v }); if (v) browserPlayer.unlock(); }} />}
                />
                <SettingRow
                    label="Player voices"
                    hint="Hear each player in their character’s selected voice. Out-of-character messages stay silent."
                    control={
                        <select
                            aria-label="Player voices"
                            value={s.playerVoice}
                            onChange={e => { s.set({ playerVoice: e.target.value as PlayerVoiceMode }); browserPlayer.unlock(); }}
                            className="bg-bg border border-line rounded-lg px-2.5 py-1.5 text-sm text-ink"
                        >
                            <option value="dialogue">Dialogue only</option>
                            <option value="whole">Whole message</option>
                            <option value="off">Off</option>
                        </select>
                    }
                />
                <SettingRow
                    label="Hear my character"
                    hint="Play your own submitted dialogue on this device too."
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
            <div className="pt-2">
                <a href="/diceroll" target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline">
                    Open dice playground ↗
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
    const campaignId = usePlay(st => st.campaignId);
    const serverInfo = useServerControlInfo();

    return (
        <div className="settings-section">
            <div className="settings-section-header">
                <h3>General</h3>
                <p>Table pacing, campaign shortcuts, and server controls.</p>
            </div>
            <div>
                <SettingRow
                    label="After battle rolls"
                    hint="Pause with a Continue button after each combat roll, or advance automatically."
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
                {campaignId && (
                    <SettingRow
                        label="Campaign settings"
                        hint="Manage the party, narrator voice, and campaign details."
                        control={
                            <Button size="sm" tone="neutral" onClick={() => { closeSettings(); navigate(`/campaigns/${campaignId}`); }}>
                                Open →
                            </Button>
                        }
                    />
                )}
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

export function SettingsModalContent({ section, onSection, onClose }: {
    section: SettingsSection;
    onSection: (section: SettingsSection) => void;
    onClose: () => void;
}) {
    const titleId = useId();
    const panelId = useId();

    return (
        <div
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
                    {SECTIONS.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            role="tab"
                            id={`${panelId}-tab-${item.id}`}
                            aria-selected={section === item.id}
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
                    aria-labelledby={`${panelId}-tab-${section}`}
                    className="settings-pane"
                >
                    {section === 'audio' && <AudioSection />}
                    {section === 'dice' && <DiceSection />}
                    {section === 'general' && <GeneralSection />}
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
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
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
            <SettingsModalContent section={section} onSection={onSection} onClose={onClose} />
        </div>,
        document.body,
    );
}

/** App-wide settings modal host. */
export function SettingsHost() {
    const { open, section } = useSettingsModal();
    if (!open) return null;
    return (
        <SettingsModalDialog
            section={section}
            onSection={next => useSettingsModal.setState({ section: next })}
            onClose={closeSettings}
        />
    );
}
