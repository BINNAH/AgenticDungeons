/**
 * The first screen: choose the character you play. They're who you are at
 * every table (other players see their name and portrait, not yours), and
 * they join a campaign's party when you start or join it.
 *
 * Also the gate in front of every play screen: open a session link without
 * a character and you choose one here, then carry on to that link.
 */
import { useEffect, useState } from 'react';
import { IconBook, IconChevronRight, IconPlus, IconSparkle, IconTrash } from '../components/icons';
import { PageHeader, StatusBanner } from '../components/shell';
import { Avatar, Badge, Button, confirmDialog, cx, IconButton, SectionTitle, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { createQuickStartHero, PREMADE_HEROES, type PremadeHero } from '../lib/premade-heroes';
import { classInfo, previewHp } from '../lib/rules';
import type { CharacterView } from '../lib/types';
import { navigate, useLocation } from '../router';
import { attempt, useApp } from '../store/app';

function CharacterCard({ c, current, onChoose, onDelete }: { c: CharacterView; current: boolean; onChoose: () => void; onDelete: () => void }) {
    const dead = c.died_at != null;
    return (
        <div className={cx('group flex items-center gap-3 pl-3.5 pr-2 py-3 rounded-2xl border transition-colors',
            current ? 'bg-sky-500/10 border-sky-400/40' : 'bg-surface border-line', !dead && 'hover:bg-surface2 hover:border-dim/40')}>
            <button type="button" onClick={onChoose} disabled={dead} className="flex-1 min-w-0 flex items-center gap-3 text-left disabled:cursor-not-allowed"
                aria-label={dead ? `${c.name} has died` : `Play as ${c.name}`}>
                <Avatar name={c.name} url={c.portraitUrl} size="lg" dead={dead} />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                        <span className={cx('font-display text-base truncate', dead ? 'text-dim' : 'text-ink')}>{c.name}</span>
                        {current && !dead && <Badge tone="blue">Playing</Badge>}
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

export function QuickStartHeroes({ creatingId, onPick, gate }: {
    creatingId: string | null;
    onPick: (hero: PremadeHero) => void;
    gate: boolean;
}) {
    return (
        <section className="space-y-3" aria-label="Quick-start heroes">
            <SectionTitle action={
                <span className="inline-flex items-center gap-1 text-[11px] text-violet-300/90">
                    <IconSparkle size={12} /> One-tap Lv 1
                </span>
            }>
                Quick-start hero
            </SectionTitle>
            <p className="text-xs text-dim -mt-1.5">
                {gate
                    ? 'No character yet? Tap a ready-made hero to join the table right away.'
                    : 'Jump straight in with a ready-made Level 1 hero—no setup wizard required.'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {PREMADE_HEROES.map(hero => {
                    const info = classInfo(hero.class);
                    const hp = previewHp(hero.class, hero.level, hero.stats);
                    const busy = creatingId === hero.id;
                    return (
                        <button
                            key={hero.id}
                            type="button"
                            disabled={creatingId !== null}
                            onClick={() => onPick(hero)}
                            aria-label={`Quick-start as ${hero.name}, Level ${hero.level} ${hero.race} ${hero.class}`}
                            className={cx(
                                'group flex items-start gap-3 p-3.5 rounded-2xl border bg-surface border-line text-left transition-colors',
                                'enabled:hover:bg-surface2 enabled:hover:border-violet-400/50 disabled:opacity-55 disabled:cursor-wait',
                            )}
                        >
                            <span className="w-10 h-10 rounded-xl bg-surface2 border border-line flex items-center justify-center text-xl shrink-0">
                                {busy ? <Spinner size={18} className="text-violet-300" /> : (info?.icon ?? '⚔️')}
                            </span>
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <span className="font-display text-sm text-ink truncate">{hero.name}</span>
                                </div>
                                <div className="text-[11px] text-dim mt-0.5 truncate">
                                    {hero.race} {hero.class} · Lv {hero.level} · HP {hp}
                                </div>
                                <div className="text-[11px] text-dim/80 mt-1 line-clamp-1">{hero.tagline}</div>
                            </div>
                            <IconChevronRight size={16} className="text-dim group-hover:text-violet-300 shrink-0 self-center" />
                        </button>
                    );
                })}
            </div>
        </section>
    );
}

export function ChooseCharacterPage() {
    const [characters, setCharacters] = useState<CharacterView[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [creatingHeroId, setCreatingHeroId] = useState<string | null>(null);
    const me = useApp(s => s.me);
    const choose = useApp(s => s.chooseCharacter);
    const forget = useApp(s => s.forgetCharacter);
    const loadCampaigns = useApp(s => s.loadCampaigns);
    const portraitsEnabled = useApp(s => !!s.status?.images.enabled);
    const clearPortraitError = useApp(s => s.clearPortraitError);
    const setPortraitError = useApp(s => s.setPortraitError);
    const toast = useApp(s => s.toast);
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

    const quickStart = async (hero: PremadeHero) => {
        if (creatingHeroId) return;
        setCreatingHeroId(hero.id);
        const created = await attempt(() => createQuickStartHero(
            hero,
            (characters ?? []).map(c => c.name),
            {
                createCharacter: api.createCharacter,
                generatePortraits: api.generatePortraits,
                portraitsEnabled,
                clearPortraitError,
                setPortraitError,
                toast,
            },
        ));
        setCreatingHeroId(null);
        if (!created) return;
        pick(created);
    };

    const remove = async (c: CharacterView) => {
        if (!await confirmDialog(<>Delete <b>{c.name}</b>? They'll leave every party they're in.</>, { confirmLabel: 'Delete', danger: true })) return;
        if (!await attempt(() => api.deleteCharacter(c.id))) return;
        if (c.id === me?.id) forget();
        load();
        void loadCampaigns();
    };

    // The one you played last comes first.
    const sorted = characters && me ? [...characters].sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id)) : characters;

    return (
        <main className="max-w-3xl mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-6">
            <PageHeader
                title="Choose your character"
                subtitle={gate ? "Pick who you play, then you're on your way." : 'Who you play at the table. Everyone sees their name, not yours.'}
                actions={
                    <Button tone="violet" onClick={() => navigate('/characters/new')}>
                        <IconPlus size={15} /> New character
                    </Button>
                }
            />

            <StatusBanner />

            {error && <p className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</p>}

            {sorted === null ? <div className="py-12 flex justify-center text-dim"><Spinner /></div> : (
                <div className="space-y-6">
                    {sorted.length > 0 && (
                        <div className="space-y-2.5">
                            {sorted.map(c => <CharacterCard key={c.id} c={c} current={c.id === me?.id} onChoose={() => pick(c)} onDelete={() => remove(c)} />)}
                        </div>
                    )}

                    <QuickStartHeroes creatingId={creatingHeroId} onPick={quickStart} gate={gate} />

                    <button type="button" onClick={() => navigate('/characters/new')}
                        className={cx('w-full flex items-center justify-center gap-2 px-4 rounded-2xl border-2 border-dashed border-line hover:border-violet-400/50 hover:bg-violet-400/5 text-dim hover:text-violet-300 transition-all text-sm',
                            sorted.length ? 'py-4' : 'py-6')}>
                        <IconPlus size={16} /> {sorted.length ? 'Create a custom character' : 'Or build a custom character'}
                    </button>
                </div>
            )}
        </main>
    );
}
