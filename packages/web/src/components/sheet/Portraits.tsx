/**
 * Portraits: the gallery (main + expressions) with a lightbox, and the
 * studio that generates them from the character's appearance.
 *
 * Generation is asynchronous: the request returns at once and progress
 * arrives over the WebSocket (portrait_progress → portrait_done).
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../lib/api';
import { suggestAppearance } from '../../lib/appearance';
import type { CharacterView, PortraitInfo } from '../../lib/types';
import { attempt, useApp, type PortraitProgress } from '../../store/app';
import { IconDice, IconImage, IconSparkle, IconX } from '../icons';
import { Button, cx, inputClass } from '../ui';

const STANDALONE_STATUS = /^(?:Starting|Downloading|Loading|Describing|Waiting)\b/i;

export function describePortraitProgress(progress: PortraitProgress | undefined): {
    label: string;
    counter: string | null;
    percent: number;
} {
    if (!progress) return { label: 'Painting portrait…', counter: null, percent: 6 };
    const variant = progress.variant && progress.variant !== 'done' ? progress.variant : 'portrait';
    const hasSteps = Boolean(progress.step && progress.totalSteps);
    const stepText = hasSteps ? `Step ${progress.step}/${progress.totalSteps}` : null;
    const isStepOnlyStatus = progress.status ? /^Step\s+\d/i.test(progress.status) : false;

    let label: string;
    if (progress.variant === 'done') {
        label = 'Finishing portrait…';
    } else if (progress.status && STANDALONE_STATUS.test(progress.status)) {
        label = progress.status;
    } else if (progress.status && !isStepOnlyStatus) {
        label = `Painting ${variant} · ${progress.status}`;
    } else if (stepText && progress.total > 1) {
        label = `Painting ${variant} · ${stepText}`;
    } else {
        label = `Painting ${variant}…`;
    }

    const counter = progress.total === 1 && stepText
        ? stepText
        : `${progress.done}/${progress.total}`;

    const sub = hasSteps ? Math.min(1, progress.step! / progress.totalSteps!) : 0;
    const percent = Math.max(6, Math.min(100, ((progress.done + sub) / Math.max(1, progress.total)) * 100));
    return { label, counter, percent };
}

export function Lightbox({ images, start, onClose }: { images: PortraitInfo[]; start: number; onClose: () => void }) {
    const [i, setI] = useState(start);
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowLeft') setI(n => Math.max(0, n - 1));
            if (e.key === 'ArrowRight') setI(n => Math.min(images.length - 1, n + 1));
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [images.length, onClose]);
    const img = images[i];
    if (!img) return null;
    return createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-sm anim-fade-in" onClick={onClose}>
            <img src={img.url} alt={img.label} className="max-w-[92vw] max-h-[80vh] rounded-2xl shadow-2xl border border-line object-contain" onClick={e => e.stopPropagation()} />
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full bg-black/60 border border-white/10 text-white/85 text-sm capitalize">{img.label}</div>
            {i > 0 && <button type="button" aria-label="Previous" onClick={e => { e.stopPropagation(); setI(i - 1); }} className="absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white/85 text-2xl">‹</button>}
            {i < images.length - 1 && <button type="button" aria-label="Next" onClick={e => { e.stopPropagation(); setI(i + 1); }} className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white/85 text-2xl">›</button>}
            <button type="button" aria-label="Close" onClick={onClose} className="absolute top-4 right-4 w-10 h-10 rounded-full bg-black/60 border border-white/20 text-white/85 flex items-center justify-center"><IconX /></button>
        </div>,
        document.body,
    );
}

/** The character's portraits, reloaded whenever the character changes. */
export function usePortraits(characterId: string): PortraitInfo[] {
    const version = useApp(s => s.characterVersion[characterId] ?? 0);
    const [list, setList] = useState<PortraitInfo[]>([]);
    useEffect(() => {
        let live = true;
        api.character(characterId).then(r => { if (live) setList(r.portraits); }).catch(() => {});
        return () => { live = false; };
    }, [characterId, version]);
    // Main first, then expressions.
    return [...list].sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.key.localeCompare(b.key)));
}

export function PortraitGallery({ character, portraits }: { character: CharacterView; portraits: PortraitInfo[] }) {
    const [open, setOpen] = useState<number | null>(null);
    // The portrait list is reloaded on every change, so it beats a possibly stale character.
    const main = portraits.find(p => p.key === 'main')?.url ?? character.portraitUrl;
    const images: PortraitInfo[] = portraits.length ? portraits : main ? [{ key: 'main', label: 'Portrait', url: main }] : [];
    if (!images.length) return null;
    const expressions = images.filter(p => p.key !== 'main');
    return (
        <div>
            {main && (
                <button type="button" onClick={() => setOpen(Math.max(0, images.findIndex(p => p.key === 'main')))} className="block mx-auto">
                    <img src={main} alt={character.name} className="w-44 h-44 sm:w-52 sm:h-52 rounded-2xl object-cover border-2 border-line shadow-lg hover:opacity-90 transition-opacity" />
                </button>
            )}
            {expressions.length > 0 && (
                <div className="mt-3 flex gap-2 justify-center overflow-x-auto pb-1">
                    {expressions.map(p => (
                        <button key={p.key} type="button" onClick={() => setOpen(images.indexOf(p))} className="shrink-0 text-center group">
                            <img src={p.url} alt={p.label} className="w-14 h-14 rounded-lg object-cover border border-line group-hover:border-violet-400/50 transition-colors" />
                            <span className="text-[9px] text-dim capitalize mt-0.5 block">{p.key}</span>
                        </button>
                    ))}
                </div>
            )}
            {open !== null && <Lightbox images={images} start={open} onClose={() => setOpen(null)} />}
        </div>
    );
}

