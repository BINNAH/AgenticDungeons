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

/** Show pending, ready, and explicit failed illustrations; hide silent failures on automatic bonus pictures. */
export function showScenePicture(picture: ScenePicture | undefined): boolean {
    if (!picture) return false;
    if (picture.auto && picture.status === 'failed') return false;
    return true;
}

/** Find an automatically captured non-combat illustration anchored to a DM message index. */
export function autoScenePictureForMessage(
    pictures: Record<string, ScenePicture>,
    messageIndex?: number,
): ScenePicture | undefined {
    if (messageIndex === undefined) return undefined;
    for (const picture of Object.values(pictures)) {
        if (picture.messageIndex === messageIndex) return picture;
    }
    return undefined;
}
