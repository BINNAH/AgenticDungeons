/**
 * Two-step character creation:
 *   1. Choose Your Legend — visual RPG class cards with custom crests, role
 *      meters, and one-tap Instant Play.
 *   2. Portrait Studio & Living Bio — paint portraits & expressions right away
 *      while personalizing name, heritage, appearance chips, backstory hooks,
 *      voice, and optional ability score tweaks. Jumping in never blocks on
 *      portrait generation.
 */
import { useEffect, useState } from 'react';
import type { FightingStyle } from '@agentic-dungeons/engine';
import { CHARACTER_CREATION_NOTE, getCreationClass } from '@agentic-dungeons/engine/character-options';
import {
    IconAlert, IconBack, IconChevronRight, IconDice, IconHeart, IconImage, IconPlay, IconShield, IconSparkle,
} from '../components/icons';
import { AbilityPicker, type Method } from '../components/sheet/Abilities';
import { ClassCrest } from '../components/sheet/ClassCrest';
import { FightingStylePicker } from '../components/sheet/FightingStylePicker';
import { describePortraitProgress, PortraitGallery, usePortraits } from '../components/sheet/Portraits';
import { PageHeader } from '../components/shell';
import { Button, cx, inputClass, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { suggestAppearance } from '../lib/appearance';
import {
    ABILITY_HINTS, classProfile, composeAppearanceWithChips, CREATION_CLASS_PROFILES, LOOK_CHIPS, previewAc,
    randomHeroName, type CreationClassProfile,
} from '../lib/character-creation';
import { uniqueHeroName } from '../lib/premade-heroes';
import {
    ABILITIES, CLASSES, classInfo, GENDERS, modifier, previewHp, RACES, rollScores, signed, suggestStats,
} from '../lib/rules';
import type { CharacterStats, CharacterView, TtsVoice } from '../lib/types';
import { navigate } from '../router';
import { attempt, useApp } from '../store/app';

export type CreationStage = 'select' | 'studio';

const LOCKED_CLASSES = CLASSES.filter(c => !getCreationClass(c.name));

/** Portrait display wired to live WebSocket progress once a draft character exists. */
function DraftPortraitCanvas({
    character,
    fallbackClass,
    fallbackName,
    fallbackSub,
}: {
    character: CharacterView;
    fallbackClass: string;
    fallbackName: string;
    fallbackSub: string;
}) {
    const portraits = usePortraits(character.id);
    const progress = useApp(s => s.portraits[character.id]);
    const running = !!progress || character.portraitsGenerating;
    const hasPortrait = !!character.portraitUrl || portraits.some(p => p.key === 'main');

    if (hasPortrait) {
        return <PortraitGallery character={character} portraits={portraits} progress={progress} />;
    }

    const view = running ? describePortraitProgress(progress) : null;
    const profile = classProfile(fallbackClass);

    return (
        <div
            className={cx(
                'w-48 h-52 sm:w-56 sm:h-60 mx-auto rounded-2xl border-2 flex flex-col items-center justify-center gap-3 text-center px-5 bg-gradient-to-b',
                running ? 'border-violet-400/60 shadow-lg shadow-violet-950/40' : 'border-dashed border-line',
                profile?.cardGradient ?? 'from-surface2/80 to-surface',
            )}
        >
            {running ? (
                <>
                    <Spinner size={28} className="text-violet-300" />
                    <div className="w-full space-y-1.5">
                        <div className="text-xs font-semibold text-ink truncate">{view?.label ?? 'Painting portrait…'}</div>
                        <div className="h-1.5 rounded-full bg-black/45 overflow-hidden">
                            <div
                                className="h-full bg-violet-400 rounded-full transition-all duration-300"
                                style={{ width: `${view?.percent ?? 10}%` }}
                            />
                        </div>
                        {view?.counter && <div className="text-[10px] font-mono text-dim tabular-nums">{view.counter}</div>}
                    </div>
                </>
            ) : (
                <>
                    <div className="w-16 h-16 rounded-2xl bg-black/35 border border-white/10 flex items-center justify-center shadow-inner">
                        <ClassCrest className={fallbackClass} size={48} />
                    </div>
                    <div className="space-y-0.5">
                        <div className="font-display text-base text-ink truncate max-w-[180px]">{fallbackName || 'Your Hero'}</div>
                        <div className="text-[11px] text-dim">{fallbackSub}</div>
                    </div>
                </>
            )}
        </div>
    );
}

/** Step progress pill bar allowing direct switching between Class Select and Studio. */
function StageBar({ stage, cls, onStage }: { stage: CreationStage; cls: string; onStage: (s: CreationStage) => void }) {
    return (
        <nav className="flex items-center gap-2" aria-label="Creation steps">
            <button
                type="button"
                onClick={() => onStage('select')}
                aria-current={stage === 'select' ? 'step' : undefined}
                className={cx(
                    'inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs font-medium transition-colors',
                    stage === 'select'
                        ? 'bg-amber-500/15 border-amber-400/60 text-amber-200'
                        : 'bg-surface border-line text-dim hover:text-ink',
                )}
            >
                <span className={cx(
                    'w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center',
                    stage === 'select' ? 'bg-amber-400 text-black' : 'bg-emerald-500/20 text-emerald-300',
                )}>
                    {stage === 'select' ? '1' : '✓'}
                </span>
                Choose Class
            </button>
            <IconChevronRight size={14} className="text-dim/60 shrink-0" />
            <button
                type="button"
                disabled={!getCreationClass(cls)}
                onClick={() => onStage('studio')}
                aria-current={stage === 'studio' ? 'step' : undefined}
                className={cx(
                    'inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs font-medium transition-colors disabled:opacity-45',
                    stage === 'studio'
                        ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                        : 'bg-surface border-line text-dim hover:text-ink',
                )}
            >
                <span className={cx(
                    'w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center',
                    stage === 'studio' ? 'bg-violet-400 text-black' : 'bg-surface2 text-dim',
                )}>
                    2
                </span>
                Portrait &amp; Bio
            </button>
        </nav>
    );
}

/** Optional voice selector working seamlessly both before and after draft creation. */
function CreationVoicePicker({
    draft,
    voiceId,
    onChange,
    onDraftUpdated,
}: {
    draft: CharacterView | null;
    voiceId: string;
    onChange: (next: string) => void;
    onDraftUpdated: (c: CharacterView) => void;
}) {
    const tts = useApp(s => s.status?.tts);
    const [voices, setVoices] = useState<TtsVoice[]>([]);

    useEffect(() => {
        if (!tts?.enabled) return;
        let active = true;
        api.voices().then(r => { if (active) setVoices(r.voices); }).catch(() => {});
        return () => { active = false; };
    }, [tts?.enabled]);

    if (!tts?.enabled) return null;

    return (
        <label className="block pt-3 border-t border-line">
            <span className="block text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Voice</span>
            <select
                value={voiceId}
                className={inputClass}
                onChange={async e => {
                    const next = e.target.value;
                    onChange(next);
                    if (draft) {
                        const updated = await attempt(() => api.setVoice(draft.id, next || null));
                        if (updated) onDraftUpdated(updated);
                    }
                }}
            >
                <option value="">Default voice</option>
                {voices.map(v => (
                    <option key={v.id} value={v.id}>{v.name}{v.accent ? ` (${v.accent})` : ''}</option>
                ))}
            </select>
            <span className="block text-[11px] text-dim mt-1">Used for this hero’s spoken dialogue at the table.</span>
        </label>
    );
}

export function NewCharacterPage({
    campaignId,
    initialStage = 'select',
    initialClass = 'Fighter',
}: {
    campaignId: string | null;
    initialStage?: CreationStage;
    initialClass?: CreationClassProfile['name'];
}) {
    const initialProfile = classProfile(initialClass) ?? CREATION_CLASS_PROFILES[0];

    const [stage, setStage] = useState<CreationStage>(initialStage);
    const [cls, setCls] = useState<string>(initialProfile.name);
    const [name, setName] = useState(initialProfile.starter.name);
    const [gender, setGender] = useState(initialProfile.starter.gender);
    const [race, setRace] = useState(initialProfile.starter.race);
    const [fightingStyle, setFightingStyle] = useState<FightingStyle>(initialProfile.starter.fightingStyle ?? 'dueling');
    const [level, setLevel] = useState(1);
    const [method, setMethod] = useState<Method>('standard');
    const [stats, setStats] = useState<CharacterStats>(() => suggestStats(initialProfile.name));
    const [rolled, setRolled] = useState<{ total: number; dice: number[] }[] | null>(null);
    const [showStatsEditor, setShowStatsEditor] = useState(false);

    const [lookChips, setLookChips] = useState<string[]>([]);
    const [lookSeed, setLookSeed] = useState(0);
    const [appearance, setAppearance] = useState(() =>
        suggestAppearance(initialProfile.starter.race, initialProfile.name, 0, initialProfile.starter.gender));
    const [appearanceTouched, setAppearanceTouched] = useState(false);
    const [backstory, setBackstory] = useState<string>(initialProfile.hooks[0]);
    const [voiceId, setVoiceId] = useState('');

    // Draft character saved on first Portrait paint or on final submission.
    const [draft, setDraft] = useState<CharacterView | null>(null);
    const [startingPortrait, setStartingPortrait] = useState<false | 'preview' | 'full' | 'expressions'>(false);
    const [busy, setBusy] = useState(false);
    const [instantBusy, setInstantBusy] = useState(false);

    const status = useApp(s => s.status);
    const portraitsOn = !!status?.images.enabled;
    const chooseCharacter = useApp(s => s.chooseCharacter);
    const clearPortraitError = useApp(s => s.clearPortraitError);
    const setPortraitError = useApp(s => s.setPortraitError);
    const toast = useApp(s => s.toast);

    const draftId = draft?.id;
    const draftVersion = useApp(s => (draftId ? s.characterVersion[draftId] ?? 0 : 0));
    const draftProgress = useApp(s => (draftId ? s.portraits[draftId] : undefined));
    const draftPortraitError = useApp(s => (draftId ? s.portraitErrors[draftId] : undefined));

    const back = campaignId ? `/campaigns/${campaignId}?manage=1` : '/';
    const profile = classProfile(cls) ?? CREATION_CLASS_PROFILES[0];
    const info = classInfo(cls);
    const isFighter = cls === 'Fighter';
    const hp = previewHp(cls, level, stats);
    const ac = previewAc(cls, stats, isFighter ? fightingStyle : undefined);
    const portraitRunning = !!draftProgress || !!draft?.portraitsGenerating;
    const hasPortrait = !!draft?.portraitUrl;
    const canSubmit = Boolean(name.trim() && race && getCreationClass(cls));

    // Reload draft when portraits finish painting or server broadcasts an update.
    useEffect(() => {
        if (!draftId || !draftVersion) return;
        api.character(draftId).then(r => setDraft(r.character)).catch(() => {});
    }, [draftId, draftVersion]);

    // Auto-draft a vivid starter appearance whenever race/class/gender/chips change, until manually edited.
    useEffect(() => {
        if (appearanceTouched) return;
        const base = suggestAppearance(race, cls, lookSeed, gender);
        setAppearance(composeAppearanceWithChips(base, lookChips));
    }, [gender, race, cls, lookSeed, lookChips, appearanceTouched]);

    const selectClass = (nextClass: CreationClassProfile['name']) => {
        if (!getCreationClass(nextClass)) return;
        if (nextClass === cls) return;
        const nextProfile = classProfile(nextClass) ?? CREATION_CLASS_PROFILES[0];
        // If a draft already exists for a different class, discard it so the new class gets fresh gear & spells.
        if (draft && draft.class?.toLowerCase() !== nextClass.toLowerCase()) {
            const staleId = draft.id;
            setDraft(null);
            void api.deleteCharacter(staleId).catch(() => {});
        }
        setCls(nextClass);
        setName(nextProfile.starter.name);
        setRace(nextProfile.starter.race);
        setGender(nextProfile.starter.gender);
        setFightingStyle(nextProfile.starter.fightingStyle ?? 'dueling');
        setStats(method === 'roll' && rolled ? suggestStats(nextClass, rolled.map(r => r.total)) : suggestStats(nextClass));
        setBackstory(nextProfile.hooks[0]);
        setLookChips([]);
        setLookSeed(0);
        setAppearanceTouched(false);
    };

    const toggleLookChip = (chip: string) => {
        setLookChips(curr => (curr.includes(chip) ? curr.filter(c => c !== chip) : [...curr, chip]));
        setAppearanceTouched(false);
    };

    const shuffleLook = () => {
        setLookSeed(s => s + 1);
        setAppearanceTouched(false);
    };

    const rollFreshStats = () => {
        const nextRolled = rollScores();
        setRolled(nextRolled);
        setMethod('roll');
        setStats(suggestStats(cls, nextRolled.map(r => r.total)));
        toast('Rolled fresh 4d6 ability scores!', 'info');
    };

    /** Create or update the hero record so portraits, voice, and sheet stay in sync. */
    const saveDraft = async (): Promise<CharacterView | null> => {
        const finalName = name.trim();
        if (!finalName || !getCreationClass(cls)) return null;
        const finalAppearance = appearance.trim() || composeAppearanceWithChips(suggestAppearance(race, cls, lookSeed, gender), lookChips);

        const payload = {
            name: finalName,
            gender: gender || null,
            race,
            class: cls,
            level,
            stats,
            hp_max: previewHp(cls, level, stats),
            appearance: finalAppearance || undefined,
            backstory: backstory.trim() || undefined,
            fighting_style: isFighter ? fightingStyle : undefined,
        };

        let saved: CharacterView | undefined;
        if (draft && draft.class?.toLowerCase() === cls.toLowerCase()) {
            saved = await attempt(() => api.updateCharacter(draft.id, payload));
        } else {
            saved = await attempt(() => api.createCharacter(payload));
            if (saved && voiceId) {
                const voiced = await attempt(() => api.setVoice(saved!.id, voiceId));
                if (voiced) saved = voiced;
            }
        }
        if (!saved) return null;
        setDraft(saved);
        return saved;
    };

    const paintNow = async (mode: 'preview' | 'full' | 'expressions') => {
        if (!canSubmit || portraitRunning || startingPortrait) return;
        setStartingPortrait(mode);
        let targetId = draft?.id;
        try {
            const saved = await saveDraft();
            if (!saved) return;
            targetId = saved.id;
            clearPortraitError(saved.id);
            await api.generatePortraits(saved.id, mode);
            setDraft(curr => (curr?.id === saved.id ? { ...curr, portraitsGenerating: true } : { ...saved, portraitsGenerating: true }));
        } catch (err) {
            const msg = (err as Error).message || 'Portrait generation failed.';
            if (targetId) setPortraitError(targetId, msg);
            toast(msg, 'error');
        } finally {
            setStartingPortrait(false);
        }
    };

    const finish = async (destination: 'play' | 'sheet') => {
        if (!canSubmit || busy) return;
        setBusy(true);
        const saved = await saveDraft();
        if (!saved) {
            setBusy(false);
            return;
        }
        if (campaignId) {
            await attempt(() => api.addToParty(campaignId, saved.id));
            void useApp.getState().loadCampaigns();
        }
        let next = saved;
        // If portraits are enabled and nothing has been painted or started yet, kick off a non-blocking preview.
        if (portraitsOn && !saved.portraitUrl && !saved.portraitsGenerating && !draftProgress) {
            clearPortraitError(saved.id);
            void api.generatePortraits(saved.id, 'preview').catch(err => {
                const msg = (err as Error).message || 'Portrait generation failed.';
                setPortraitError(saved.id, msg);
                toast(msg, 'error');
            });
            next = { ...saved, portraitsGenerating: true };
        }
        setBusy(false);
        if (destination === 'sheet') {
            navigate(`/characters/${next.id}`);
            return;
        }
        if (campaignId) {
            navigate(back);
            return;
        }
        chooseCharacter(next);
        navigate('/campaigns');
    };

    const instantPlay = async () => {
        if (instantBusy) return;
        setInstantBusy(true);
        const existing = await api.characters().catch(() => [] as CharacterView[]);
        const uniqueName = uniqueHeroName(profile.starter.name, existing.map(c => c.name));
        const starterStats = suggestStats(profile.name);
        const starterLook = suggestAppearance(profile.starter.race, profile.name, 0, profile.starter.gender);
        const created = await attempt(() => api.createCharacter({
            name: uniqueName,
            gender: profile.starter.gender,
            race: profile.starter.race,
            class: profile.name,
            level: 1,
            stats: starterStats,
            appearance: starterLook,
            backstory: profile.hooks[0],
            fighting_style: profile.starter.fightingStyle,
        }));
        if (!created) {
            setInstantBusy(false);
            return;
        }
        if (campaignId) {
            await attempt(() => api.addToParty(campaignId, created.id));
            void useApp.getState().loadCampaigns();
        }
        let next = created;
        if (portraitsOn) {
            clearPortraitError(created.id);
            void api.generatePortraits(created.id, 'preview').catch(err => {
                const msg = (err as Error).message || 'Portrait generation failed.';
                setPortraitError(created.id, msg);
                toast(msg, 'error');
            });
            next = { ...created, portraitsGenerating: true };
        }
        setInstantBusy(false);
        if (campaignId) {
            navigate(back);
            return;
        }
        chooseCharacter(next);
        navigate('/campaigns');
    };

    const priorityKeys = info?.priority.slice(0, 2) ?? [];

    return (
        <main className="max-w-5xl w-full mx-auto px-4 sm:px-8 py-6 sm:py-9 space-y-6">
            <PageHeader
                back={back}
                backLabel={campaignId ? 'Back to campaign' : 'Characters'}
                title={stage === 'select' ? 'Choose your legend' : `Bring ${name.trim() || 'your hero'} to life`}
                subtitle={stage === 'select'
                    ? (campaignId
                        ? 'Pick a calling for your new companion, then paint their portrait and bio.'
                        : 'Pick your calling first — next you’ll paint their portrait and shape their story.')
                    : 'Paint your portrait & expressions, shape their bio, and jump right into the adventure.'}
                actions={<StageBar stage={stage} cls={cls} onStage={setStage} />}
            />

            {stage === 'select' && (
                <div className="space-y-6 anim-fade-up">
                    {/* 5 Playable Legend Cards */}
                    <section aria-label="Playable classes" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                        {CREATION_CLASS_PROFILES.map(item => {
                            const itemInfo = classInfo(item.name);
                            const active = cls === item.name;
                            return (
                                <button
                                    key={item.name}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => selectClass(item.name)}
                                    onDoubleClick={() => { selectClass(item.name); setStage('studio'); }}
                                    className={cx(
                                        'group relative text-left rounded-2xl border overflow-hidden transition-all duration-200 flex flex-col bg-gradient-to-b',
                                        item.cardGradient,
                                        active
                                            ? 'border-gold/80 ring-1 ring-gold/40 shadow-xl shadow-black/40 -translate-y-0.5'
                                            : 'border-line hover:border-dim/60 hover:-translate-y-0.5',
                                    )}
                                >
                                    <div className="p-4 flex-1 flex flex-col">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className={cx(
                                                'w-15 h-15 rounded-2xl bg-black/40 border flex items-center justify-center shrink-0 shadow-inner transition-transform group-hover:scale-105',
                                                active ? 'border-gold/50' : 'border-white/10',
                                            )}>
                                                <ClassCrest className={item.name} size={48} />
                                            </div>
                                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-black/45 border border-white/10 text-ink/85 font-medium">
                                                {item.tag}
                                            </span>
                                        </div>

                                        <div className="mt-3.5">
                                            <div className="flex items-baseline justify-between gap-1">
                                                <h2 className="font-display text-lg text-ink leading-tight">{item.name}</h2>
                                                <span className="text-[10px] font-mono text-dim">d{itemInfo?.hitDie ?? 8}</span>
                                            </div>
                                            <div className="text-[11px] font-medium mt-0.5" style={{ color: item.accent }}>
                                                {item.epithet}
                                            </div>
                                        </div>

                                        <p className="text-xs text-dim mt-2 leading-relaxed flex-1">
                                            {itemInfo?.role}
                                        </p>

                                        <div className="mt-4 pt-3 border-t border-white/10 space-y-1.5 text-[10px]">
                                            {([
                                                ['Tough', item.meters.tough],
                                                ['Damage', item.meters.damage],
                                                ['Magic', item.meters.magic],
                                            ] as const).map(([label, value]) => (
                                                <div key={label} className="flex items-center gap-2">
                                                    <span className="w-11 text-dim">{label}</span>
                                                    <div className="flex-1 h-1.5 rounded-full bg-black/45 overflow-hidden">
                                                        <div className="h-full rounded-full" style={{ width: `${value}%`, background: item.accent }} />
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                    <div className={cx(
                                        'px-4 py-2 text-center text-xs font-semibold transition-colors',
                                        active ? 'bg-gold/20 text-gold' : 'bg-black/30 text-dim group-hover:text-ink',
                                    )}>
                                        {active ? '✦ Chosen' : `Choose ${item.name}`}
                                    </div>
                                </button>
                            );
                        })}
                    </section>

                    {/* Discreet Upcoming Classes Disclosure */}
                    <details className="rounded-xl bg-surface/60 border border-line/70 px-4 py-2.5 text-xs text-dim">
                        <summary className="cursor-pointer select-none flex items-center justify-between gap-2 hover:text-ink transition-colors">
                            <span>{LOCKED_CLASSES.length} more classes coming in future adventures</span>
                            <span id="class-availability" className="text-[11px] text-dim/80 hidden sm:inline">{CHARACTER_CREATION_NOTE}</span>
                        </summary>
                        <div className="mt-3 pt-3 border-t border-line/70 space-y-2.5">
                            <p className="text-xs text-dim sm:hidden">{CHARACTER_CREATION_NOTE}</p>
                            <div className="flex flex-wrap gap-2">
                                {LOCKED_CLASSES.map(c => (
                                    <button
                                        key={c.name}
                                        type="button"
                                        disabled
                                        title={CHARACTER_CREATION_NOTE}
                                        aria-describedby="class-availability"
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface2/60 border border-line/60 text-xs text-dim opacity-55 cursor-not-allowed"
                                    >
                                        <span>{c.name}</span>
                                        <span className="text-[10px] text-dim/80">Not yet</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    </details>

                    {/* Launch Bar */}
                    <div className="rounded-2xl bg-surface border border-line p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 sticky bottom-2 shadow-xl shadow-black/40 backdrop-blur">
                        <div className="flex items-center gap-3.5 min-w-0">
                            <div className="w-12 h-12 rounded-xl bg-surface2 border border-white/10 flex items-center justify-center shrink-0">
                                <ClassCrest className={profile.name} size={38} />
                            </div>
                            <div className="min-w-0">
                                <div className="text-sm font-semibold text-ink flex flex-wrap items-center gap-x-2">
                                    <span>{profile.name}</span>
                                    <span className="text-xs font-normal text-gold">· {profile.signature}</span>
                                </div>
                                {info && <div className="text-xs text-dim truncate">Starts with: {info.gear}</div>}
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <Button
                                onClick={instantPlay}
                                busy={instantBusy}
                                className="flex-1 sm:flex-initial"
                                title={`Create ${profile.starter.name} (${profile.starter.race} ${profile.name}) and jump straight in`}
                            >
                                <IconPlay size={13} /> Instant play as {profile.starter.name.split(' ')[0]}
                            </Button>
                            <Button
                                tone="violet"
                                size="lg"
                                onClick={() => setStage('studio')}
                                className="flex-1 sm:flex-initial"
                            >
                                <IconSparkle size={14} /> Portrait &amp; bio <IconChevronRight size={14} />
                            </Button>
                        </div>
                    </div>
                </div>
            )}

            {stage === 'studio' && (
                <div className="space-y-5 anim-fade-up">
                    {/* Quick Class Switch Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => setStage('select')}
                            className="inline-flex items-center gap-2 text-xs text-dim hover:text-ink transition-colors"
                        >
                            <IconBack size={14} />
                            <span>Change class</span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-surface2 border border-line text-ink font-medium">
                                <ClassCrest className={cls} size={16} /> {cls}
                            </span>
                        </button>
                        <div className="flex items-center gap-2 text-xs">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-400/30 text-rose-200 font-semibold">
                                <IconHeart size={12} /> {hp} HP
                            </span>
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-400/30 text-sky-200 font-semibold">
                                <IconShield size={12} /> {ac} AC
                            </span>
                            <span className="px-2.5 py-1 rounded-lg bg-surface2 border border-line text-dim font-mono">
                                Lv {level}
                            </span>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                        {/* LEFT: Portrait Studio (Centerpiece!) */}
                        <section aria-label="Portrait studio" className="lg:col-span-5 rounded-2xl bg-surface border border-line p-4 sm:p-5 space-y-4">
                            <div className="flex items-center justify-between gap-2">
                                <div>
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-gold">Portrait studio</div>
                                    <p className="text-xs text-dim mt-0.5">
                                        {portraitsOn
                                            ? 'Generate your hero’s portrait & expressions right now.'
                                            : 'Describe your hero’s look for the table and sheet.'}
                                    </p>
                                </div>
                                {portraitsOn && (
                                    <span className={cx(
                                        'px-2.5 py-0.5 rounded-full text-[10px] font-semibold border shrink-0',
                                        portraitRunning
                                            ? 'bg-violet-500/20 text-violet-200 border-violet-400/40'
                                            : hasPortrait
                                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35'
                                                : 'bg-surface2 text-dim border-line',
                                    )}>
                                        {portraitRunning ? 'Painting…' : hasPortrait ? 'Ready' : 'Not painted'}
                                    </span>
                                )}
                            </div>

                            {/* Live Portrait Frame or Placeholder */}
                            {draft ? (
                                <DraftPortraitCanvas
                                    character={draft}
                                    fallbackClass={cls}
                                    fallbackName={name.trim() || 'Your Hero'}
                                    fallbackSub={[gender, race, cls].filter(Boolean).join(' ')}
                                />
                            ) : (
                                <div
                                    className={cx(
                                        'w-48 h-52 sm:w-56 sm:h-60 mx-auto rounded-2xl border-2 border-dashed border-line flex flex-col items-center justify-center gap-3 text-center px-5 bg-gradient-to-b',
                                        profile.cardGradient,
                                    )}
                                >
                                    <div className="w-16 h-16 rounded-2xl bg-black/35 border border-white/10 flex items-center justify-center shadow-inner">
                                        <ClassCrest className={cls} size={48} />
                                    </div>
                                    <div className="space-y-0.5">
                                        <div className="font-display text-base text-ink truncate max-w-[180px]">{name.trim() || 'Your Hero'}</div>
                                        <div className="text-[11px] text-dim">{[gender, race, cls].filter(Boolean).join(' ')}</div>
                                    </div>
                                    {portraitsOn && (
                                        <div className="text-[11px] text-violet-300/90">Tap Paint portrait below</div>
                                    )}
                                </div>
                            )}

                            {/* Portrait Action Buttons */}
                            {portraitsOn ? (
                                <div className="space-y-2.5">
                                    <div className="flex gap-2">
                                        <Button
                                            tone="violet"
                                            className="flex-1"
                                            disabled={!canSubmit || !appearance.trim() || portraitRunning}
                                            busy={startingPortrait === 'preview'}
                                            onClick={() => paintNow('preview')}
                                        >
                                            <IconImage size={14} /> {hasPortrait ? 'Repaint look' : 'Paint portrait'}
                                        </Button>
                                        <Button
                                            tone="green"
                                            className="flex-1"
                                            disabled={!canSubmit || !appearance.trim() || portraitRunning}
                                            busy={startingPortrait === 'full' || startingPortrait === 'expressions'}
                                            onClick={() => paintNow(hasPortrait ? 'expressions' : 'full')}
                                            title="Generate happy, fierce, afraid, wounded, and other expressions — keeps painting even if you start playing."
                                        >
                                            <IconSparkle size={14} /> {hasPortrait ? 'Expressions' : 'Full set'}
                                        </Button>
                                    </div>
                                    {portraitRunning && (() => {
                                        const view = describePortraitProgress(draftProgress);
                                        return (
                                            <div className="rounded-xl bg-surface2 px-3 py-2">
                                                <div className="flex justify-between gap-2 text-[11px] text-dim mb-1">
                                                    <span className="truncate">{view.label}</span>
                                                    {view.counter && <span className="shrink-0 font-mono tabular-nums">{view.counter}</span>}
                                                </div>
                                                <div className="h-1.5 rounded-full bg-bg overflow-hidden">
                                                    <div
                                                        className="h-full bg-violet-400/80 rounded-full transition-all duration-300"
                                                        style={{ width: `${view.percent}%` }}
                                                    />
                                                </div>
                                            </div>
                                        );
                                    })()}
                                    {draftPortraitError && !hasPortrait && (
                                        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 flex items-start gap-2 text-xs text-red-200">
                                            <IconAlert size={14} className="text-red-300 shrink-0 mt-0.5" />
                                            <span className="leading-snug">{draftPortraitError}</span>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <p className="text-[11px] text-dim text-center">
                                    {status && !status.images.enabled ? status.images.hint : 'Checking portrait support…'}
                                </p>
                            )}

                            {/* Visual Style Chips + Editable Appearance Prompt */}
                            <div className="pt-3 border-t border-line space-y-2.5">
                                <div className="flex items-center justify-between gap-2">
                                    <label htmlFor="new-char-appearance" className="text-[11px] font-semibold text-dim uppercase tracking-wider">
                                        Appearance &amp; style chips
                                    </label>
                                    <button
                                        type="button"
                                        onClick={shuffleLook}
                                        disabled={portraitRunning}
                                        className="inline-flex items-center gap-1 text-[11px] text-violet-300 hover:text-violet-200 disabled:opacity-40 transition-colors"
                                    >
                                        <IconDice size={12} /> Shuffle look
                                    </button>
                                </div>
                                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Visual style chips">
                                    {LOOK_CHIPS.map(chip => {
                                        const selected = lookChips.includes(chip);
                                        return (
                                            <button
                                                key={chip}
                                                type="button"
                                                aria-pressed={selected}
                                                onClick={() => toggleLookChip(chip)}
                                                className={cx(
                                                    'px-2.5 py-1 rounded-full border text-[11px] transition-colors',
                                                    selected
                                                        ? 'bg-amber-500/15 border-amber-400/60 text-amber-200 font-medium'
                                                        : 'bg-surface2/60 border-line text-dim hover:text-ink hover:border-dim/50',
                                                )}
                                            >
                                                {selected ? `✓ ${chip}` : `+ ${chip}`}
                                            </button>
                                        );
                                    })}
                                </div>
                                <textarea
                                    id="new-char-appearance"
                                    rows={3}
                                    value={appearance}
                                    onChange={e => { setAppearance(e.target.value); setAppearanceTouched(true); }}
                                    placeholder="Lean and sharp-eyed, copper hair in a braid, a weathered cloak, a scar across one eyebrow…"
                                    className={cx(inputClass, 'resize-none text-xs leading-relaxed')}
                                />
                            </div>
                        </section>

                        {/* RIGHT: Identity, Living Bio & Build */}
                        <section aria-label="Identity and bio" className="lg:col-span-7 space-y-4">
                            <div className="rounded-2xl bg-surface border border-line p-4 sm:p-5 space-y-4">
                                <div className="text-[11px] font-semibold uppercase tracking-wider text-gold">Identity &amp; bio</div>

                                {/* Name + Gender */}
                                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                                    <div className="sm:col-span-7">
                                        <label htmlFor="new-char-name" className="block text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">
                                            Hero name
                                        </label>
                                        <div className="flex gap-1.5">
                                            <input
                                                id="new-char-name"
                                                type="text"
                                                value={name}
                                                onChange={e => setName(e.target.value)}
                                                placeholder="Aria Swiftwind"
                                                maxLength={60}
                                                className={cx(inputClass, 'flex-1')}
                                            />
                                            <Button
                                                type="button"
                                                onClick={() => setName(randomHeroName(race, name))}
                                                title="Roll a fantasy name"
                                                aria-label="Roll a fantasy name"
                                                className="shrink-0"
                                            >
                                                <IconDice size={14} /> Roll
                                            </Button>
                                        </div>
                                    </div>
                                    <div className="sm:col-span-5">
                                        <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Gender</div>
                                        <div className="flex gap-1.5">
                                            {GENDERS.map(g => (
                                                <button
                                                    key={g}
                                                    type="button"
                                                    aria-pressed={gender === g}
                                                    onClick={() => setGender(curr => (curr === g ? '' : g))}
                                                    className={cx(
                                                        'flex-1 px-2 py-2.5 rounded-xl border text-xs font-medium transition-colors',
                                                        gender === g
                                                            ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                                            : 'bg-surface2/60 border-line text-dim hover:text-ink hover:border-dim/50',
                                                    )}
                                                >
                                                    {g === 'Non-Binary' ? 'NB' : g}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </div>

                                {/* Heritage (Race) */}
                                <div>
                                    <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Heritage</div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {RACES.map(r => (
                                            <button
                                                key={r.name}
                                                type="button"
                                                aria-pressed={race === r.name}
                                                title={r.blurb}
                                                onClick={() => setRace(r.name)}
                                                className={cx(
                                                    'px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors',
                                                    race === r.name
                                                        ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                                        : 'bg-surface2/60 border-line text-dim hover:text-ink hover:border-dim/50',
                                                )}
                                            >
                                                {r.name}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {/* Fighter Specialty */}
                                {isFighter && (
                                    <div className="pt-2 border-t border-line">
                                        <FightingStylePicker
                                            value={fightingStyle}
                                            onChange={setFightingStyle}
                                            hint="Choose your Fighter’s combat specialty (changeable later from their sheet)."
                                        />
                                    </div>
                                )}

                                {/* Backstory + 1-click Story Hooks */}
                                <div className="pt-3 border-t border-line space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <label htmlFor="new-char-backstory" className="text-[11px] font-semibold text-dim uppercase tracking-wider">
                                            Backstory <span className="font-normal normal-case text-dim/80">(read by the AI DM)</span>
                                        </label>
                                        <div className="flex flex-wrap gap-1.5">
                                            {profile.hooks.map((hook, idx) => {
                                                const active = backstory.trim() === hook;
                                                return (
                                                    <button
                                                        key={hook}
                                                        type="button"
                                                        aria-pressed={active}
                                                        onClick={() => setBackstory(hook)}
                                                        className={cx(
                                                            'px-2.5 py-0.5 rounded-full border text-[11px] transition-colors',
                                                            active
                                                                ? 'bg-violet-500/20 border-violet-400/60 text-violet-200 font-medium'
                                                                : 'bg-surface2/60 border-line text-dim hover:text-ink',
                                                        )}
                                                    >
                                                        ✦ Hook {idx + 1}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                    <textarea
                                        id="new-char-backstory"
                                        rows={3}
                                        value={backstory}
                                        onChange={e => setBackstory(e.target.value)}
                                        placeholder="Where they come from, what they want, or what they’re running from…"
                                        className={cx(inputClass, 'resize-none leading-relaxed')}
                                    />
                                </div>

                                {/* Voice Picker (shown only when TTS is enabled) */}
                                <CreationVoicePicker
                                    draft={draft}
                                    voiceId={voiceId}
                                    onChange={setVoiceId}
                                    onDraftUpdated={setDraft}
                                />
                            </div>

                            {/* Compact Auto-Balanced Ability Scores Card (Expandable) */}
                            <div className="rounded-2xl bg-surface border border-line p-4 sm:p-5 space-y-3.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <div className="text-xs font-semibold text-ink">
                                            Ability scores · <span className="text-emerald-400">Optimized for {cls}</span>
                                        </div>
                                        <div className="text-[11px] text-dim mt-0.5">
                                            Gold borders highlight what a {cls} relies on most.
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <Button size="sm" tone="amber" onClick={rollFreshStats}>
                                            <IconDice size={13} /> Roll 4d6
                                        </Button>
                                        <Button size="sm" onClick={() => setShowStatsEditor(v => !v)}>
                                            {showStatsEditor ? 'Done' : 'Customize / Level'}
                                        </Button>
                                    </div>
                                </div>

                                {!showStatsEditor ? (
                                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                                        {ABILITIES.map(a => {
                                            const top = priorityKeys.includes(a.key);
                                            const m = modifier(stats[a.key]);
                                            return (
                                                <div
                                                    key={a.key}
                                                    className={cx(
                                                        'rounded-xl py-2 px-1.5 text-center border',
                                                        top ? 'bg-amber-500/10 border-gold/45' : 'bg-surface2/70 border-line',
                                                    )}
                                                >
                                                    <div className={cx('text-[10px] font-semibold', top ? 'text-gold' : 'text-dim')}>{a.abbr}</div>
                                                    <div className="text-lg font-bold text-ink leading-tight mt-0.5">{stats[a.key]}</div>
                                                    <div className={cx('text-[10px] font-mono font-semibold', m >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                                                        {signed(m)}
                                                    </div>
                                                    <div className="text-[9px] text-dim/85 mt-0.5 truncate" title={ABILITY_HINTS[a.key]}>
                                                        {ABILITY_HINTS[a.key]}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <div className="space-y-4 pt-1">
                                        <AbilityPicker
                                            className={cls}
                                            stats={stats}
                                            onChange={setStats}
                                            method={method}
                                            onMethod={setMethod}
                                            rolled={rolled}
                                            onRoll={setRolled}
                                        />
                                        <div className="pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2">
                                            <div>
                                                <div className="text-xs font-medium text-ink">Starting level</div>
                                                <div className="text-[11px] text-dim">Most adventures begin at level 1.</div>
                                            </div>
                                            <div className="flex gap-1.5">
                                                {[1, 2, 3, 4, 5].map(l => (
                                                    <button
                                                        key={l}
                                                        type="button"
                                                        aria-pressed={level === l}
                                                        onClick={() => setLevel(l)}
                                                        className={cx(
                                                            'w-10 h-9 rounded-lg border text-sm font-semibold transition-colors',
                                                            level === l
                                                                ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                                                : 'bg-surface2 border-line text-dim hover:text-ink',
                                                        )}
                                                    >
                                                        {l}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Launch CTA — never blocks on portrait generation */}
                            <div className="space-y-2 sticky bottom-2 py-2 bg-bg/90 backdrop-blur safe-bottom">
                                {!name.trim() && (
                                    <p className="text-xs text-amber-300 text-center">Enter a hero name to continue.</p>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        disabled={!canSubmit || busy}
                                        onClick={() => finish('sheet')}
                                        className="sm:px-4"
                                    >
                                        Open full sheet
                                    </Button>
                                    <Button
                                        tone="violet"
                                        size="lg"
                                        disabled={!canSubmit}
                                        busy={busy}
                                        onClick={() => finish('play')}
                                        className="flex-1"
                                    >
                                        <IconSparkle size={14} />
                                        {campaignId
                                            ? `Add ${name.trim() || 'companion'} to party`
                                            : `Play as ${name.trim() || 'hero'}`}
                                        {portraitRunning && (
                                            <span className="text-[11px] font-normal text-violet-200/90 hidden sm:inline">
                                                (paints in background)
                                            </span>
                                        )}
                                    </Button>
                                </div>
                            </div>
                        </section>
                    </div>
                </div>
            )}
        </main>
    );
}
