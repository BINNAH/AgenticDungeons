import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DmThinkingMode } from '../src/store/settings';

const state = vi.hoisted(() => ({
    dmThinking: 'hidden' as DmThinkingMode,
    serverVoice: true,
    campaignId: 'camp-1' as string | null,
    ttsEnabled: true,
}));

vi.mock('../src/store/settings', () => ({
    useSettings: (selector?: (s: { dmThinking: DmThinkingMode }) => unknown) => {
        const snap = { dmThinking: state.dmThinking };
        return selector ? selector(snap) : snap;
    },
}));

vi.mock('../src/store/app', () => ({
    useApp: (selector: (s: { status: { tts: { enabled: boolean } } | null; toast: () => void }) => unknown) =>
        selector({ status: state.serverVoice ? { tts: { enabled: true } } : null, toast: () => {} }),
}));

vi.mock('../src/store/play', () => ({
    browserPlayer: { unlock: vi.fn(), play: vi.fn(), stop: vi.fn() },
    usePlay: (selector: (s: { campaignId: string | null; ttsEnabled: boolean; campaignPortraits: []; narrate: () => void; stopNarration: () => void; narratePlayer: () => void }) => unknown) =>
        selector({ campaignId: state.campaignId, ttsEnabled: state.ttsEnabled, campaignPortraits: [], narrate: () => {}, stopNarration: () => {}, narratePlayer: () => {} }),
    useNarration: (selector: (s: { key: string | null; playing: boolean; speech: null }) => unknown) =>
        selector({ key: null, playing: false, speech: null }),
}));

import { DmMessage, PlayerLine } from '../src/play/items';
import type { Item } from '../src/play/transcript';

afterEach(() => {
    state.dmThinking = 'hidden';
    state.serverVoice = true;
    state.campaignId = 'camp-1';
    state.ttsEnabled = true;
});

