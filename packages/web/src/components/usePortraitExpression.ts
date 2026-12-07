import { EXPRESSION_VARIANTS, MAIN_VARIANT } from '@agentic-dungeons/server/portrait-expressions';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';

const LABELS = new Map([MAIN_VARIANT, ...EXPRESSION_VARIANTS].map(v => [v.key, v.label]));

/** Describe the image actually displayed, including a neutral fallback, rather than its acting cue. */
export function usePortraitExpression(url: string | null | undefined): string | undefined {
    const path = url?.split(/[?#]/, 1)[0];
    const campaignLabel = usePlay(s => path ? (s.campaignPortraits ?? [])
        .flatMap(p => p.portraits)
        .find(p => p.url.split(/[?#]/, 1)[0] === path)?.label : undefined);
    const characterLabel = useApp(s => path ? Object.values(s.characterPortraits ?? {})
        .flat()
        .find(p => p.url.split(/[?#]/, 1)[0] === path)?.label : undefined);
    if (campaignLabel || characterLabel) return campaignLabel || characterLabel;

    // Saved player messages can reference older sets no longer in the portrait catalog.
    // Generated filenames preserve the variant; do not guess moods from arbitrary images.
    const variant = path && /\/portraits\/portrait-[\w-]+-([a-z]+)\.png$/.exec(path)?.[1];
    return variant ? LABELS.get(variant) : undefined;
}
