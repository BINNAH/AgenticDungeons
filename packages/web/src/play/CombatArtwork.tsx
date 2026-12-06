import { useState } from 'react';
import { IconZoomIn } from '../components/icons';
import { Lightbox } from '../components/sheet/Portraits';
import { cx, Spinner } from '../components/ui';
import type { CombatPicture } from '../lib/types';
import { usePlay } from '../store/play';
import { showCombatPicture } from './combat-pictures';
import { LocationPicture } from './LocationPicture';
import { useEventHighlight } from './use-event-highlight';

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
            <div role="status" className={cx('combat-chronicle-painting', position === 'bottom' && 'is-bottom')}>
                <Spinner size={12} />
                <span>{opening ? 'Painting the encounter…' : 'Painting this moment…'}</span>
            </div>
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
        <div role="status" className="flex items-center gap-2 py-2 text-[11px] text-dim">
            <Spinner size={12} /> {opening ? 'Painting the encounter…' : 'Painting this moment…'}
        </div>
    );
    if (!picture.url) return null;
    return (
        <figure className="my-2 max-w-xl anim-fade-in">
            <LocationPicture name={picture.caption} url={picture.url} />
            <figcaption className="mt-1.5 text-[11px] text-dim">{picture.caption}</figcaption>
        </figure>
    );
}
