import type { CombatPicture } from '../lib/types';

/** A slower REST snapshot must not replace a picture that just finished (or has fresher live progress) over WS. */
export function withCombatPictures(current: Record<string, CombatPicture>, incoming: CombatPicture[]): Record<string, CombatPicture> {
    const next = { ...current };
    for (const picture of incoming) {
        const previous = next[picture.toolCallId];
        if (picture.status === 'pending' && previous && previous.status !== 'pending') continue;
        if (picture.status === 'pending' && !picture.progress && previous?.status === 'pending' && previous.progress) {
            next[picture.toolCallId] = { ...picture, progress: previous.progress };
            continue;
        }
        next[picture.toolCallId] = picture;
    }
    return next;
}

/** Highlights reveal outcomes, so they wait for the card's dice. Openings show only the face-off. */
export function showCombatPicture(picture: CombatPicture | undefined, animating: boolean): boolean {
    return !!picture && picture.status !== 'failed' && (picture.kind === 'opening' || !animating);
}