/** Edit the appearance and generate portraits from it. */
export function PortraitStudio({ character, onSaved }: { character: CharacterView; onSaved?: (c: CharacterView) => void }) {
    const status = useApp(s => s.status);
    const progress = useApp(s => s.portraits[character.id]);
    const setPortraitError = useApp(s => s.setPortraitError);
    const clearPortraitError = useApp(s => s.clearPortraitError);
    const toast = useApp(s => s.toast);
    const [appearance, setAppearance] = useState(character.appearance ?? '');
    const [starting, setStarting] = useState<false | 'preview' | 'full' | 'expressions'>(false);
    const [lookSeed, setLookSeed] = useState(1);
    const running = !!progress || character.portraitsGenerating;

    useEffect(() => { setAppearance(character.appearance ?? ''); }, [character.id, character.appearance]);

    const save = useCallback(async (nextValue?: string) => {
        const trimmed = (nextValue ?? appearance).trim();
        if (trimmed === (character.appearance ?? '')) return character;
        const updated = await attempt(() => api.updateCharacter(character.id, { appearance: trimmed }));
        if (updated) onSaved?.(updated);
        return updated;
    }, [appearance, character, onSaved]);

    const shuffle = () => {
        let next = lookSeed;
        let suggested = suggestAppearance(character.race ?? '', character.class ?? '', next, character.gender ?? '');
        if (suggested === appearance.trim()) {
            next += 1;
            suggested = suggestAppearance(character.race ?? '', character.class ?? '', next, character.gender ?? '');
        }
        setLookSeed(next + 1);
        setAppearance(suggested);
    };

    const generate = async (mode: 'preview' | 'full' | 'expressions') => {
        setStarting(mode);
        try {
            if (!(await save())) return;
            clearPortraitError(character.id);
            await api.generatePortraits(character.id, mode);
        } catch (err) {
            const msg = (err as Error).message;
            setPortraitError(character.id, msg);
            toast(msg, 'error');
        } finally {
            setStarting(false);
        }
    };

    const enabled = status?.images.enabled;
    const canSuggest = !!(character.race || character.class);
    return (
        <div className="space-y-2.5">
            <div className="block">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label htmlFor={`appearance-${character.id}`} className="text-[11px] font-semibold text-dim uppercase tracking-wider">Appearance</label>
                    {canSuggest && (
                        <button type="button" onClick={shuffle} disabled={running}
                            className="inline-flex items-center gap-1 text-[11px] text-violet-300 hover:text-violet-200 disabled:opacity-40 transition-colors">
                            <IconDice size={12} /> Shuffle look
                        </button>
                    )}
                </div>
                <textarea id={`appearance-${character.id}`} value={appearance} onChange={e => setAppearance(e.target.value)} onBlur={() => void save()} rows={3}
                    placeholder="Tall half-elf, copper hair in a braid, green cloak, a scar across one eyebrow…"
                    className={cx(inputClass, 'resize-none')} />
            </div>
            {character.appearance_expanded && (
                <details className="text-xs text-dim">
                    <summary className="select-none hover:text-ink">The look the portraits use</summary>
                    <p className="mt-1.5 px-3 py-2 rounded-lg bg-violet-500/10 border border-violet-500/20 leading-relaxed">{character.appearance_expanded}</p>
                </details>
            )}
            {enabled ? (
                <>
                    <div className="flex gap-2">
                        <Button tone="violet" className="flex-1" onClick={() => generate('preview')} disabled={!appearance.trim() || running} busy={starting === 'preview'}>
                            <IconImage size={14} /> {character.portraitUrl ? 'New portrait' : 'Portrait'}
                        </Button>
                        <Button tone="green" className="flex-1" onClick={() => generate(character.portraitUrl ? 'expressions' : 'full')} disabled={!appearance.trim() || running} busy={starting === 'full' || starting === 'expressions'}
                            title="Twelve expressions including neutral, plus a wounded portrait. Keeps your existing base portrait.">
                            <IconSparkle size={14} /> {character.portraitUrl ? 'Expressions' : 'Full set'}
                        </Button>
                    </div>
                    {running && (() => {
                        const view = describePortraitProgress(progress);
                        return (
                            <div className="rounded-lg bg-surface2 px-3 py-2">
                                <div className="flex justify-between gap-2 text-[11px] text-dim mb-1">
                                    <span className="truncate">{view.label}</span>
                                    {view.counter && <span className="shrink-0 tabular-nums">{view.counter}</span>}
                                </div>
                                <div className="h-1.5 rounded-full bg-bg overflow-hidden">
                                    <div className="h-full bg-violet-400/70 rounded-full transition-all duration-300"
                                        style={{ width: `${view.percent}%` }} />
                                </div>
                            </div>
                        );
                    })()}
                </>
            ) : (
                <p className="text-[11px] text-dim">{status && !status.images.enabled ? status.images.hint : 'Checking portrait support…'}</p>
            )}
        </div>
    );
}
