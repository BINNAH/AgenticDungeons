import { Spinner } from '../components/ui';
import { usePlay } from '../store/play';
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
                <Spinner size={12} /> {fallbackCaption ? `Painting "${fallbackCaption}"…` : 'Painting the scene…'}
            </div>
        );
    }
    if (!showScenePicture(picture)) return null;
    if (picture.status === 'pending') {
        return (
            <div role="status" className="flex items-center gap-2 py-2 text-[11px] text-dim">
                <Spinner size={12} /> Painting &ldquo;{picture.caption}&rdquo;…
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
