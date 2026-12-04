import { describe, expect, it } from 'vitest';
import { describePortraitProgress } from '../src/components/sheet/Portraits';

describe('describePortraitProgress', () => {
    it('shows standalone startup and download statuses directly', () => {
        expect(describePortraitProgress({
            done: 0, total: 1, variant: 'main', status: 'Loading flux2-klein-9b weights (55%)…',
        })).toEqual({
            label: 'Loading flux2-klein-9b weights (55%)…',
            counter: '0/1',
            percent: 6,
        });
    });

    it('shows step counter and smooth sub-step percentage for a single portrait', () => {
        expect(describePortraitProgress({
            done: 0, total: 1, variant: 'main', status: 'Step 2/4', step: 2, totalSteps: 4,
        })).toEqual({
            label: 'Painting main…',
            counter: 'Step 2/4',
            percent: 50,
        });

        expect(describePortraitProgress({
            done: 0, total: 1, variant: 'main', status: 'Decoding image…', step: 4, totalSteps: 4,
        })).toEqual({
            label: 'Painting main · Decoding image…',
            counter: 'Step 4/4',
            percent: 100,
        });
    });

    it('combines batch count and step progress for a full portrait set', () => {
        expect(describePortraitProgress({
            done: 1, total: 5, variant: 'happy', status: 'Step 2/4', step: 2, totalSteps: 4,
        })).toEqual({
            label: 'Painting happy · Step 2/4',
            counter: '1/5',
            percent: 30,
        });
    });
});
