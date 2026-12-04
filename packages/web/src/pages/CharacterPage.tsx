/**
 * A character's full sheet, with editing (details, scores, story), portraits,
 * voice, and delete.
 */
import { useEffect, useState } from 'react';
import type { FightingStyle } from '@agentic-dungeons/engine';
import { CHARACTER_CREATION_NOTE, getCreationClass } from '@agentic-dungeons/engine/character-options';
import { effectiveFightingStyle } from '@agentic-dungeons/engine/class-features';
import { IconBack, IconEdit, IconTrash } from '../components/icons';
import { AbilityEditor } from '../components/sheet/Abilities';
import { CharacterSheet } from '../components/sheet/CharacterSheet';
import { FightingStylePicker } from '../components/sheet/FightingStylePicker';
import { Button, confirmDialog, cx, Field, inputClass, Modal, Spinner } from '../components/ui';
import { api, type CharacterInput } from '../lib/api';
import { CLASSES, GENDERS, RACES } from '../lib/rules';
import type { CharacterView } from '../lib/types';
import { Link, navigate } from '../router';
import { attempt, useApp } from '../store/app';

export function EditCharacter({ c, onClose, onSaved }: { c: CharacterView; onClose: () => void; onSaved: (c: CharacterView) => void }) {
    const [name, setName] = useState(c.name);
    const [gender, setGender] = useState(c.gender ?? '');
    const [race, setRace] = useState(c.race ?? '');
    const [cls, setCls] = useState(c.class ?? '');
    const [fightingStyle, setFightingStyle] = useState<FightingStyle>(effectiveFightingStyle(c.class, c.fighting_style) ?? 'dueling');
    const [level, setLevel] = useState(c.level);
    const [stats, setStats] = useState(c.stats ?? { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 });
    const [backstory, setBackstory] = useState(c.backstory ?? '');
    const [busy, setBusy] = useState(false);
    const isFighter = cls.trim().toLowerCase() === 'fighter';
    const genders = GENDERS.some(g => g === gender) || !gender ? [...GENDERS] : [gender, ...GENDERS];
    const races = RACES.some(r => r.name === race) || !race ? RACES.map(r => r.name) : [race, ...RACES.map(r => r.name)];
    const classes = CLASSES.some(k => k.name === c.class) || !c.class ? CLASSES.map(k => k.name) : [c.class, ...CLASSES.map(k => k.name)];

    const save = async () => {
        setBusy(true);
        const input: CharacterInput = {
            name: name.trim(), gender: gender || null, race, class: cls, level, stats, backstory,
            fighting_style: isFighter ? fightingStyle : null,
        };
        const updated = await attempt(() => api.updateCharacter(c.id, input));
        setBusy(false);
        if (updated) { onSaved(updated); onClose(); }
    };

    return (
        <Modal title={`Edit ${c.name}`} onClose={onClose} wide
            footer={<><Button tone="ghost" onClick={onClose}>Cancel</Button><Button tone="violet" busy={busy} disabled={!name.trim()} onClick={save}>Save</Button></>}>
            <div className="space-y-4">
                <Field label="Name"><input className={inputClass} value={name} onChange={e => setName(e.target.value)} maxLength={60} /></Field>
                <div>
                    <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Gender</div>
                    <div className="flex flex-wrap gap-2">
                        {genders.map(g => (
                            <button key={g} type="button" aria-pressed={gender === g}
                                onClick={() => setGender(curr => (curr === g ? '' : g))}
                                className={cx(
                                    'px-3 py-1.5 rounded-full border text-xs font-medium transition-colors',
                                    gender === g
                                        ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                        : 'bg-surface border-line text-dim hover:border-dim/50 hover:text-ink',
                                )}>
                                {g}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                    <Field label="Race">
                        <select className={inputClass} value={race} onChange={e => setRace(e.target.value)}>
                            <option value="">—</option>{races.map(r => <option key={r}>{r}</option>)}
                        </select>
                    </Field>
                    <Field label="Class">
                        <select className={inputClass} value={cls} onChange={e => setCls(e.target.value)}>
                            <option value="" disabled={!!c.class}>—</option>{classes.map(k => (
                                <option key={k} value={k} disabled={!getCreationClass(k) && k !== c.class}>
                                    {k}{!getCreationClass(k) && k !== c.class ? ' (not yet available)' : ''}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field label="Level">
                        <select className={inputClass} value={level} onChange={e => setLevel(Number(e.target.value))}>
                            {Array.from({ length: 20 }, (_, i) => i + 1).map(l => <option key={l} value={l}>{l}</option>)}
                        </select>
                    </Field>
                </div>
                <p className="text-[11px] text-dim">{CHARACTER_CREATION_NOTE} Existing characters can keep their class.</p>
                {isFighter && (
                    <FightingStylePicker value={fightingStyle} onChange={setFightingStyle} />
                )}
                {(cls !== (c.class ?? '') || level !== c.level) && (
                    <p className="text-[11px] text-amber-200/80">HP is recalculated (and refilled) for the new class or level. Gear and spells stay as they are.</p>
                )}
                <div>
                    <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Ability scores</div>
                    <AbilityEditor stats={stats} onChange={setStats} />
                </div>
                <Field label="Backstory">
                    <textarea className={cx(inputClass, 'resize-none')} rows={5} value={backstory} onChange={e => setBackstory(e.target.value)} />
                </Field>
                <p className="text-[11px] text-dim">Appearance, portraits, and voice are on the Bio tab.</p>
            </div>
        </Modal>
    );
}

export function CharacterPage({ id }: { id: string }) {
    const [c, setC] = useState<CharacterView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const me = useApp(s => s.me);
    const chooseCharacter = useApp(s => s.chooseCharacter);
    const loadCampaigns = useApp(s => s.loadCampaigns);
    const toast = useApp(s => s.toast);
    const version = useApp(s => s.characterVersion[id] ?? 0);

    useEffect(() => {
        api.character(id).then(r => setC(r.character)).catch(err => setError(err.message));
    }, [id, version]);

    if (error) {
        return (
            <main className="max-w-3xl mx-auto px-4 sm:px-8 py-12 text-center space-y-4">
                <p className="text-sm text-red-300">{error}</p>
                <Button onClick={() => navigate('/')}>Back to characters</Button>
            </main>
        );
    }
    if (!c) return <div className="py-20 flex justify-center text-dim"><Spinner size={22} /></div>;

    const handleUpdated = (updated: CharacterView) => {
        setC(updated);
        if (updated.id === me?.id) chooseCharacter(updated);
    };

    const isMe = c.id === me?.id;
    const dead = c.died_at != null;

    return (
        <main className="max-w-3xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <Link to="/" className="inline-flex items-center gap-1 text-xs text-dim hover:text-ink transition-colors -ml-1 px-1 py-0.5 rounded-lg">
                    <IconBack size={14} /><span>Characters</span>
                </Link>
                <div className="flex items-center gap-2">
                    {!isMe && !dead && (
                        <Button tone="blue" size="sm" onClick={() => { chooseCharacter(c); toast(`Now playing as ${c.name}`, 'success'); navigate('/campaigns'); }}>
                            Play as {c.name}
                        </Button>
                    )}
                    <Button tone="violet" size="sm" onClick={() => setEditing(true)}>
                        <IconEdit size={13} /> Edit details
                    </Button>
                </div>
            </div>

            <div className="rounded-2xl border border-line bg-surface/40 overflow-hidden">
                <CharacterSheet character={c} editable onChanged={handleUpdated} />
            </div>

            <div className="flex items-center justify-end pt-2">
                <Button tone="danger" size="sm" onClick={async () => {
                    if (!await confirmDialog(<>Delete <b>{c.name}</b>? They'll leave every party they're in.</>, { confirmLabel: 'Delete', danger: true })) return;
                    if (!await attempt(() => api.deleteCharacter(c.id))) return;
                    if (c.id === useApp.getState().me?.id) useApp.getState().forgetCharacter();
                    void loadCampaigns();
                    navigate('/');
                }}><IconTrash size={13} /> Delete character</Button>
            </div>

            {editing && <EditCharacter c={c} onClose={() => setEditing(false)} onSaved={handleUpdated} />}
        </main>
    );
}
