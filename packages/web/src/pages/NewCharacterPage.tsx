/**
 * Character creation, one step at a time: who they are, ability scores,
 * their story, a final check, then (optionally) a portrait and a voice.
 * From the first screen, you can then play as them; coming from a campaign
 * (adding a companion), they join its party.
 */
import { useEffect, useState } from 'react';
import { CHARACTER_CREATION_NOTE, getCreationClass } from '@agentic-dungeons/engine/character-options';
import { IconBack, IconChevronRight, IconSparkle } from '../components/icons';
import { AbilityPicker, type Method } from '../components/sheet/Abilities';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { AppHeader } from '../components/shell';
import { Button, cx, Field, inputClass } from '../components/ui';
import { api } from '../lib/api';
import { ABILITIES, CLASSES, classInfo, modifier, previewHp, RACES, signed, suggestStats } from '../lib/rules';
import type { CharacterStats, CharacterView } from '../lib/types';
import { navigate } from '../router';
import { attempt, useApp } from '../store/app';

const STEPS = ['Hero', 'Abilities', 'Story', 'Review'] as const;

function Steps({ at }: { at: number }) {
    return (
        <ol className="flex items-center gap-1.5 mb-6" aria-label="Steps">
            {STEPS.map((s, i) => (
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

export function NewCharacterPage({ campaignId }: { campaignId: string | null }) {
    const [step, setStep] = useState(0);
    const [name, setName] = useState('');
    const [race, setRace] = useState('');
    const [cls, setCls] = useState('');
    const [level, setLevel] = useState(1);
    const [method, setMethod] = useState<Method>('standard');
    const [stats, setStats] = useState<CharacterStats>(suggestStats(''));
    const [rolled, setRolled] = useState<{ total: number; dice: number[] }[] | null>(null);
    const [appearance, setAppearance] = useState('');
    const [backstory, setBackstory] = useState('');
    const [created, setCreated] = useState<CharacterView | null>(null);
    const [busy, setBusy] = useState(false);
    const portraitsOn = useApp(s => s.status?.images.enabled);
    const chooseCharacter = useApp(s => s.chooseCharacter);

    const back = campaignId ? `/campaigns/${campaignId}` : '/';
    const createdId = created?.id;
    const version = useApp(s => (createdId ? s.characterVersion[createdId] ?? 0 : 0));
    // Portraits finishing (or any other change) updates the character; reload it.
    useEffect(() => {
        if (createdId && version) api.character(createdId).then(r => setCreated(r.character)).catch(() => {});
    }, [createdId, version]);
    const pickClass = (name: string) => {
        if (!getCreationClass(name)) return;
        setCls(name);
        if (method === 'standard') setStats(suggestStats(name));
        if (method === 'roll' && rolled) setStats(suggestStats(name, rolled.map(r => r.total)));
    };

    const canNext = [name.trim() && race && getCreationClass(cls), true, true, true][step];

    const create = async () => {
        setBusy(true);
        const character = await attempt(() => api.createCharacter({
            name: name.trim(), race, class: cls, level, stats,
            appearance: appearance.trim() || undefined, backstory: backstory.trim() || undefined,
        }));
        if (character && campaignId) await attempt(() => api.addToParty(campaignId, character.id));
        setBusy(false);
        if (character) setCreated(character);
    };

    if (created) {
        return (
            <div className="flex-1">
                <AppHeader title={created.name} back={back} />
                <main className="max-w-xl mx-auto px-4 py-6 space-y-6">
                    <div className="text-center">
                        <div className="text-4xl mb-2">🎉</div>
                        <h1 className="font-display text-2xl text-ink">{created.name} is ready</h1>
                        <p className="text-sm text-dim mt-1">
                            {campaignId ? 'They joined the party. ' : ''}
                            {portraitsOn ? "Want a portrait? It's optional, and you can do it any time from their sheet." : 'Here is their sheet.'}
                        </p>
                    </div>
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
            </div>
        );
    }

    const info = classInfo(cls);
    return (
        <div className="flex-1 flex flex-col">
            <AppHeader title="New character" back={back} />
            <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-6">
                <Steps at={step} />

                {step === 0 && (
                    <div className="space-y-6">
                        <Field label="Name">
                            <input className={inputClass} value={name} onChange={e => setName(e.target.value)} placeholder="Aria Swiftwind" maxLength={60} autoFocus />
                        </Field>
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
                            <p className="text-sm text-dim mt-1">Both are optional. The DM reads the backstory, and portraits are painted from the appearance.</p>
                        </div>
                        <Field label="Appearance">
                            <textarea className={cx(inputClass, 'resize-none')} rows={3} value={appearance} onChange={e => setAppearance(e.target.value)}
                                placeholder="Lean and sharp-eyed, copper hair in a braid, a green travelling cloak, a scar across one eyebrow…" />
                        </Field>
                        <Field label="Backstory">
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
                                    <div className="text-xs text-dim">{race} {cls} · Level {level} · {previewHp(cls, level, stats)} HP</div>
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
                            {appearance.trim() && <div className="text-xs text-dim"><span className="text-ink/80">Looks:</span> {appearance.trim()}</div>}
                            {backstory.trim() && <div className="text-xs text-dim line-clamp-3"><span className="text-ink/80">Story:</span> {backstory.trim()}</div>}
                        </div>
                        <p className="text-[11px] text-dim">Armor class, gear, and spells are set from the class. You can change scores and details later.</p>
                    </div>
                )}

                <div className="flex gap-2 mt-8 sticky bottom-0 py-3 bg-bg/90 backdrop-blur safe-bottom">
                    {step > 0 && <Button onClick={() => setStep(step - 1)}><IconBack size={14} /> Back</Button>}
                    <span className="flex-1" />
                    {step < STEPS.length - 1
                        ? <Button tone="violet" disabled={!canNext} onClick={() => setStep(step + 1)}>Next <IconChevronRight size={14} /></Button>
                        : <Button tone="violet" size="lg" busy={busy} onClick={create}><IconSparkle size={14} /> Create {name.trim() || 'character'}</Button>}
                </div>
            </main>
        </div>
    );
}
