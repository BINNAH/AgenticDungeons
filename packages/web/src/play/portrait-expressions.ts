import { expressionForDirection } from '@agentic-dungeons/server/portrait-expressions';
import defaultDmPortrait from '../assets/dm-portrait.svg';
import type { CampaignPortrait, PortraitInfo } from '../lib/types';

export const DEFAULT_DM_PORTRAIT = defaultDmPortrait;

export function portraitForCue(
    portraits: readonly PortraitInfo[],
    direction?: string,
    fallback: string | null = null,
    expression?: string,
): string | null {
    const available = new Set(portraits.map(p => p.key));
    const main = portraits.find(p => p.key === 'main')?.url ?? fallback;
    if (expression) {
        const norm = expression.trim().toLowerCase();
        if (norm === 'neutral' || norm === 'main') return main;
        if (available.has(norm)) return portraits.find(p => p.key === norm)?.url ?? main;
        const fromMood = expressionForDirection(norm, available);
        if (fromMood) return portraits.find(p => p.key === fromMood)?.url ?? main;
    }
    const key = expressionForDirection(direction, available);
    return portraits.find(p => p.key === key)?.url ?? main;
}

export function speakerPortrait(speaker: string, portraits: readonly CampaignPortrait[]): CampaignPortrait | undefined {
    const key = speaker.trim().toLowerCase();
    if (!key) return undefined;
    const npcs = portraits.filter(p => p.subject !== 'dm');
    const exact = npcs.filter(p => p.name.toLowerCase() === key);
    if (exact.length) return exact.length === 1 ? exact[0] : undefined;
    const base = key.replace(/\s+\d+$/, '');
    if (base !== key) {
        const baseExact = npcs.filter(p => p.name.toLowerCase() === base);
        if (baseExact.length) return baseExact.length === 1 ? baseExact[0] : undefined;
    }
    const words = base.split(/\s+/).filter(Boolean);
    const matches = npcs.filter(p => words.length && words.every(w => p.name.toLowerCase().split(/\s+/).includes(w)));
    return matches.length === 1 ? matches[0] : undefined;
}

export function narrationDirection(text: string): string | undefined {
    const match = /^\s*(?:\*\(([^*\n()]{1,80})\)\*|_\(([^_\n()]{1,80})\)_)/.exec(text);
    return match?.[1] ?? match?.[2];
}
