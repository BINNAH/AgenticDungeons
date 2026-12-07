import { IconAlert } from '../components/icons';
import { Spinner } from '../components/ui';
import { usePlay } from '../store/play';
import { PictureProgressBar } from './CombatArtwork';
import { LocationPicture } from './LocationPicture';
import { showScenePicture } from './scene-pictures';

/** Custom DM-requested illustrations arrive independently of the turn and stay inline in the transcript. */
export function SceneArtwork({ toolCallId, fallbackCaption, running }: {
    toolCallId: string;
    fallbackCaption?: string;
    running: boolean;
}) {
    const picture = usePlay(s => s.scenePictures[toolCallId]);
    if (!picture) {
        if (!running) return null;
        return (
            <div role="status" className="flex items-center gap-2 py-2 text-[11px] text-dim">
                <Spinner size={12} /> {fallbackCaption ? `Painting "${fallbackCaption}"…` : 'Painting image…'}
            </div>
        );
    }
    if (!showScenePicture(picture)) return null;
    if (picture.status === 'pending') {
        return (
            <PictureProgressBar
                progress={picture.progress}
                fallbackLabel={`Painting "${picture.caption}"…`}
                className="my-1.5 max-w-xl rounded-xl border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-1.5 text-[11px] text-dim [--chronicle-accent:var(--color-gold)]"
            />
        );
    }
    if (picture.status === 'failed') {
        return (
            <div role="alert" className="my-1.5 max-w-xl flex items-start gap-2 rounded-xl border border-red-500/25 bg-red-500/[0.07] px-3 py-2 text-[12px] text-red-200">
                <IconAlert size={14} className="shrink-0 mt-0.5 text-red-400" />
                <div className="min-w-0">
                    <div className="font-medium">Couldn&rsquo;t paint &ldquo;{picture.caption}&rdquo;</div>
                    {picture.error && <div className="mt-0.5 text-[11px] text-red-200/80 break-words">{picture.error}</div>}
                </div>
            </div>
        );
    }
    if (!picture.url) return null;
    return (
        <figure className="my-1.5 max-w-xl anim-fade-in">
            <LocationPicture name={picture.caption} url={picture.url} />
            <figcaption className="mt-1.5 text-[11px] text-dim">{picture.caption}</figcaption>
        </figure>
    );
}
