/**
 * Inline voice editor for the Dungeon Master, NPCs, and party characters:
 * pick a voice, adjust per-speaker talking speed, customize baseline delivery
 * style (for instruction-capable providers like Qwen3-TTS), and audition live.
 */
import { useEffect, useState } from 'react';
import { IconPlay, IconSettings, IconStop } from '../components/icons';
import { Button, cx, Modal, Spinner } from '../components/ui';
import { api } from '../lib/api';
import type { TtsVoice, VoiceSettings } from '../lib/types';
import { useApp } from '../store/app';
import { browserPlayer, usePlay } from '../store/play';

const DM_PRESETS = [
    { label: 'Brisk', value: 'Brisk, engaging conversational tabletop pace' },
    { label: 'Storyteller', value: 'Warm, vivid tabletop storyteller, steady pace' },
    { label: 'Dark & eerie', value: 'Low, atmospheric, slightly hushed dark fantasy pace' },
    { label: 'Energetic', value: 'Fast, lively, punchy adventure narration' },
];

const NPC_PRESETS = [
    { label: 'Brisk', value: 'Brisk, conversational pace' },
    { label: 'Gruff', value: 'Gruff, clipped, impatient' },
    { label: 'Warm', value: 'Warm, lively, friendly' },
    { label: 'Hushed', value: 'Quiet, cautious, hushed' },
];

function voiceLabel(v: TtsVoice): string {
    const meta = [v.accent, v.gender].filter(Boolean).join(' · ');
    return meta ? `${v.name} (${meta})` : v.name;
}

export function VoiceEditorModal({ campaignId, speaker, onClose, onSaved }: {
    campaignId: string;
    /** Speaker name, or null for the Dungeon Master narrator. */
    speaker: string | null;
    onClose: () => void;
    onSaved?: (settings: VoiceSettings) => void;
}) {
    const toast = useApp(s => s.toast);
    const stopNarration = usePlay(s => s.stopNarration);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [voices, setVoices] = useState<TtsVoice[]>([]);
    const [initial, setInitial] = useState<VoiceSettings | null>(null);

    const [voice, setVoice] = useState('');
    const [speed, setSpeed] = useState(1);
    const [style, setStyle] = useState('');

    const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'playing'>('idle');

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        Promise.all([api.voices(), api.voiceSettings(campaignId, speaker)])
            .then(([voiceList, current]) => {
                if (cancelled) return;
                setVoices(voiceList.voices);
                setInitial(current);
                setVoice(current.voice);
                setSpeed(current.speed);
                setStyle(current.style);
                setLoading(false);
            })
            .catch(err => {
                if (cancelled) return;
                setError((err as Error).message);
                setLoading(false);
            });
        return () => {
            cancelled = true;
            browserPlayer.stop();
        };
    }, [campaignId, speaker]);

    const isDm = speaker === null;
    const title = isDm ? 'Dungeon Master voice' : `${initial?.speaker ?? speaker}'s voice`;
    const presets = isDm ? DM_PRESETS : NPC_PRESETS;

    const handlePreview = async () => {
        if (previewState === 'playing') {
            browserPlayer.stop();
            setPreviewState('idle');
            return;
        }
        if (previewState === 'loading' || !initial) return;
        stopNarration();
        browserPlayer.unlock();
        setPreviewState('loading');
        setError(null);
        try {
            const sampleText = isDm
                ? 'The iron door groans open. Cold air spills out. Something shifts in the dark.'
                : 'Keep your voice down and your steel ready. Trouble is closer than you think.';
            const { url, speed: playSpeed } = await api.previewVoice(campaignId, {
                voice: voice || initial.defaultVoice,
                style: initial.supportsInstructions ? style : undefined,
                speed,
                text: sampleText,
            });
            setPreviewState('playing');
            browserPlayer.play(url, () => setPreviewState('idle'), playSpeed);
        } catch (err) {
            setPreviewState('idle');
            setError((err as Error).message);
        }
    };

    const handleSave = async () => {
        if (!initial || saving) return;
        setSaving(true);
        setError(null);
        try {
            const updated = await api.updateVoiceSettings(campaignId, {
                speaker: initial.speaker,
                voice: voice || null,
                speed,
                style: initial.supportsInstructions ? style : undefined,
            });
            toast(isDm ? 'Saved Dungeon Master voice for all campaigns' : `Saved ${updated.speaker}'s voice`, 'success');
            onSaved?.(updated);
            onClose();
        } catch (err) {
            setError((err as Error).message);
            setSaving(false);
        }
    };

    return (
        <Modal
            title={title}
            onClose={onClose}
            footer={
                <>
                    <Button tone="ghost" onClick={onClose}>Cancel</Button>
                    <Button tone="amber" onClick={handleSave} disabled={loading || saving || !initial}>
                        {saving ? 'Saving…' : isDm ? 'Save for all campaigns' : 'Save'}
                    </Button>
                </>
            }
        >
            {loading ? (
                <div className="py-8 flex justify-center text-dim"><Spinner size={20} /></div>
            ) : !initial ? (
                <p className="text-sm text-red-300 py-2">{error ?? 'Could not load voice settings.'}</p>
            ) : (
                <div className="space-y-4">
                    {error && <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</p>}
                    {isDm && <p className="text-xs text-dim">Voice, speed, and style are saved for all campaigns on this server, across devices and restarts.</p>}

                    {/* Voice picker */}
                    <div>
                        <label className="block text-xs font-medium text-dim mb-1.5">Voice</label>
                        <div className="flex items-center gap-2">
                            <select
                                value={voice}
                                onChange={e => setVoice(e.target.value)}
                                className="flex-1 min-w-0 bg-bg border border-line rounded-xl px-3 py-2 text-sm text-ink focus:outline-none focus:border-accent"
                            >
                                {isDm && !voices.some(v => v.id === voice) && voice && (
                                    <option value={voice}>{voice}</option>
                                )}
                                {voices.map(v => (
                                    <option key={v.id} value={v.id}>{voiceLabel(v)}</option>
                                ))}
                            </select>
                            <Button
                                type="button"
                                size="sm"
                                onClick={handlePreview}
                                disabled={previewState === 'loading'}
                                className="shrink-0"
                            >
                                {previewState === 'loading' ? (
                                    <Spinner size={13} />
                                ) : previewState === 'playing' ? (
                                    <IconStop size={13} />
                                ) : (
                                    <IconPlay size={13} />
                                )}
                                {previewState === 'playing' ? 'Stop' : 'Preview'}
                            </Button>
                        </div>
                    </div>

                    {/* Talking speed slider */}
                    <div>
                        <div className="flex items-center justify-between mb-1.5">
                            <label className="text-xs font-medium text-dim">Talking speed</label>
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-mono text-gold font-semibold">{speed.toFixed(2)}×</span>
                                {speed !== 1 && (
                                    <button
                                        type="button"
                                        onClick={() => setSpeed(1)}
                                        className="text-[11px] text-dim hover:text-ink underline"
                                    >
                                        Reset
                                    </button>
                                )}
                            </div>
                        </div>
                        <input
                            type="range"
                            min={0.75}
                            max={1.5}
                            step={0.05}
                            value={speed}
                            onChange={e => setSpeed(Number(e.target.value))}
                            aria-label="Talking speed"
                            className="w-full accent-gold cursor-pointer"
                        />
                        <div className="flex justify-between text-[10px] text-dim/80 mt-0.5">
                            <span>0.75× Slower</span>
                            <span>1.0×</span>
                            <span>1.5× Faster</span>
                        </div>
                    </div>

                    {/* Baseline style / pace prompt */}
                    {initial.supportsInstructions && (
                        <div>
                            <div className="flex items-center justify-between mb-1.5">
                                <label className="text-xs font-medium text-dim">Baseline pace &amp; style</label>
                                {style !== initial.defaultStyle && (
                                    <button
                                        type="button"
                                        onClick={() => setStyle(initial.defaultStyle)}
                                        className="text-[11px] text-dim hover:text-ink underline"
                                    >
                                        Default
                                    </button>
                                )}
                            </div>
                            <input
                                type="text"
                                value={style}
                                onChange={e => setStyle(e.target.value)}
                                maxLength={240}
                                placeholder={isDm ? initial.defaultStyle : 'e.g. gruff, clipped, fast-talking'}
                                className="w-full bg-bg border border-line rounded-xl px-3 py-2 text-sm text-ink placeholder:text-dim/60 focus:outline-none focus:border-accent"
                            />
                            <div className="flex flex-wrap gap-1.5 mt-2">
                                {presets.map(p => (
                                    <button
                                        key={p.label}
                                        type="button"
                                        onClick={() => setStyle(p.value)}
                                        className={cx(
                                            'px-2 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer',
                                            style.trim() === p.value
                                                ? 'border-gold/60 bg-gold/15 text-gold'
                                                : 'border-line bg-surface2/60 text-dim hover:text-ink hover:border-line',
                                        )}
                                    >
                                        {p.label}
                                    </button>
                                ))}
                            </div>
                            <p className="text-[11px] text-dim/80 mt-1.5">
                                Combined with the DM&rsquo;s per-line acting cues on every beat.
                            </p>
                        </div>
                    )}
                </div>
            )}
        </Modal>
    );
}

