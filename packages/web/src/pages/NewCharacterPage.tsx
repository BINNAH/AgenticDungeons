/**
 * Character creation, one step at a time: who they are, ability scores,
 * their story (with a pre-filled editable look), a final check, and then a
 * dedicated portrait step (required when image generation is enabled).
 * From the first screen, you can then play as them; coming from a campaign
 * (adding a companion), they join its party.
 */
import { useEffect, useState } from 'react';
import type { FightingStyle } from '@agentic-dungeons/engine';
import { CHARACTER_CREATION_NOTE, getCreationClass } from '@agentic-dungeons/engine/character-options';
import { getFightingStyleDef } from '@agentic-dungeons/engine/class-features';
import { IconAlert, IconBack, IconChevronRight, IconDice, IconSparkle } from '../components/icons';
import { AbilityPicker, type Method } from '../components/sheet/Abilities';
import { CharacterSheet, VoicePicker } from '../components/sheet/CharacterSheet';
import { FightingStylePicker } from '../components/sheet/FightingStylePicker';
import { PortraitGallery, PortraitStudio, usePortraits } from '../components/sheet/Portraits';
import { PageHeader } from '../components/shell';
import { Button, cx, Field, inputClass, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { suggestAppearance } from '../lib/appearance';
import { ABILITIES, CLASSES, classInfo, GENDERS, modifier, previewHp, RACES, signed, suggestStats } from '../lib/rules';
import type { CharacterStats, CharacterView } from '../lib/types';
import { navigate } from '../router';
import { attempt, useApp } from '../store/app';

const BASE_STEPS = ['Hero', 'Abilities', 'Story', 'Review'] as const;
const PORTRAIT_STEPS = ['Hero', 'Abilities', 'Story', 'Review', 'Portrait'] as const;

function Steps({ steps, at }: { steps: readonly string[]; at: number }) {
    return (
        <ol className="flex items-center gap-1.5 mb-6" aria-label="Steps">
            {steps.map((s, i) => (
                <li key={s} className="flex-1 flex flex-col gap-1.5">
                    <span className={cx('h-1 rounded-full transition-colors', i <= at ? 'bg-violet-400' : 'bg-surface2')} />
                    <span className={cx('text-[10px] uppercase tracking-wider font-semibold', i === at ? 'text-violet-300' : 'text-dim')}>{s}</span>
                </li>
            ))}
        </ol>
    );
}

function Choice({ selected, onClick, children, disabled = false }: { selected: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
    return (
        <button type="button" onClick={onClick} aria-pressed={selected} disabled={disabled}
            title={disabled ? CHARACTER_CREATION_NOTE : undefined} aria-describedby={disabled ? 'class-availability' : undefined}
            className={cx('text-left px-3 py-2.5 rounded-xl border transition-colors disabled:opacity-45 disabled:cursor-not-allowed', selected ? 'bg-violet-500/15 border-violet-400/60' : 'bg-surface border-line enabled:hover:border-dim/50')}>
            {children}
        </button>
    );
}

function PortraitStep({ character, campaignId, back, onChanged }: {
    character: CharacterView;
    campaignId: string | null;
    back: string;
    onChanged: (c: CharacterView) => void;
}) {
    const portraits = usePortraits(character.id);
    const progress = useApp(s => s.portraits[character.id]);
    const portraitError = useApp(s => s.portraitErrors[character.id]);
    const chooseCharacter = useApp(s => s.chooseCharacter);
    const [skipped, setSkipped] = useState(false);

    const running = !!progress || character.portraitsGenerating;
    const hasPortrait = !!character.portraitUrl || portraits.some(p => p.key === 'main');
    const hasExpressions = portraits.some(p => p.key !== 'main');
    const needsPortrait = !hasPortrait && !skipped;
    const info = classInfo(character.class);

    return (
        <main className="max-w-2xl w-full mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-6">
            <PageHeader
                back={back}
                backLabel={campaignId ? 'Back to campaign' : 'Characters'}
                title={hasPortrait
                    ? `${character.name} is ready`
                    : running
                        ? `Painting ${character.name}'s portrait`
                        : `Paint ${character.name}'s portrait`}
                subtitle={
                    <>
                        {campaignId ? 'They joined the party. ' : ''}
                        {hasPortrait
                            ? (hasExpressions
                                ? 'Portrait and expressions are ready. You can tweak the look anytime from their sheet.'
                                : 'Looking good! Jump in now, tweak the look and repaint, or paint a full expression set.')
                            : running
                                ? "Painting your first portrait now. Once it appears, you can jump in, tweak the look and repaint, or generate a full expression set."
                                : 'Create a portrait before stepping into the adventure. Edit the description or shuffle for another look.'}
                    </>
                }
            />
            <Steps steps={PORTRAIT_STEPS} at={4} />

            <div className="rounded-2xl bg-surface border border-line p-5 space-y-5">
                {hasPortrait ? (
                    <PortraitGallery character={character} portraits={portraits} />
                ) : (
                    <div className="w-44 h-44 sm:w-52 sm:h-52 mx-auto rounded-2xl border-2 border-dashed border-line bg-surface2/60 flex flex-col items-center justify-center gap-2 text-center px-4">
                        {running ? (
                            <>
                                <Spinner size={28} className="text-violet-400" />
                                <span className="text-xs font-medium text-ink">
                                    {progress?.step && progress?.totalSteps
                                        ? `Step ${progress.step}/${progress.totalSteps}`
                                        : (progress?.status ?? 'Painting portrait…')}
                                </span>
                                <span className="text-[11px] text-dim">
                                    {progress?.step && progress?.totalSteps
                                        ? `Painting ${progress.variant !== 'done' ? progress.variant : 'portrait'}`
                                        : 'This takes a few seconds'}
                                </span>
                            </>
                        ) : (
                            <>
                                <span className="text-4xl">{info?.icon ?? '🧙'}</span>
                                <span className="text-xs font-medium text-ink">No portrait yet</span>
                                <span className="text-[11px] text-dim">Click Portrait or Full set below</span>
                            </>
                        )}
                    </div>
                )}

                <PortraitStudio character={character} onSaved={onChanged} />

                {hasPortrait && !hasExpressions && !running && (
                    <p className="text-[11px] text-dim">
                        Tip: <span className="text-ink/80">Full set</span> adds happy, fierce, afraid, and wounded expressions — it keeps painting in the background even if you start playing.
                    </p>
                )}

                {portraitError && !hasPortrait && (
                    <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <div className="flex items-start gap-2 min-w-0">
                            <IconAlert size={15} className="text-red-300 shrink-0 mt-0.5" />
                            <p className="text-xs text-red-200 leading-snug">
                                Portrait generation failed: {portraitError}
                            </p>
                        </div>
                        <Button size="sm" tone="ghost" className="shrink-0 text-red-200 hover:text-white" onClick={() => setSkipped(true)}>
                            Skip for now
                        </Button>
                    </div>
                )}

                <div className="pt-4 border-t border-line empty:hidden">
                    <VoicePicker c={character} onChanged={onChanged} />
                </div>
            </div>

            <div className="space-y-2">
                {needsPortrait && (
                    <p className="text-center text-xs text-dim">
                        {running
                            ? "You'll be ready to continue as soon as the main portrait finishes."
                            : `Generate a portrait above to finish creating ${character.name}.`}
                    </p>
                )}
                <div className="flex gap-2">
                    <Button className="flex-1" disabled={needsPortrait} onClick={() => navigate(`/characters/${character.id}`)}>Open sheet</Button>
                    {campaignId
                        ? <Button tone="violet" className="flex-1" disabled={needsPortrait} onClick={() => navigate(back)}>Done</Button>
                        : <Button tone="violet" className="flex-1" disabled={needsPortrait} onClick={() => { chooseCharacter(character); navigate('/campaigns'); }}>Play as {character.name}</Button>}
                </div>
            </div>
        </main>
    );
}

export function NewCharacterPage({ campaignId }: { campaignId: string | null }) {
    const [step, setStep] = useState(0);
    const [name, setName] = useState('');
    const [gender, setGender] = useState('');
    const [race, setRace] = useState('');
    const [cls, setCls] = useState('');
    const [fightingStyle, setFightingStyle] = useState<FightingStyle>('dueling');
    const [level, setLevel] = useState(1);
    const [method, setMethod] = useState<Method>('standard');
    const [stats, setStats] = useState<CharacterStats>(suggestStats(''));
    const [rolled, setRolled] = useState<{ total: number; dice: number[] }[] | null>(null);
    const [appearance, setAppearance] = useState('');
    const [appearanceTouched, setAppearanceTouched] = useState(false);
    const [lookSeed, setLookSeed] = useState(0);
    const [backstory, setBackstory] = useState('');
    const [created, setCreated] = useState<CharacterView | null>(null);
    const [busy, setBusy] = useState(false);
    const portraitsOn = useApp(s => s.status?.images.enabled);
    const chooseCharacter = useApp(s => s.chooseCharacter);
    const clearPortraitError = useApp(s => s.clearPortraitError);
    const setPortraitError = useApp(s => s.setPortraitError);
    const toast = useApp(s => s.toast);

    const back = campaignId ? `/campaigns/${campaignId}?manage=1` : '/';
    const steps = portraitsOn ? PORTRAIT_STEPS : BASE_STEPS;
    const createdId = created?.id;
    const version = useApp(s => (createdId ? s.characterVersion[createdId] ?? 0 : 0));

    // Portraits finishing (or any other change) updates the character; reload it.
    useEffect(() => {
        if (createdId && version) api.character(createdId).then(r => setCreated(r.character)).catch(() => {});
    }, [createdId, version]);

    // Auto-fill a vivid starter appearance whenever gender/race/class changes, until the player edits it.
    useEffect(() => {
        if (appearanceTouched) return;
        if (!race && !cls) return;
        setLookSeed(0);
        setAppearance(suggestAppearance(race, cls, 0, gender));
    }, [gender, race, cls, appearanceTouched]);

    const pickClass = (nextClass: string) => {
        if (!getCreationClass(nextClass)) return;
        setCls(nextClass);
        if (method === 'standard') setStats(suggestStats(nextClass));
        if (method === 'roll' && rolled) setStats(suggestStats(nextClass, rolled.map(r => r.total)));
    };

    const shuffleLook = () => {
        const next = lookSeed + 1;
        setLookSeed(next);
        setAppearance(suggestAppearance(race, cls, next, gender));
        setAppearanceTouched(false);
    };

    const canNext = [name.trim() && race && getCreationClass(cls), true, true, true][step];

    const create = async () => {
        setBusy(true);
        const finalAppearance = appearance.trim() || suggestAppearance(race, cls, lookSeed, gender);
        const character = await attempt(() => api.createCharacter({
            name: name.trim(), gender: gender || undefined, race, class: cls, level, stats,
            appearance: finalAppearance || undefined, backstory: backstory.trim() || undefined,
            fighting_style: cls === 'Fighter' ? fightingStyle : undefined,
        }));
        if (!character) {
            setBusy(false);
            return;
        }
        if (campaignId) {
            await attempt(() => api.addToParty(campaignId, character.id));
            void useApp.getState().loadCampaigns();
        }
        let next = character;
        if (portraitsOn) {
            clearPortraitError(character.id);
            try {
                await api.generatePortraits(character.id, 'preview');
                next = { ...character, portraitsGenerating: true };
            } catch (err) {
                const msg = (err as Error).message;
                setPortraitError(character.id, msg);
                toast(msg, 'error');
            }
        }
        setBusy(false);
        setCreated(next);
    };

    if (created) {
        if (portraitsOn) {
            return <PortraitStep character={created} campaignId={campaignId} back={back} onChanged={setCreated} />;
        }
        return (
            <main className="max-w-2xl w-full mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-6">
                <PageHeader
                    back={back}
                    backLabel={campaignId ? 'Back to campaign' : 'Characters'}
                    title={`${created.name} is ready`}
                    subtitle={`${campaignId ? 'They joined the party. ' : ''}Here is their sheet.`}
                />
                <div className="rounded-2xl bg-surface border border-line overflow-hidden">
                    <CharacterSheet character={created} editable tab="bio" onChanged={setCreated} />
                </div>
                <div className="flex gap-2">
                    <Button className="flex-1" onClick={() => navigate(`/characters/${created.id}`)}>Open sheet</Button>
                    {campaignId
                        ? <Button tone="violet" className="flex-1" onClick={() => navigate(back)}>Done</Button>
                        : <Button tone="violet" className="flex-1" onClick={() => { chooseCharacter(created); navigate('/campaigns'); }}>Play as {created.name}</Button>}
                </div>
            </main>
        );
    }

    const info = classInfo(cls);
    const isFighter = cls === 'Fighter';
    const selectedStyle = isFighter ? getFightingStyleDef(fightingStyle) : undefined;
    const reviewStep = BASE_STEPS.length - 1;
    return (
        <main className="max-w-2xl w-full mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-6">
            <PageHeader
                back={back}
                backLabel={campaignId ? 'Back to campaign' : 'Characters'}
                title="Create a character"
                subtitle={campaignId ? 'Build a new companion to join the party.' : 'Build your hero step by step.'}
            />
            <Steps steps={steps} at={step} />

                {step === 0 && (
                    <div className="space-y-6">
                        <Field label="Name">
                            <input className={inputClass} value={name} onChange={e => setName(e.target.value)} placeholder="Aria Swiftwind" maxLength={60} autoFocus />
                        </Field>
                        <div>
                            <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-2">Gender</div>
                            <div className="flex flex-wrap gap-2">
                                {GENDERS.map(g => (
                                    <button key={g} type="button" aria-pressed={gender === g}
                                        onClick={() => setGender(curr => (curr === g ? '' : g))}
                                        className={cx(
                                            'px-3.5 py-2 rounded-full border text-sm font-medium transition-colors',
                                            gender === g
                                                ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                                : 'bg-surface border-line text-dim hover:border-dim/50 hover:text-ink',
                                        )}>
                                        {g}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div>
                            <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-2">Race</div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                {RACES.map(r => (
                                    <Choice key={r.name} selected={race === r.name} onClick={() => setRace(r.name)}>
                                        <div className="text-sm font-medium text-ink">{r.name}</div>
                                        <div className="text-[11px] text-dim leading-snug">{r.blurb}</div>
                                    </Choice>
                                ))}
                            </div>
                        </div>
                        <div>
                            <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-2">Class</div>
                            <p id="class-availability" className="text-xs text-dim mb-3">{CHARACTER_CREATION_NOTE}</p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {CLASSES.map(c => (
                                    <Choice key={c.name} selected={cls === c.name} onClick={() => pickClass(c.name)} disabled={!getCreationClass(c.name)}>
                                        <div className="flex items-center gap-2">
                                            <span className="text-lg">{c.icon}</span>
                                            <span className="text-sm font-medium text-ink">{c.name}</span>
                                            {!getCreationClass(c.name) && <span className="text-[10px] text-dim">Not yet</span>}
                                            <span className="ml-auto text-[10px] text-dim font-mono">d{c.hitDie}</span>
                                        </div>
                                        <div className="text-[11px] text-dim leading-snug mt-0.5">{c.role}</div>
                                        <div className="text-[10px] text-dim/80 mt-1">Starts with: {c.gear}</div>
                                    </Choice>
                                ))}
                            </div>
                        </div>
                        {isFighter && (
                            <FightingStylePicker
                                value={fightingStyle}
                                onChange={setFightingStyle}
                                hint="Choose your Fighter's combat specialty. You can change this later from their sheet."
                            />
                        )}
                        <Field label="Level" hint="Most adventures start at level 1.">
                            <div className="flex gap-1.5">
                                {[1, 2, 3, 4, 5].map(l => (
                                    <button key={l} type="button" onClick={() => setLevel(l)}
                                        className={cx('w-11 h-10 rounded-lg border text-sm font-semibold', level === l ? 'bg-violet-500/20 border-violet-400/60 text-violet-200' : 'bg-surface border-line text-dim')}>{l}</button>
                                ))}
                            </div>
                        </Field>
                    </div>
                )}

                {step === 1 && (
                    <div className="space-y-5">
                        <div>
                            <h2 className="font-display text-xl text-ink">Ability scores</h2>
                            <p className="text-sm text-dim mt-1">How strong, quick, tough, smart, wise, and charming {name || 'your hero'} is.</p>
                        </div>
                        <AbilityPicker className={cls} stats={stats} onChange={setStats} method={method} onMethod={setMethod} rolled={rolled} onRoll={setRolled} />
                        <div className="rounded-xl bg-surface border border-line px-4 py-3 text-sm text-dim">
                            Hit points at level {level}: <b className="text-ink">{previewHp(cls, level, stats)}</b> (d{info?.hitDie ?? 8} + CON {signed(modifier(stats.con))})
                        </div>
                    </div>
                )}

                {step === 2 && (
                    <div className="space-y-5">
                        <div>
                            <h2 className="font-display text-xl text-ink">Their story</h2>
                            <p className="text-sm text-dim mt-1">
                                We drafted an appearance from your race and class — edit it however you like. Backstory is optional and read by the DM.
                            </p>
                        </div>
                        <div className="block">
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                                <label htmlFor="new-char-appearance" className="text-[11px] font-semibold text-dim uppercase tracking-wider">Appearance</label>
                                <button type="button" onClick={shuffleLook}
                                    className="inline-flex items-center gap-1 text-[11px] text-violet-300 hover:text-violet-200 transition-colors">
                                    <IconDice size={12} /> Shuffle look
                                </button>
                            </div>
                            <textarea id="new-char-appearance" className={cx(inputClass, 'resize-none')} rows={3} value={appearance}
                                onChange={e => { setAppearance(e.target.value); setAppearanceTouched(true); }}
                                placeholder="Lean and sharp-eyed, copper hair in a braid, a green travelling cloak, a scar across one eyebrow…" />
                            <span className="block text-[11px] text-dim mt-1">
                                {portraitsOn ? 'Used to paint your portrait in the final step (you can still tweak it there).' : 'Shown on your character sheet and used for portraits.'}
                            </span>
                        </div>
                        <Field label="Backstory" hint="Optional — where they come from, what they want, what they're running from.">
                            <textarea className={cx(inputClass, 'resize-none')} rows={6} value={backstory} onChange={e => setBackstory(e.target.value)}
                                placeholder="Where they come from, what they want, what they're running from…" />
                        </Field>
                    </div>
                )}

                {step === 3 && (
                    <div className="space-y-4">
                        <h2 className="font-display text-xl text-ink">Ready?</h2>
                        <div className="rounded-2xl bg-surface border border-line p-4 space-y-3">
                            <div className="flex items-center gap-3">
                                <span className="w-12 h-12 rounded-xl bg-surface2 flex items-center justify-center text-2xl">{info?.icon ?? '🧙'}</span>
                                <div>
                                    <div className="font-display text-lg text-ink">{name}</div>
                                    <div className="text-xs text-dim">{[gender, race, cls].filter(Boolean).join(' ')} · Level {level} · {previewHp(cls, level, stats)} HP</div>
                                </div>
                            </div>
                            <div className="grid grid-cols-6 gap-1.5">
                                {ABILITIES.map(a => (
                                    <div key={a.key} className="flex flex-col items-center py-1.5 rounded-lg bg-surface2">
                                        <span className="text-[9px] text-dim font-semibold">{a.abbr}</span>
                                        <span className="text-base font-bold text-ink">{stats[a.key]}</span>
                                        <span className="text-[10px] font-mono text-dim">{signed(modifier(stats[a.key]))}</span>
                                    </div>
                                ))}
                            </div>
                            {info && <div className="text-xs text-dim">Starting gear: {info.gear}</div>}
                            {selectedStyle && (
                                <div className="text-xs text-dim">
                                    <span className="text-ink/80">Fighting style:</span> {selectedStyle.name} — {selectedStyle.summary}
                                </div>
                            )}
                            {appearance.trim() && <div className="text-xs text-dim"><span className="text-ink/80">Looks:</span> {appearance.trim()}</div>}
                            {backstory.trim() && <div className="text-xs text-dim line-clamp-3"><span className="text-ink/80">Story:</span> {backstory.trim()}</div>}
                        </div>
                        <p className="text-[11px] text-dim">
                            Armor class, gear, and spells are set from the class. You can change scores and details later.
                            {portraitsOn ? ' Next up: painting their portrait.' : ''}
                        </p>
                    </div>
                )}

                <div className="flex gap-2 mt-8 sticky bottom-0 py-3 bg-bg/90 backdrop-blur safe-bottom">
                    {step > 0 && <Button onClick={() => setStep(step - 1)}><IconBack size={14} /> Back</Button>}
                    <span className="flex-1" />
                    {step < reviewStep
                        ? <Button tone="violet" disabled={!canNext} onClick={() => setStep(step + 1)}>Next <IconChevronRight size={14} /></Button>
                        : <Button tone="violet" size="lg" busy={busy} onClick={create}><IconSparkle size={14} /> {portraitsOn ? 'Create & paint portrait' : `Create ${name.trim() || 'character'}`}</Button>}
                </div>
        </main>
    );
}
