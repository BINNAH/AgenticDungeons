/** Shared progress formatting & percentage math for live combat and scene illustrations. */
import type { ImageProgress } from './comfyui';
import type { PictureProgress } from '../protocol';

const STANDALONE_STATUS = /^(?:Starting|Downloading|Loading|Waiting)\b/i;

/**
 * Convert a provider-level `ImageProgress` event into a stage-aware `PictureProgress`
 * for the UI progress bar (supporting both 1-pass and 2-pass renders cleanly).
 */
export function stageProgress(
    stageLabel: string,
    stage: number,
    totalStages: number,
    p: ImageProgress,
): PictureProgress {
    const safeTotal = Math.max(1, totalStages);
    const safeStage = Math.max(0, Math.min(safeTotal - 1, stage));
    const sliceStart = safeStage === 0 ? 10 : Math.round(10 + (safeStage / safeTotal) * 86);
    const sliceEnd = Math.round(10 + ((safeStage + 1) / safeTotal) * 86);
    const span = Math.max(1, sliceEnd - sliceStart);

    const raw = p.status.trim();
    const hasSteps = Boolean(p.step && p.totalSteps && p.totalSteps > 0);
    const isStepOnly = /^Step\s+\d/i.test(raw);
    const isEncoding = /^Encoding\b/i.test(raw);
    const isDecoding = /^Decoding\b/i.test(raw);

    let frac = 0.08;
    let status: string;
    if (STANDALONE_STATUS.test(raw)) {
        frac = 0.05;
        status = raw;
    } else if (isDecoding) {
        frac = 0.94;
        status = safeTotal > 1 ? `${stageLabel} · Decoding…` : 'Decoding image…';
    } else if (hasSteps) {
        const ratio = Math.max(0, Math.min(1, p.step! / p.totalSteps!));
        frac = 0.16 + 0.74 * ratio;
        status = `${stageLabel} · Step ${p.step}/${p.totalSteps}`;
    } else if (isEncoding) {
        frac = 0.12;
        status = safeTotal > 1 ? `${stageLabel} · Encoding prompt…` : `${stageLabel} · Encoding…`;
    } else if (raw && !isStepOnly) {
        frac = 0.2;
        status = `${stageLabel} · ${raw}`;
    } else {
        status = `${stageLabel}…`;
    }

    const percent = Math.max(5, Math.min(98, Math.round(sliceStart + span * frac)));
    return {
        status,
        stage: safeStage,
        totalStages: safeTotal,
        ...(hasSteps ? { step: p.step, totalSteps: p.totalSteps } : {}),
        percent,
    };
}
