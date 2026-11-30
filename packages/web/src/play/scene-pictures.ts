import type { ScenePicture } from '../lib/types';

/** A slower REST snapshot must not replace a picture that just finished over WS. */
export function withScenePictures(current: Record<string, ScenePicture>, incoming: ScenePicture[]): Record<string, ScenePicture> {
    const next = { ...current };
    for (const picture of incoming) {
        const previous = next[picture.toolCallId];
        if (picture.status === 'pending' && previous && previous.status !== 'pending') continue;
        next[picture.toolCallId] = picture;
    }
    return next;
}

/** Hide failed or missing pictures so an offline image server doesn't clutter the transcript. */
export function showScenePicture(picture: ScenePicture | undefined): boolean {
    return !!picture && picture.status !== 'failed';
}
