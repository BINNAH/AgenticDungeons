import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DmMessage, PlayerLine } from '../src/play/items';
import type { Item } from '../src/play/transcript';

it('renders player messages with an enlarged framed portrait outside the speech bubble', () => {
    const item: Extract<Item, { kind: 'player' }> = {
        kind: 'player',
        key: 'p1',
        speaker: 'Aria',
        text: 'I check the ancient lock.',
        portraitUrl: '/portraits/aria.png',
        playerId: 'p-1',
        timestamp: 1,
    };
    const html = renderToStaticMarkup(createElement(PlayerLine, { item, mine: true, portraitUrl: null }));
    expect(html).toContain('chat-portrait-frame');
    expect(html).toContain('size-[clamp(6rem,24cqw,11rem)]');
    expect(html).toContain('aria-label="View Aria&#x27;s portrait"');
    expect(html).toContain('chat-player-text');
    expect(html).toContain('rounded-tr-md');
    expect(html).toContain('I check the ancient lock.');
    // Speaker header sits above the portrait + bubble row, and the portrait sits outside the bubble.
    expect(html.indexOf('chat-message-heading')).toBeLessThan(html.indexOf('chat-portrait-frame'));
    expect(html.indexOf('chat-portrait-frame')).toBeLessThan(html.indexOf('chat-player-text'));
});

it('falls back to a compact initial avatar when a player has no portrait image', () => {
    const item: Extract<Item, { kind: 'player' }> = {
        kind: 'player',
        key: 'p2',
        speaker: 'Bram',
        text: 'Ready.',
        portraitUrl: null,
        playerId: null,
        timestamp: 2,
    };
    const html = renderToStaticMarkup(createElement(PlayerLine, { item, mine: false, portraitUrl: null }));
    expect(html).not.toContain('chat-portrait-frame');
    expect(html).toContain('chat-portrait');
    expect(html).toContain('>B<');
});

it('renders layered DM NPC dialogue with an enlarged portrait outside a speech bubble', () => {
    const item: Extract<Item, { kind: 'dm' }> = {
        kind: 'dm',
        key: 'dm1',
        text: [
            'A farmhand drops a bucket.',
            '',
            '**Elder Maren** *(dry, gravelly)*: "Well. You\'re either the help or the problem. Which is it?"',
            '',
            'She taps her stick against the well stone.',
        ].join('\n'),
        thinking: '',
        streaming: false,
        timestamp: 3,
    };
    const html = renderToStaticMarkup(
        createElement(DmMessage, {
            item,
            portrait: name => (name === 'Elder Maren' ? '/portraits/maren.png' : null),
        }),
    );
    expect(html).toContain('chat-dialogue');
    expect(html).toContain('chat-portrait-frame');
    expect(html).toContain('size-[clamp(6rem,24cqw,11rem)]');
    expect(html).toContain('chat-dialogue-bubble');
    expect(html).toContain('rounded-tl-md');
    expect(html).toContain('Elder Maren');
    expect(html).toContain('(dry, gravelly)');
    // Speaker header sits above the portrait + bubble row, and stage directions live inside the bubble.
    const headingIdx = html.indexOf('Elder Maren');
    const portraitIdx = html.indexOf('chat-portrait-frame', headingIdx);
    const bubbleIdx = html.indexOf('chat-dialogue-bubble');
    const directionIdx = html.indexOf('(dry, gravelly)');
    const quoteIdx = html.indexOf('either the help or the problem');
    expect(headingIdx).toBeGreaterThan(-1);
    expect(headingIdx).toBeLessThan(portraitIdx);
    expect(portraitIdx).toBeLessThan(bubbleIdx);
    expect(bubbleIdx).toBeLessThan(directionIdx);
    expect(directionIdx).toBeLessThan(quoteIdx);
});
