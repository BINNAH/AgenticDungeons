/**
 * Portraits: the gallery (main + expressions) with a lightbox, and the
 * studio that generates them from the character's appearance.
 *
 * Generation is asynchronous: the request returns at once and progress
 * arrives over the WebSocket (portrait_progress → portrait_done).
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { EXPRESSION_VARIANTS } from '@agentic-dungeons/server/portrait-expressions';
import { api } from '../../lib/api';
import { suggestAppearance } from '../../lib/appearance';
import type { CharacterView, PortraitInfo } from '../../lib/types';
import { attempt, useApp, type PortraitProgress } from '../../store/app';
import { IconDice, IconImage, IconSparkle, IconX } from '../icons';
import { Button, cx, inputClass, Spinner } from '../ui';
import { usePortraitExpression } from '../usePortraitExpression';

const STANDALONE_STATUS = /^(?:Starting|Downloading|Loading|Describing|Waiting)\b/i;
const EXPRESSION_ORDER = new Map(EXPRESSION_VARIANTS.map((v, i) => [v.key, i]));

/** Main portrait first, then expressions in generation order (unknown keys last). */
export function sortPortraits(list: readonly PortraitInfo[]): PortraitInfo[] {
    return [...list].sort((a, b) => {
        if (a.key === 'main') return -1;
        if (b.key === 'main') return 1;
        const ai = EXPRESSION_ORDER.get(a.key);
        const bi = EXPRESSION_ORDER.get(b.key);
        if (ai !== undefined && bi !== undefined) return ai - bi;
        if (ai !== undefined) return -1;
        if (bi !== undefined) return 1;
        return a.key.localeCompare(b.key);
    });
}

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
    const clamped = Math.min(i, images.length - 1);
    const img = images[clamped];
    const expression = usePortraitExpression(img?.url);
    if (!img) return null;
    const showExpression = expression && expression.toLowerCase() !== img.label.toLowerCase();
    const caption = showExpression ? `${img.label} — ${expression}` : img.label;
    return createPortal(
        <div role="dialog" aria-modal="true" aria-label={caption} className="fixed inset-0 z-[100] flex flex-col gap-3 items-center justify-center bg-black/85 backdrop-blur-sm anim-fade-in" onClick={onClose}>
            <img src={img.url} alt={caption} className="max-w-[92vw] max-h-[min(80vh,calc(100dvh-9rem))] rounded-2xl shadow-2xl border border-line object-contain" onClick={e => e.stopPropagation()} />
            <div className="max-w-[92vw] shrink-0 px-4 py-2 rounded-2xl bg-black/60 border border-white/10 text-center text-white/85 text-sm">
                <div>{img.label}</div>
                {showExpression && <div className="mt-0.5 text-xs text-white/60">Expression: <span className="font-medium text-white/90">{expression}</span></div>}
            </div>
            {clamped > 0 && <button type="button" aria-label="Previous" onClick={e => { e.stopPropagation(); setI(clamped - 1); }} className="absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white/85 text-2xl">‹</button>}
            {clamped < images.length - 1 && <button type="button" aria-label="Next" onClick={e => { e.stopPropagation(); setI(clamped + 1); }} className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/60 border border-white/20 text-white/85 text-2xl">›</button>}
            <button type="button" aria-label="Close" onClick={onClose} className="absolute top-4 right-4 w-10 h-10 rounded-full bg-black/60 border border-white/20 text-white/85 flex items-center justify-center"><IconX /></button>
        </div>,
        document.body,
    );
}

/** The character's portraits, updated live as each expression finishes and reloaded on character changes. */
export function usePortraits(characterId: string): PortraitInfo[] {
    const version = useApp(s => s.characterVersion[characterId] ?? 0);
    const live = useApp(s => s.characterPortraits?.[characterId]);
    const [fetched, setFetched] = useState<{ id: string; list: PortraitInfo[] }>({ id: characterId, list: [] });
    useEffect(() => {
        let active = true;
        const before = useApp.getState().characterPortraits?.[characterId];
        api.character(characterId).then(r => {
            if (!active) return;
            setFetched({ id: characterId, list: r.portraits });
            if (useApp.getState().characterPortraits?.[characterId] === before && typeof useApp.setState === 'function') {
                useApp.setState(s => ({
                    characterPortraits: { ...s.characterPortraits, [characterId]: r.portraits },
                }));
            }
        }).catch(() => {});
        return () => { active = false; };
    }, [characterId, version]);
    const list = live ?? (fetched.id === characterId ? fetched.list : []);
    return sortPortraits(list);
}

export interface ExpressionSlotSpec {
    key: string;
    label: string;
}

