/**
 * The first screen: choose the character you play. They're who you are at
 * every table (other players see their name and portrait, not yours), and
 * they join a campaign's party when you start or join it.
 *
 * Also the gate in front of every play screen: open a session link without
 * a character and you choose one here, then carry on to that link.
 */
import { useEffect, useState } from 'react';
import { IconBook, IconChevronRight, IconLayers, IconPlus, IconSettings, IconTrash } from '../components/icons';
import { openSettings } from '../components/SettingsModal';
import { Avatar, Badge, Button, confirmDialog, cx, IconButton, Spinner } from '../components/ui';
import { api } from '../lib/api';
import type { CharacterView } from '../lib/types';
import { navigate, useLocation } from '../router';
import { attempt, useApp } from '../store/app';

function CharacterCard({ c, current, onChoose, onDelete }: { c: CharacterView; current: boolean; onChoose: () => void; onDelete: () => void }) {
    const dead = c.died_at != null;
    return (
        <div className={cx('group flex items-center gap-3 pl-3 pr-1.5 py-3 rounded-2xl border transition-colors',
            current ? 'bg-sky-500/10 border-sky-400/40' : 'bg-surface border-line', !dead && 'hover:bg-surface2 hover:border-dim/40')}>
            <button type="button" onClick={onChoose} disabled={dead} className="flex-1 min-w-0 flex items-center gap-3 text-left disabled:cursor-not-allowed"
                aria-label={dead ? `${c.name} has died` : `Play as ${c.name}`}>
                <Avatar name={c.name} url={c.portraitUrl} size="lg" dead={dead} />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                        <span className={cx('font-display text-base truncate', dead ? 'text-dim' : 'text-ink')}>{c.name}</span>
                        {current && !dead && <Badge tone="blue">Last played</Badge>}
                        {dead && <Badge tone="red">Dead</Badge>}
                    </div>
                    <div className="text-xs text-dim mt-0.5 truncate">
                        {[c.race, c.class, `Lv ${c.level}`].filter(Boolean).join(' · ')}{c.hp_max != null && ` · HP ${c.hp_max}`}{c.ac != null && ` · AC ${c.ac}`}
                    </div>
                </div>
                {!dead && <IconChevronRight size={18} className="text-dim group-hover:text-ink shrink-0" />}
            </button>
            <IconButton label={`${c.name}'s character sheet`} onClick={() => navigate(`/characters/${c.id}`)}><IconBook size={15} /></IconButton>
            <IconButton label={`Delete ${c.name}`} className="opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-red-300!" onClick={onDelete}>
                <IconTrash size={15} />
            </IconButton>
        </div>
    );
}

export function ChooseCharacterPage() {
    const [characters, setCharacters] = useState<CharacterView[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const me = useApp(s => s.me);
    const choose = useApp(s => s.chooseCharacter);
    const forget = useApp(s => s.forgetCharacter);
    const { path } = useLocation();
    // In front of a campaign or session (a shared link), you carry on to it; otherwise on to the campaigns.
    const gate = path.startsWith('/play/') || path.startsWith('/campaigns');

    const load = () => {
        api.characters().then(c => { setCharacters(c); setError(null); }).catch(err => { setCharacters([]); setError(err.message); });
    };
    useEffect(load, []);

    const pick = (c: CharacterView) => {
        choose(c);
        if (!gate) navigate('/campaigns');
    };

    const remove = async (c: CharacterView) => {
        if (!await confirmDialog(<>Delete <b>{c.name}</b>? They'll leave every party they're in.</>, { confirmLabel: 'Delete', danger: true })) return;
        if (!await attempt(() => api.deleteCharacter(c.id))) return;
        if (c.id === me?.id) forget();
        load();
    };

    // The one you played last comes first.
    const sorted = characters && me ? [...characters].sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id)) : characters;

    return (
        <div className="flex-1">
            <div className="max-w-5xl mx-auto flex justify-end px-3 pt-3">
                <Button size="sm" tone="ghost" title="Settings" aria-label="Settings" onClick={() => openSettings()}>
                    <IconSettings size={16} /><span className="hidden sm:inline">Settings</span>
                </Button>
            </div>
            <main className="max-w-xl mx-auto px-4 pt-10 pb-8 safe-top">
                <div className="text-center mb-8">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-red-500/25 to-violet-500/25 flex items-center justify-center text-red-300"><IconLayers size={28} /></div>
                    <h1 className="font-display text-3xl text-ink mt-4">Choose your character</h1>
                    <p className="text-sm text-dim mt-1.5">
                        {gate ? "Pick who you play, then you're on your way." : 'Who you play at the table. Everyone sees their name, not yours.'}
                    </p>
                </div>

                {error && <p className="mb-4 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</p>}

                {sorted === null ? <div className="py-8 flex justify-center text-dim"><Spinner /></div> : (
                    <div className="space-y-2">
                        {sorted.map(c => <CharacterCard key={c.id} c={c} current={c.id === me?.id} onChoose={() => pick(c)} onDelete={() => remove(c)} />)}
                        <button type="button" onClick={() => navigate('/characters/new')}
                            className={cx('w-full flex items-center justify-center gap-2 px-4 rounded-2xl border-2 border-dashed border-line hover:border-violet-400/50 hover:bg-violet-400/5 text-dim hover:text-violet-300 transition-all text-sm',
                                sorted.length ? 'py-4' : 'py-8')}>
                            <IconPlus size={16} /> {sorted.length ? 'Create a new character' : 'Create your first character'}
                        </button>
                    </div>
                )}
            </main>
        </div>
    );
}
