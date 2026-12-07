import { describe, expect, it } from 'vitest';
import type { ScenePicture } from '../src/lib/types';
import { showScenePicture, withScenePictures } from '../src/play/scene-pictures';

const pending: ScenePicture = { toolCallId: 'scene-1', caption: 'The Obsidian Key', status: 'pending', url: null };
const ready: ScenePicture = { ...pending, status: 'ready', url: '/api/scene-pictures/art.png' };

describe('scene pictures', () => {
    it('merges snapshots without letting a stale pending state overwrite ready artwork', () => {
        const current = withScenePictures({}, [ready]);
        const merged = withScenePictures(current, [pending, { ...pending, toolCallId: 'scene-2' }]);
        expect(merged['scene-1']).toEqual(ready);
        expect(merged['scene-2'].status).toBe('pending');
        const failed = withScenePictures(merged, [{ ...pending, toolCallId: 'scene-2', status: 'failed', error: 'ComfyUI offline' }]);
        expect(failed['scene-2']).toMatchObject({ status: 'failed', error: 'ComfyUI offline' });
    });

    it('shows pending, ready, and failed artwork and hides missing pictures', () => {
        expect(showScenePicture(pending)).toBe(true);
        expect(showScenePicture(ready)).toBe(true);
        expect(showScenePicture({ ...pending, status: 'failed', error: 'ComfyUI offline' })).toBe(true);
        expect(showScenePicture(undefined)).toBe(false);
    });

    it('keeps live progress when a stale pending snapshot arrives without progress', () => {
        const live: ScenePicture = {
            ...pending,
            progress: { status: 'Painting "The Obsidian Key" · Step 2/4', step: 2, totalSteps: 4, percent: 55 },
        };
        const current = withScenePictures({}, [live]);
        const merged = withScenePictures(current, [pending]);
        expect(merged['scene-1'].progress).toEqual(live.progress);
    });
});
