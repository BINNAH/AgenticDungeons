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
    usePlay: (selector: (s: { campaignId: string | null; ttsEnabled: boolean; narrate: () => void; stopNarration: () => void; narratePlayer: () => void }) => unknown) =>
        selector({ campaignId: state.campaignId, ttsEnabled: state.ttsEnabled, narrate: () => {}, stopNarration: () => {}, narratePlayer: () => {} }),
    useNarration: (selector: (s: { key: string | null; playing: boolean; speech: null }) => unknown) =>
        selector({ key: null, playing: false, speech: null }),
}));

import { DmMessage } from '../src/play/items';
import type { Item } from '../src/play/transcript';

afterEach(() => {
    state.dmThinking = 'hidden';
    state.serverVoice = true;
    state.campaignId = 'camp-1';
    state.ttsEnabled = true;
});

describe('DmMessage header, subtle footer, and DM thinking setting', () => {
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

    it('omits the top Dungeon Master header when a turn starts with NPC dialogue and puts turn controls in the footer', () => {
        const html = renderToStaticMarkup(
            createElement(DmMessage, {
                item: dialogueFirstItem,
                portrait: name => (name === 'Elder Maren' ? '/portraits/maren.png' : null),
            }),
        );
        expect(html).not.toContain('>Dungeon Master<');
        expect(html).not.toContain('Thought');
        expect(html).not.toContain('dm-thinking-body');
        expect(html).toContain('Elder Maren');
        expect(html).toContain('dm-turn-footer');
        expect(html).toContain('aria-label="Read aloud"');
        expect(html).toContain('aria-label="Edit Dungeon Master voice"');
        expect(html.indexOf('You four look like you can handle it')).toBeLessThan(html.indexOf('dm-turn-footer'));
    });

    it('keeps the top Dungeon Master header when a turn starts with narration and moves controls to the footer', () => {
        const item: Extract<Item, { kind: 'dm' }> = {
            kind: 'dm',
            key: 'dm-narration-first',
            text: 'Rain drums on the tavern roof.',
            thinking: 'Set a moody atmosphere.',
            streaming: false,
            timestamp: 5,
        };
        const html = renderToStaticMarkup(createElement(DmMessage, { item }));
        expect(html).toContain('>Dungeon Master<');
        expect(html).toContain('dm-turn-footer');
        expect(html.indexOf('>Dungeon Master<')).toBeLessThan(html.indexOf('Rain drums on the tavern roof.'));
        expect(html.indexOf('Rain drums on the tavern roof.')).toBeLessThan(html.indexOf('dm-turn-footer'));
    });

    it('renders the Thought toggle in collapsed mode and opens the thinking block in expanded mode', () => {
        state.dmThinking = 'collapsed';
        const collapsedHtml = renderToStaticMarkup(createElement(DmMessage, { item: dialogueFirstItem }));
        expect(collapsedHtml).not.toContain('>Dungeon Master<');
        expect(collapsedHtml).toContain('Thought');
        expect(collapsedHtml).toContain('aria-expanded="false"');
        expect(collapsedHtml).not.toContain('dm-thinking-body');
        expect(collapsedHtml.indexOf('You four look like you can handle it')).toBeLessThan(collapsedHtml.indexOf('Thought'));

        state.dmThinking = 'expanded';
        const expandedHtml = renderToStaticMarkup(createElement(DmMessage, { item: dialogueFirstItem }));
        expect(expandedHtml).not.toContain('>Dungeon Master<');
        expect(expandedHtml).toContain('aria-expanded="true"');
        expect(expandedHtml).toContain('dm-thinking-body');
        expect(expandedHtml).toContain('Maren should offer 50 gold for the cave.');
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

    it('omits the footer when a single-dialogue turn has no visible thinking', () => {
        const singleDialogue: Extract<Item, { kind: 'dm' }> = {
            kind: 'dm',
            key: 'dm-single-dialogue',
            text: '**Elder Maren**: "Keep your steel sharp."',
            thinking: 'Keep it brief.',
            streaming: false,
            timestamp: 7,
        };
        const html = renderToStaticMarkup(createElement(DmMessage, { item: singleDialogue }));
        expect(html).not.toContain('>Dungeon Master<');
        expect(html).not.toContain('dm-turn-footer');
    });
});
