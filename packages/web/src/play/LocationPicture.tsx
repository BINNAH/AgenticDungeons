/**
 * A painted picture of a place: fades in when it loads, opens larger on click.
 * Pictures arrive a few seconds after the party does when they weren't
 * painted ahead, so the space only appears once there's something to show.
 */
import { useState } from 'react';
import { Lightbox } from '../components/sheet/Portraits';
import { cx } from '../components/ui';
import { useEventHighlight } from './use-event-highlight';

export function LocationPicture({ name, url, className }: { name: string; url: string; className?: string }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)} aria-label={`View ${name} larger`}
                className={cx('block w-full overflow-hidden rounded-xl border border-line bg-surface2 aspect-[7/4] cursor-zoom-in', className)}>
                <FadeIn key={url} src={url} alt={name} />
            </button>
            {open && <Lightbox images={[{ key: 'location', label: name, url }]} start={0} onClose={() => setOpen(false)} />}
        </>
    );
}

function FadeIn({ src, alt }: { src: string; alt: string }) {
    const [loaded, setLoaded] = useState(false);
    const recent = useEventHighlight(loaded, src);
    return (
        <img src={src} alt={alt} onLoad={() => setLoaded(true)} draggable={false}
            data-event-highlight={recent || undefined}
            className={cx('w-full h-full object-cover transition-opacity duration-700', loaded ? 'opacity-100' : 'opacity-0')} />
    );
}
