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
    expect(html).toContain('w-20 h-20 sm:w-28 sm:h-28');
    expect(html).toContain('aria-label="View Aria&#x27;s portrait"');
    expect(html).toContain('chat-player-text');
    expect(html).toContain('I check the ancient lock.');
    // Portrait frame sits outside the speech bubble, not nested inside it.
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
    expect(html).toContain('w-20 h-20 sm:w-28 sm:h-28');
    expect(html).toContain('chat-dialogue-bubble');
    expect(html).toContain('rounded-bl-md');
    expect(html).toContain('Elder Maren');
    expect(html).toContain('(dry, gravelly)');
    // Portrait and speaker header are outside the speech bubble, and dialogue text is inside it.
    const portraitIdx = html.indexOf('chat-portrait-frame');
    const headingIdx = html.indexOf('Elder Maren');
    const bubbleIdx = html.indexOf('chat-dialogue-bubble');
    const quoteIdx = html.indexOf('either the help or the problem');
    expect(portraitIdx).toBeGreaterThan(-1);
    expect(portraitIdx).toBeLessThan(bubbleIdx);
    expect(headingIdx).toBeLessThan(bubbleIdx);
    expect(bubbleIdx).toBeLessThan(quoteIdx);
});
