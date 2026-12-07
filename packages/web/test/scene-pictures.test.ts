import { describe, expect, it } from 'vitest';
import type { ScenePicture } from '../src/lib/types';
import { autoScenePictureForMessage, showScenePicture, withScenePictures } from '../src/play/scene-pictures';
import { applyLive, fromTranscript } from '../src/play/transcript';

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

    it('shows pending, ready, and explicit failed artwork while hiding failed automatic pictures and missing entries', () => {
        expect(showScenePicture(pending)).toBe(true);
        expect(showScenePicture(ready)).toBe(true);
        expect(showScenePicture({ ...pending, status: 'failed', error: 'ComfyUI offline' })).toBe(true);
        expect(showScenePicture({ ...pending, auto: true, messageIndex: 3 })).toBe(true);
        expect(showScenePicture({ ...ready, auto: true, messageIndex: 3 })).toBe(true);
        expect(showScenePicture({ ...pending, auto: true, messageIndex: 3, status: 'failed', error: 'GPU busy' })).toBe(false);
        expect(showScenePicture(undefined)).toBe(false);
    });

    it('matches automatic scene pictures to DM message indices across live turns and loaded history', () => {
        const autoPic: ScenePicture = {
            toolCallId: 'auto-scene:1',
            caption: 'The Well Incident',
            status: 'ready',
            url: '/api/scene-pictures/well.png',
            messageIndex: 1,
            auto: true,
        };
        const map = withScenePictures({}, [ready, autoPic]);
        expect(autoScenePictureForMessage(map, 1)).toEqual(autoPic);
        expect(autoScenePictureForMessage(map, 2)).toBeUndefined();
        expect(autoScenePictureForMessage(map, undefined)).toBeUndefined();

        let live = applyLive([], { type: 'player_message', messageId: 'm1', playerId: 'p1', speaker: 'PoopMan', text: 'I climb the well.', portraitUrl: null, timestamp: 1 });
        live = applyLive(live, { type: 'text_delta', delta: 'The whole village gasps!' });
        live = applyLive(live, { type: 'dm_done', contextTokens: 100, contextWindow: 1000, messageIndex: 1 });
        const dmLive = live.find(i => i.kind === 'dm');
        expect(dmLive?.kind === 'dm' && dmLive.messageIndex).toBe(1);

        const loaded = fromTranscript([
            { kind: 'player', speaker: 'PoopMan', text: 'I climb the well.', timestamp: 1, messageIndex: 0 },
            { kind: 'dm', text: 'The whole village gasps!', timestamp: 2, messageIndex: 1 },
        ]);
        const dmLoaded = loaded.find(i => i.kind === 'dm');
        expect(dmLoaded?.kind === 'dm' && dmLoaded.messageIndex).toBe(1);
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
