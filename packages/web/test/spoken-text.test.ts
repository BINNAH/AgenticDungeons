import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { NarrationState } from '../src/audio/narration';
import { splitDialogueBlocks } from '../src/play/dialogue';
import { spokenPassage, spokenRange } from '../src/play/spoken-text';
import type { Item } from '../src/play/transcript';

const playback = vi.hoisted(() => ({ state: { key: null, playing: false, speech: null } as NarrationState }));
vi.mock('../src/store/play', async original => ({
    ...await original<typeof import('../src/store/play')>(),
    useNarration: (select: (state: NarrationState) => unknown) => select(playback.state),
}));
import { DmMessage, MarkdownText, PlayerLine } from '../src/play/items';

beforeEach(() => { playback.state = { key: null, playing: false, speech: null }; });

const text = 'The room falls quiet. A candle flickers.\n\n**Maren:** "Come closer. Stay here."\n\n**Bram:** "Come closer."\n\n**Maren:** "Come closer."';
const item: Extract<Item, { kind: 'dm' }> = { kind: 'dm', key: 'dm', text, thinking: '', streaming: false, timestamp: 0 };

it('follows repeated lines through the correct speakers and blocks', () => {
    const blocks = splitDialogueBlocks(text);
    const maren = { text: 'Come closer.', speaker: 'Maren' };
    const bram = { text: 'Come closer.', speaker: 'Bram' };
    expect(spokenPassage(blocks, { ...maren, previous: [] })?.block).toBe(1);
    expect(spokenPassage(blocks, { ...bram, previous: [maren] })?.block).toBe(2);
    expect(spokenPassage(blocks, { ...maren, previous: [maren, bram] })?.block).toBe(3);
    expect(spokenPassage(blocks, { ...maren, previous: [] }, 3)?.block).toBe(3);
});

it('advances repeated sentences within one paragraph and preserves Unicode offsets', () => {
    const blocks = splitDialogueBlocks('Nobody moves. No. No. Élodie’s lantern glows.');
    const active = spokenPassage(blocks, { text: 'No.', previous: [{ text: 'No.' }] });
    expect(active?.highlight.occurrence).toBe(1);
    expect(blocks[0].kind).toBe('narration');
    if (blocks[0].kind === 'narration') {
        expect(spokenRange(blocks[0].text, active!.highlight)).toEqual({ start: 18, end: 21 });
    }
    const unicode = '✨ “Élodie’s   lantern glows.”';
    const range = spokenRange(unicode, { text: "Élodie's lantern glows.", occurrence: 0 });
    expect(unicode.slice(range!.start, range!.end)).toBe('Élodie’s   lantern glows.');
});

it('marks a whole audible passage across emphasis and links without losing formatting', () => {
    const markdown = 'First sentence. The **old gate** leads to [safety](/map). Last sentence.';
    const active = spokenPassage(splitDialogueBlocks(markdown), { text: 'The old gate leads to safety.', previous: [{ text: 'First sentence.' }] });
    const html = renderToStaticMarkup(createElement(MarkdownText, { text: markdown, highlight: active!.highlight }));
    expect(html).toContain('First sentence. <mark class="spoken-text">The </mark>');
    expect(html).toContain('<strong><mark class="spoken-text">old gate</mark></strong>');
    expect(html).toContain('href="/map"');
    expect(html).toContain('<mark class="spoken-text">safety</mark></a>');
    expect(html).toContain(' Last sentence.');
});

it('highlights only the active character card, including an individual-card replay', () => {
    playback.state = { key: 'dm:b3', playing: true, speech: { text: 'Come closer.', speaker: 'Maren', previous: [] } };
    const html = renderToStaticMarkup(createElement(DmMessage, { item }));
    expect(html.match(/speech-active/g)).toHaveLength(1);
    expect(html.match(/speaking-indicator/g)).toHaveLength(1);
    expect(html.match(/<mark class="spoken-text">Come closer\.<\/mark>/g)).toHaveLength(1);
    expect(html.lastIndexOf('speech-active')).toBeGreaterThan(html.indexOf('Bram'));
});

it('highlights the current narrator sentence and clears while loading or stopped', () => {
    playback.state = { key: 'dm', playing: true, speech: { text: 'A candle flickers.', previous: [{ text: 'The room falls quiet.' }] } };
    const render = () => renderToStaticMarkup(createElement(DmMessage, { item }));
    expect(render()).toContain('The room falls quiet. <mark class="spoken-text">A candle flickers.</mark>');
    expect(render()).toContain('speech-narration-active');
    playback.state.speech = null;
    expect(render()).not.toContain('spoken-text');
    expect(render()).not.toContain('speaking-indicator');
});

it('highlights player dialogue within the message, but leaves other messages alone', () => {
    const player: Extract<Item, { kind: 'player' }> = { kind: 'player', key: 'pc', speaker: 'Aria', text: 'I stand up. "Let’s go!"', portraitUrl: null, playerId: null, timestamp: 0 };
    playback.state = { key: 'pc', playing: true, speech: { text: "Let's go!", speaker: 'Aria', previous: [] } };
    const html = renderToStaticMarkup(createElement(PlayerLine, { item: player, mine: true, portraitUrl: null }));
    expect(html).toContain('speech-active');
    expect(html).toContain('I stand up. &quot;<mark class="spoken-text">Let’s go!</mark>&quot;');
    expect(renderToStaticMarkup(createElement(DmMessage, { item }))).not.toContain('speaking-indicator');
});

it('renders merged same-speaker beats in one card and highlights only the active beat', () => {
    const mergedText = [
        '**Elder Maren** *(flat, one-eyed stare)*: "Come closer."',
        '**Elder Maren** *(taps her stick)*: "Come closer."',
    ].join('\n');
    const mergedItem: Extract<Item, { kind: 'dm' }> = { kind: 'dm', key: 'dm-merged', text: mergedText, thinking: '', streaming: false, timestamp: 0 };
    playback.state = {
        key: 'dm-merged',
        playing: true,
        speech: {
            text: 'Come closer.',
            speaker: 'Elder Maren',
            previous: [{ text: 'Come closer.', speaker: 'Elder Maren' }],
        },
    };
    const html = renderToStaticMarkup(createElement(DmMessage, { item: mergedItem }));
    expect(html.match(/chat-dialogue-bubble/g)).toHaveLength(1);
    expect(html).toContain('(flat, one-eyed stare)');
    expect(html).toContain('(taps her stick)');
    expect(html.match(/<mark class="spoken-text">Come closer\.<\/mark>/g)).toHaveLength(1);
    expect(html.indexOf('<mark class="spoken-text">Come closer.</mark>')).toBeGreaterThan(html.indexOf('(taps her stick)'));
});

it('does not highlight a passage that has not reached the visible text yet', () => {
    expect(spokenPassage(splitDialogueBlocks('The door'), { text: 'The door swings open.', previous: [] })).toBeNull();
    expect(spokenPassage(splitDialogueBlocks(text), null)).toBeNull();
});