describe('DmMessage prose, action menus, and DM thinking setting', () => {
    const dialogueFirstItem: Extract<Item, { kind: 'dm' }> = {
        kind: 'dm',
        key: 'dm-dialogue-first',
        text: [
            '**Elder Maren** *(flat, one-eyed stare)*: "Those green-skinned devils took my best dairy cow."',
            '',
            'She looks you up and down. "You four look like you can handle it. Well?"',
        ].join('\n'),
        thinking: 'Maren should offer 50 gold for the cave.',
        streaming: false,
        timestamp: 4,
    };

    it('renders DM narration as clean prose without a Dungeon Master label, portrait, or inline DM voice settings gear', () => {
        const html = renderToStaticMarkup(
            createElement(DmMessage, {
                item: dialogueFirstItem,
                portrait: name => (name === 'Elder Maren' ? '/portraits/maren.png' : null),
            }),
        );
        expect(html).not.toContain('Thought');
        expect(html).not.toContain('dm-thinking-body');
        expect(html).toContain('Elder Maren');
        expect(html).not.toContain('>Dungeon Master<');
        expect(html).not.toContain('aria-label="Edit Dungeon Master voice"');
        expect(html).toContain('aria-label="DM response actions"');
        expect(html).toContain('aria-label="Actions for Elder Maren"');
        expect(html).not.toContain('aria-label="Read aloud"');
        expect(html).not.toContain('dm-turn-actions');
        // Elder Maren dialogue still renders before trailing narration.
        const marenIdx = html.indexOf('Elder Maren');
        const dairyCowIdx = html.indexOf('best dairy cow');
        const trailingIdx = html.indexOf('You four look like you can handle it');
        expect(marenIdx).toBeLessThan(dairyCowIdx);
        expect(dairyCowIdx).toBeLessThan(trailingIdx);
    });

    it('renders narration-first turns with one menu above the prose and no trailing toolbar', () => {
        const item: Extract<Item, { kind: 'dm' }> = {
            kind: 'dm',
            key: 'dm-narration-first',
            text: 'Rain drums on the tavern roof.',
            thinking: 'Set a moody atmosphere.',
            streaming: false,
            timestamp: 5,
        };
        const html = renderToStaticMarkup(createElement(DmMessage, { item }));
        expect(html).not.toContain('>Dungeon Master<');
        expect(html).not.toContain('chat-portrait-frame');
        expect(html).not.toContain('dm-turn-actions');
        expect(html).not.toContain('aria-label="Read aloud"');
        expect(html.indexOf('aria-label="DM response actions"')).toBeLessThan(html.indexOf('Rain drums on the tavern roof.'));
    });

    it('renders the Thought toggle in collapsed mode and opens the thinking block in expanded mode', () => {
        state.dmThinking = 'collapsed';
        const collapsedHtml = renderToStaticMarkup(createElement(DmMessage, { item: dialogueFirstItem }));
        expect(collapsedHtml).toContain('Thought');
        expect(collapsedHtml).toContain('aria-expanded="false"');
        expect(collapsedHtml).not.toContain('dm-thinking-body');
        expect(collapsedHtml.indexOf('Thought')).toBeLessThan(collapsedHtml.indexOf('Elder Maren'));

        state.dmThinking = 'expanded';
        const expandedHtml = renderToStaticMarkup(createElement(DmMessage, { item: dialogueFirstItem }));
        expect(expandedHtml).toContain('aria-expanded="true"');
        expect(expandedHtml).toContain('dm-thinking-body');
        expect(expandedHtml).toContain('Maren should offer 50 gold for the cave.');
        expect(expandedHtml.indexOf('Maren should offer 50 gold for the cave.')).toBeLessThan(expandedHtml.indexOf('Elder Maren'));
    });

    it('omits thinking-only DM segments when hidden and shows Thought without a DM header when enabled', () => {
        const thinkingOnly: Extract<Item, { kind: 'dm' }> = {
            kind: 'dm',
            key: 'dm-thinking-only',
            text: '',
            thinking: 'Checking the party inventory before calling a tool.',
            streaming: false,
            timestamp: 6,
        };

        expect(renderToStaticMarkup(createElement(DmMessage, { item: thinkingOnly }))).toBe('');

        state.dmThinking = 'collapsed';
        const collapsedHtml = renderToStaticMarkup(createElement(DmMessage, { item: thinkingOnly }));
        expect(collapsedHtml).toContain('Thought');
        expect(collapsedHtml).not.toContain('>Dungeon Master<');
    });

    it('uses speaker names for actions without inline play or gear buttons', () => {
        const singleDialogue: Extract<Item, { kind: 'dm' }> = {
            kind: 'dm',
            key: 'dm-single-dialogue',
            text: '**Elder Maren**: "Keep your steel sharp."',
            thinking: 'Keep it brief.',
            streaming: false,
            timestamp: 7,
        };
        const dmHtml = renderToStaticMarkup(createElement(DmMessage, { item: singleDialogue }));
        expect(dmHtml).not.toContain('>Dungeon Master<');
        expect(dmHtml).toContain('aria-label="Actions for Elder Maren"');

        const playerItem: Extract<Item, { kind: 'player' }> = {
            kind: 'player',
            key: 'p-1',
            speaker: 'Aria',
            text: 'I check the lock.',
            portraitUrl: null,
            playerId: 'alice',
            timestamp: 8,
            speech: { id: 'p-1', characterId: 'aria' },
        };
        const playerHtml = renderToStaticMarkup(createElement(PlayerLine, { item: playerItem, mine: true, portraitUrl: null }));
        expect(playerHtml).toContain('group/player');
        expect(playerHtml).toContain('aria-label="Actions for Aria"');
        expect(playerHtml).not.toContain('chat-header-actions');
        expect(playerHtml).not.toContain('aria-label="Read Aria’s message aloud"');
        expect(playerHtml).not.toContain('aria-label="Edit Aria&#x27;s voice"');
    });
});
