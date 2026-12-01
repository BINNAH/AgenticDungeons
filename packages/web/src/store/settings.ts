/**
 * Per-device preferences, kept in local storage.
 */
import { create } from 'zustand';
import { diceThemes, type DiceTheme } from '../dice/themes';

/** full: 3D dice and battle playback; quick: shorter playback; off: instant results. */
export type DiceMode = 'full' | 'quick' | 'off';
export type PlayerVoiceMode = 'dialogue' | 'whole' | 'off';

interface Settings {
    /** Play the DM's narration on this device. */
    voice: boolean;
    playerVoice: PlayerVoiceMode;
    hearSelf: boolean;
    /** Synthesized sound effects (dice, hits, victory). */
    sfx: boolean;
    dice: DiceMode;
    diceTheme: DiceTheme;
    sidebarCollapsed: boolean;
    set(patch: Partial<Omit<Settings, 'set'>>): void;
}

const KEY = 'agentic-dungeons.settings';
const defaults = { voice: true, playerVoice: 'dialogue' as PlayerVoiceMode, hearSelf: true, sfx: true, dice: 'full' as DiceMode, diceTheme: 'obsidian' as DiceTheme, sidebarCollapsed: false };

function load(): typeof defaults {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
        return { ...defaults, ...saved,
            diceTheme: Object.hasOwn(diceThemes, saved.diceTheme) ? saved.diceTheme : 'obsidian',
            playerVoice: ['dialogue', 'whole', 'off'].includes(saved.playerVoice) ? saved.playerVoice : 'dialogue',
            hearSelf: typeof saved.hearSelf === 'boolean' ? saved.hearSelf : true };
    } catch {
        return defaults;
    }
}

export const useSettings = create<Settings>((set, get) => ({
    ...load(),
    set(patch) {
        set(patch);
        const { voice, playerVoice, hearSelf, sfx, dice, diceTheme, sidebarCollapsed } = get();
        try { localStorage.setItem(KEY, JSON.stringify({ voice, playerVoice, hearSelf, sfx, dice, diceTheme, sidebarCollapsed })); } catch { /* ignore */ }
    },
}));
