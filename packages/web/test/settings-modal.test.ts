import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const playState = vi.hoisted(() => {
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: { pathname: '/', search: '', protocol: 'http:', host: 'localhost:3500' },
                history: { pushState: () => {}, replaceState: () => {} },
            },
        });
    }
    return {
        sessionId: null as string | null,
        sessionTitle: '',
        campaignId: null as string | null,
        campaignName: '',
        ttsEnabled: false,
        seated: false,
        context: null,
        party: [],
        players: [],
        gameState: null,
        refreshParty: vi.fn(),
        stopNarration: vi.fn(),
    };
});

vi.mock('../src/store/play', () => ({
    browserPlayer: { unlock: vi.fn(), play: vi.fn(), stop: vi.fn() },
    myCharacterIds: () => [],
    usePlay: Object.assign(
        (selector: (value: typeof playState) => unknown) => selector(playState),
        {
            getState: () => playState,
            setState: (patch: Partial<typeof playState>) => Object.assign(playState, patch),
        },
    ),
}));

import { SettingsModalContent } from '../src/components/SettingsModal';
import { DiceAppearanceSettings } from '../src/dice/DiceAppearanceSettings';
import { SessionSidebar } from '../src/play/SessionSidebar';
import type { CharacterView } from '../src/lib/types';

const sampleCharacter: CharacterView = {
    id: 'char-1',
    name: 'Lyra',
    gender: 'Female',
    race: 'Elf',
    class: 'Rogue',
    level: 3,
    hp_current: 21,
    hp_max: 21,
    ac: 15,
    xp: 900,
    stats: { str: 10, dex: 16, con: 12, int: 14, wis: 12, cha: 13 },
    backstory: null,
    appearance: null,
    appearance_expanded: null,
    inventory: { equipped: {}, items: [], gold: 10 },
    spell_state: null,
    portrait: null,
    voice_id: null,
    dice_appearance: { color: 'amethyst', background: 'arcane' },
    died_at: null,
    created_at: 1,
    updated_at: 1,
    portraitUrl: null,
    portraitsGenerating: false,
};

afterEach(() => {
    playState.campaignId = null;
    playState.campaignName = '';
});

describe('SettingsModal sections', () => {
    it('renders Audio, Dice, and General without a Campaign tab outside a campaign', () => {
        const html = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'audio',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(html).toContain('Audio');
        expect(html).toContain('Dice');
        expect(html).toContain('General');
        expect(html).not.toContain('Campaign');
        expect(html).toContain('DM and NPC voices');
        expect(html).toContain('Player voices');
        expect(html).toContain('Hear my character');
        expect(html).toContain('Sound effects');
        expect(html).toContain('Voice input mode');
        expect(html).toContain('Review before sending');
        expect(html).toContain('Send automatically after speaking');
        expect(html).toContain('Spacebar push-to-talk');
    });

    it('falls back to Audio when section is campaign outside a campaign', () => {
        const html = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'campaign',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(html).toContain('DM and NPC voices');
        expect(html).not.toContain('Loading campaign');
    });

    it('shows the Campaign tab and section when inside a campaign', () => {
        playState.campaignId = 'camp-1';
        playState.campaignName = 'The Goblin Cave';
        const html = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'campaign',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(html).toContain('Campaign');
        expect(html).toContain('The Goblin Cave');
        expect(html).toContain('Manage this campaign');
        expect(html).toContain('Loading campaign');
    });

    it('renders the Dice section with animations and dice playground link', () => {
        const html = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'dice',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(html).toContain('Dice &amp; battle animations');
        expect(html).toContain('Open dice playground');
    });

    it('renders the General section with DM thinking, battle roll pacing, and without a duplicate campaign shortcut', () => {
        playState.campaignId = 'camp-1';
        playState.campaignName = 'The Goblin Cave';
        const html = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'general',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(html).toContain('DM thinking');
        expect(html).toContain('Hidden');
        expect(html).toContain('Collapsed');
        expect(html).toContain('Expanded');
        expect(html).toContain('After battle rolls');
        expect(html).not.toContain('Campaign settings');
    });
});

describe('DiceAppearanceSettings studio layout', () => {
    it('renders the side-by-side studio with preview, compact mobile switcher, all swatches, and save button', () => {
        const html = renderToStaticMarkup(createElement(DiceAppearanceSettings, {
            character: sampleCharacter,
            showHeading: false,
        }));
        expect(html).toContain('Lyra');
        expect(html).toContain('dice-appearance-studio');
        expect(html).toContain('dice-picker-tabs');
        expect(html).toContain('Obsidian &amp; gold');
        expect(html).toContain('Royal velvet');
        expect(html).toContain('Save dice style');
        expect(html).toContain('Roll d20');
        expect(html).toContain('Throw dice:');
        expect(html).toContain('roll-table-dice');
        expect(html).toContain('Ready to roll d20');
        expect(html).not.toContain('Rolled 20');
        expect(html).not.toContain('Flick the dice');
        expect(html).not.toContain('dice-tray-result');
        expect(html).not.toContain('Test rolls');
        expect(html).not.toContain('has-throw');
    });
});

describe('SessionSidebar cleanup', () => {
    it('keeps Settings in the sidebar footer without Manage campaign, DM voice, Sound effects, or Restart server', () => {
        playState.campaignId = 'camp-1';
        playState.campaignName = 'The Goblin Cave';
        const html = renderToStaticMarkup(createElement(SessionSidebar, {
            menuOpen: false,
            setMenuOpen: () => {},
        }));
        expect(html).toContain('Settings');
        expect(html).not.toContain('Manage campaign');
        expect(html).not.toContain('DM voice');
        expect(html).not.toContain('Sound effects');
        expect(html).not.toContain('Restart server');
    });
});
