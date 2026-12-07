import { useState } from 'react';
import { IconZoomIn } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { cx, Spinner } from '../components/ui';
import type { CombatPicture, PictureProgress } from '../lib/types';
import { usePlay } from '../store/play';
import { showCombatPicture } from './combat-pictures';
import { LocationPicture } from './LocationPicture';
import { useEventHighlight } from './use-event-highlight';
import './combat-chronicle.css';

function clampPercent(progress: PictureProgress | undefined): number {
    if (typeof progress?.percent === 'number' && Number.isFinite(progress.percent)) {
        return Math.max(4, Math.min(100, Math.round(progress.percent)));
    }
    if (progress?.step && progress?.totalSteps && progress.totalSteps > 0) {
        return Math.max(4, Math.min(100, Math.round((progress.step / progress.totalSteps) * 100)));
    }
    return 6;
}

/** Compact live progress readout + bar for pending combat and scene illustrations. */
export function PictureProgressBar({ progress, fallbackLabel, className }: {
    progress?: PictureProgress;
    fallbackLabel: string;
    className?: string;
}) {
    const label = progress?.status?.trim() || fallbackLabel;
    const percent = clampPercent(progress);
    const showPercent = typeof progress?.percent === 'number' || Boolean(progress?.step && progress?.totalSteps);
    return (
        <div role="status" aria-live="polite" className={className}>
            <div className="combat-chronicle-painting-row">
                <span className="combat-chronicle-painting-label">
                    <Spinner size={12} />
                    <span>{label}</span>
                </span>
                {showPercent && <span className="combat-chronicle-painting-pct">{percent}%</span>}
            </div>
            <div
                className="combat-chronicle-progress-track"
                role="progressbar"
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
            >
                <div className="combat-chronicle-progress-fill" style={{ width: `${percent}%` }} />
            </div>
        </div>
    );
}

function BannerImage({ url, caption }: { url: string; caption: string }) {
    const [loaded, setLoaded] = useState(false);
    const recent = useEventHighlight(loaded, url);
    return (
        <img
            src={url}
            alt={caption}
            onLoad={() => setLoaded(true)}
            draggable={false}
            data-event-highlight={recent || undefined}
            className={cx('combat-chronicle-banner-img', loaded && 'is-loaded')}
        />
    );
}

/** Flush artwork banner embedded inside the unified combat Chronicle card. */
export function CombatArtworkBanner({ picture, position, eyebrow }: {
    picture: CombatPicture;
    position: 'top' | 'bottom';
    eyebrow?: string;
}) {
    const [open, setOpen] = useState(false);
    const opening = picture.kind === 'opening';
    if (picture.status === 'pending') {
        return (
            <PictureProgressBar
                progress={picture.progress}
                fallbackLabel={opening ? 'Painting the encounter…' : 'Painting this moment…'}
                className={cx('combat-chronicle-painting', position === 'bottom' && 'is-bottom')}
            />
        );
    }
    if (!picture.url) return null;
    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                aria-label={`View ${picture.caption} larger`}
                className={cx('combat-chronicle-banner', position === 'bottom' && 'is-bottom')}
            >
                <BannerImage key={picture.url} url={picture.url} caption={picture.caption} />
                <span className="combat-chronicle-banner-scrim" aria-hidden="true">
                    <span className="combat-chronicle-banner-meta">
                        {eyebrow && <span className="combat-chronicle-banner-eyebrow">{eyebrow}</span>}
                        <span className="combat-chronicle-banner-caption">{picture.caption}</span>
                    </span>
                    <span className="combat-chronicle-banner-zoom">
                        <IconZoomIn size={13} />
                    </span>
                </span>
            </button>
            {open && (
                <Lightbox
                    images={[{ key: picture.toolCallId, label: picture.caption, url: picture.url }]}
                    start={0}
                    onClose={() => setOpen(false)}
                />
            )}
        </>
    );
}

/** Standalone combat picture (kept for direct callers). */
export function CombatArtwork({ toolCallId, animating, opening }: { toolCallId: string; animating: boolean; opening: boolean }) {
    const picture = usePlay(s => s.combatPictures[toolCallId]);
    if (!showCombatPicture(picture, animating) || (picture.kind === 'opening') !== opening) return null;
    if (picture.status === 'pending') return (
        <PictureProgressBar
            progress={picture.progress}
            fallbackLabel={opening ? 'Painting the encounter…' : 'Painting this moment…'}
            className="my-1.5 max-w-xl rounded-xl border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-1.5 text-[11px] text-dim [--chronicle-accent:var(--color-gold)]"
        />
    );
    if (!picture.url) return null;
    return (
        <figure className="my-2 max-w-xl anim-fade-in">
            <LocationPicture name={picture.caption} url={picture.url} />
            <figcaption className="mt-1.5 text-[11px] text-dim">{picture.caption}</figcaption>
        </figure>
    );
}
