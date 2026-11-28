import { Spinner } from '../components/ui';
import { usePlay } from '../store/play';
import { showCombatPicture } from './combat-pictures';
import { LocationPicture } from './LocationPicture';

/** Images arrive independently of the turn and stay on their original combat card. */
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
