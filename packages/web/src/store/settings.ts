/**
 * Per-device preferences, kept in local storage.
 */
import { create } from 'zustand';
import { diceThemes, type DiceTheme } from '../dice/themes';

/** full: 3D dice and battle playback; quick: shorter playback; off: instant results. */
export type DiceMode = 'full' | 'quick' | 'off';
/** confirm: pause after each battle roll with a Continue button; auto: advance after a brief hold. */
export type BattleRollAdvance = 'confirm' | 'auto';
/** hidden: omit DM thinking; collapsed: show Thought toggle in footer; expanded: open by default. */
export type DmThinkingMode = 'hidden' | 'collapsed' | 'expanded';
export type VoiceInputMode = 'review' | 'auto';

interface Settings {
    /** Play the DM's narration on this device. */
    voice: boolean;
    /** Play player messages in their character's voice on this device. */
    playerVoice: boolean;
    hearSelf: boolean;
    voiceInputMode: VoiceInputMode;
    pushToTalkKey: boolean;
    /** Synthesized sound effects (dice, hits, victory). */
    sfx: boolean;
    dice: DiceMode;
    battleRollAdvance: BattleRollAdvance;
    dmThinking: DmThinkingMode;
    diceTheme: DiceTheme;
    sidebarCollapsed: boolean;
    set(patch: Partial<Omit<Settings, 'set'>>): void;
}

const KEY = 'agentic-dungeons.settings';
const defaults = { voice: true, playerVoice: true, hearSelf: true, voiceInputMode: 'review' as VoiceInputMode, pushToTalkKey: true, sfx: true, dice: 'full' as DiceMode, battleRollAdvance: 'auto' as BattleRollAdvance, dmThinking: 'hidden' as DmThinkingMode, diceTheme: 'obsidian' as DiceTheme, sidebarCollapsed: false };

function load(): typeof defaults {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
        return { ...defaults, ...saved,
            voiceInputMode: saved.voiceInputMode === 'auto' ? 'auto' : 'review',
            pushToTalkKey: typeof saved.pushToTalkKey === 'boolean' ? saved.pushToTalkKey : true,
            diceTheme: Object.hasOwn(diceThemes, saved.diceTheme) ? saved.diceTheme : 'obsidian',
            // Older saves persisted the former confirm default even without choosing it.
            battleRollAdvance: saved.rollCountdownVersion === 1 && saved.battleRollAdvance === 'confirm' ? 'confirm' : 'auto',
            dmThinking: ['hidden', 'collapsed', 'expanded'].includes(saved.dmThinking) ? saved.dmThinking : 'hidden',
            playerVoice: typeof saved.playerVoice === 'boolean' ? saved.playerVoice : saved.playerVoice !== 'off',
            hearSelf: typeof saved.hearSelf === 'boolean' ? saved.hearSelf : true };
    } catch {
        return defaults;
    }
}

export const useSettings = create<Settings>((set, get) => ({
    ...load(),
    set(patch) {
        set(patch);
        const { voice, playerVoice, hearSelf, voiceInputMode, pushToTalkKey, sfx, dice, battleRollAdvance, dmThinking, diceTheme, sidebarCollapsed } = get();
        try { localStorage.setItem(KEY, JSON.stringify({ voice, playerVoice, hearSelf, voiceInputMode, pushToTalkKey, sfx, dice, battleRollAdvance, rollCountdownVersion: 1, dmThinking, diceTheme, sidebarCollapsed })); } catch { /* ignore */ }
    },
}));
