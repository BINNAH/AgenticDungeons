/**
 * Per-device preferences, kept in local storage.
 */
import { create } from 'zustand';

/** full: character-local rolls; quick: shorter playback; off: results appear at once. */
export type DiceMode = 'full' | 'quick' | 'off';

interface Settings {
    /** Play the DM's narration on this device. */
    voice: boolean;
    /** Synthesized sound effects (dice, hits, victory). */
    sfx: boolean;
    dice: DiceMode;
    set(patch: Partial<Omit<Settings, 'set'>>): void;
}

const KEY = 'agentic-dungeons.settings';
const defaults = { voice: true, sfx: true, dice: 'full' as DiceMode };

function load(): typeof defaults {
    try {
        return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    } catch {
        return defaults;
    }
}

export const useSettings = create<Settings>((set, get) => ({
    ...load(),
    set(patch) {
        set(patch);
        const { voice, sfx, dice } = get();
        try { localStorage.setItem(KEY, JSON.stringify({ voice, sfx, dice })); } catch { /* ignore */ }
    },
}));