/** Small gear icon button that opens the voice editor for the DM or a character. */
export function VoiceSettingsButton({ speaker, campaignId: campaignIdProp, subtle, className }: {
    /** Speaker name, or null for the Dungeon Master narrator. */
    speaker: string | null;
    campaignId?: string | null;
    subtle?: boolean;
    className?: string;
}) {
    const serverVoice = useApp(s => !!s.status?.tts.enabled);
    const playCampaignId = usePlay(s => s.campaignId);
    const campaignId = campaignIdProp ?? playCampaignId;
    const [open, setOpen] = useState(false);

    if (!serverVoice || !campaignId) return null;

    const label = speaker ? `Edit ${speaker}'s voice` : 'Edit Dungeon Master voice';
    return (
        <>
            <button
                type="button"
                onClick={e => { e.stopPropagation(); setOpen(true); }}
                aria-label={label}
                title={label}
                className={cx(
                    'inline-flex items-center justify-center w-6 h-6 rounded-full transition-opacity cursor-pointer',
                    subtle
                        ? 'text-dim hover:text-gold hover:bg-surface2/80 opacity-60 sm:opacity-0 sm:group-hover/dialogue:opacity-100 sm:group-hover/member:opacity-100 focus-visible:opacity-100'
                        : 'text-dim/80 hover:text-gold hover:bg-surface2/80',
                    className,
                )}
            >
                <IconSettings size={13} />
            </button>
            {open && (
                <VoiceEditorModal
                    campaignId={campaignId}
                    speaker={speaker}
                    onClose={() => setOpen(false)}
                />
            )}
        </>
    );
}
