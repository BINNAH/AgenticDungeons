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
        expect(withScenePictures(merged, [{ ...pending, toolCallId: 'scene-2', status: 'failed' }])['scene-2'].status).toBe('failed');
    });

    it('shows pending and ready artwork and hides failed or missing pictures', () => {
        expect(showScenePicture(pending)).toBe(true);
        expect(showScenePicture(ready)).toBe(true);
        expect(showScenePicture({ ...pending, status: 'failed' })).toBe(false);
        expect(showScenePicture(undefined)).toBe(false);
    });
});