/** Expression thumbnails that appear one by one as a batch paints, with live active and queued slots. */
export function ExpressionStrip({
    images,
    progress,
    variants = EXPRESSION_VARIANTS,
    includeMain = false,
    onOpen,
    centered = true,
    className,
}: {
    images: PortraitInfo[];
    progress?: PortraitProgress;
    variants?: readonly ExpressionSlotSpec[];
    includeMain?: boolean;
    onOpen: (index: number) => void;
    centered?: boolean;
    className?: string;
}) {
    const byKey = new Map(images.map(p => [p.key, p]));
    const paintingBatch = !!progress && progress.total > 1;
    const existingExpressions = images.filter(p => p.key !== 'main');
    if (!paintingBatch && existingExpressions.length === 0) return null;

    const slots: ExpressionSlotSpec[] = [];
    const seen = new Set<string>();
    const add = (key: string, label: string) => {
        if (seen.has(key)) return;
        seen.add(key);
        slots.push({ key, label });
    };

    if (includeMain) {
        const mainPortrait = byKey.get('main');
        if (mainPortrait) add('main', mainPortrait.label);
    }
    if (paintingBatch) {
        for (const v of variants) add(v.key, byKey.get(v.key)?.label ?? v.label);
        for (const p of existingExpressions) add(p.key, p.label);
    } else {
        for (const p of existingExpressions) add(p.key, p.label);
    }

    return (
        <div
            className={cx('flex flex-wrap gap-2', centered ? 'justify-center' : 'justify-start', className)}
            aria-label="Portrait expressions"
        >
            {slots.map(slot => {
                const ready = byKey.get(slot.key);
                const isPainting = paintingBatch && progress.variant === slot.key;
                const stepBadge = isPainting && progress.step && progress.totalSteps
                    ? `${progress.step}/${progress.totalSteps}` : null;

                if (ready) {
                    return (
                        <button
                            key={slot.key}
                            type="button"
                            onClick={() => onOpen(images.indexOf(ready))}
                            aria-label={isPainting ? `Painting ${slot.label}` : slot.label}
                            className="shrink-0 text-center group"
                        >
                            <div className={cx(
                                'relative w-14 h-14 rounded-lg overflow-hidden border transition-colors',
                                isPainting ? 'border-violet-400/80 ring-2 ring-violet-400/30' : 'border-line group-hover:border-violet-400/50',
                            )}>
                                <img key={ready.url} src={ready.url} alt={ready.label} className="w-full h-full object-cover anim-fade-in" />
                                {isPainting && (
                                    <div className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-0.5">
                                        <Spinner size={14} className="text-violet-300" />
                                        {stepBadge && <span className="text-[8px] font-medium text-white/90 tabular-nums leading-none">{stepBadge}</span>}
                                    </div>
                                )}
                            </div>
                            <span className={cx('text-[9px] mt-0.5 block leading-tight', isPainting ? 'text-violet-300 font-medium' : 'text-dim')}>
                                {slot.label}
                            </span>
                        </button>
                    );
                }

                if (isPainting) {
                    return (
                        <div key={slot.key} role="status" aria-label={`Painting ${slot.label}`} className="shrink-0 text-center">
                            <div className="w-14 h-14 rounded-lg border border-violet-400/70 bg-violet-500/10 ring-2 ring-violet-400/20 flex flex-col items-center justify-center gap-0.5">
                                <Spinner size={15} className="text-violet-300" />
                                {stepBadge && <span className="text-[8px] font-medium text-violet-200 tabular-nums leading-none">{stepBadge}</span>}
                            </div>
                            <span className="text-[9px] text-violet-300 font-medium mt-0.5 block leading-tight">{slot.label}</span>
                        </div>
                    );
                }

                return (
                    <div key={slot.key} aria-label={`${slot.label} queued`} className="shrink-0 text-center">
                        <div className="w-14 h-14 rounded-lg border border-dashed border-line/70 bg-surface2/50 flex items-center justify-center">
                            <span className="w-1.5 h-1.5 rounded-full bg-dim/30" />
                        </div>
                        <span className="text-[9px] text-dim/60 mt-0.5 block leading-tight">{slot.label}</span>
                    </div>
                );
            })}
        </div>
    );
}

export function PortraitGallery({ character, portraits, progress: progressProp }: {
    character: CharacterView;
    portraits: PortraitInfo[];
    progress?: PortraitProgress;
}) {
    const [open, setOpen] = useState<number | null>(null);
    const storeProgress = useApp(s => s.portraits?.[character.id]);
    const progress = progressProp ?? storeProgress;
    // The portrait list is reloaded on every change, so it beats a possibly stale character.
    const sorted = sortPortraits(portraits);
    const main = sorted.find(p => p.key === 'main')?.url ?? character.portraitUrl;
    const images: PortraitInfo[] = sorted.length ? sorted : main ? [{ key: 'main', label: 'Portrait', url: main }] : [];
    const paintingBatch = !!progress && progress.total > 1;
    if (!images.length && !paintingBatch) return null;
    const isPaintingMain = progress?.variant === 'main';
    return (
        <div>
            {main && (
                <button type="button" onClick={() => setOpen(Math.max(0, images.findIndex(p => p.key === 'main')))} className="relative block mx-auto group">
                    <img
                        key={main}
                        src={main}
                        alt={character.name}
                        className={cx(
                            'w-44 h-44 sm:w-52 sm:h-52 rounded-2xl object-cover border-2 shadow-lg transition-opacity anim-fade-in',
                            isPaintingMain ? 'border-violet-400/70 ring-2 ring-violet-400/25 opacity-80' : 'border-line group-hover:opacity-90',
                        )}
                    />
                    {isPaintingMain && (
                        <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] text-violet-200 border border-violet-400/30">
                            <Spinner size={11} className="text-violet-300" /> Painting
                        </span>
                    )}
                </button>
            )}
            <ExpressionStrip images={images} progress={progress} onOpen={setOpen} className={main ? 'mt-3' : undefined} />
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
