import type { ScenePicture } from '../lib/types';

/** A slower REST snapshot must not replace a picture that just finished (or has fresher live progress) over WS. */
export function withScenePictures(current: Record<string, ScenePicture>, incoming: ScenePicture[]): Record<string, ScenePicture> {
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

/** Show pending, ready, and failed illustrations so render errors surface inline in chat. */
export function showScenePicture(picture: ScenePicture | undefined): boolean {
    return !!picture;
}
