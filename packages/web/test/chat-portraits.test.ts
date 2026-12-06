import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DmMessage, PlayerLine } from '../src/play/items';
import type { Item } from '../src/play/transcript';

it('renders left-aligned player messages with a framed portrait beside the stacked name and open text', () => {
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
    expect(html).toContain('size-[clamp(4.5rem,14cqw,6rem)]');
    expect(html).toContain('aria-label="View Aria&#x27;s portrait"');
    expect(html).toContain('chat-player-text');
    expect(html).not.toContain('flex-row-reverse');
    expect(html).not.toContain('rounded-tr-md');
    expect(html).toContain('I check the ancient lock.');
    // Portrait sits on the left, with the speaker name stacked above the text beside it.
    expect(html.indexOf('chat-portrait-frame')).toBeLessThan(html.indexOf('chat-message-heading'));
    expect(html.indexOf('chat-message-heading')).toBeLessThan(html.indexOf('chat-player-text'));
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

it('renders layered DM NPC dialogue and AI allies without chat bubbles or DM narration portraits', () => {
    const item: Extract<Item, { kind: 'dm' }> = {
        kind: 'dm',
        key: 'dm1',
        text: [
            'A farmhand drops a bucket.',
            '',
            '**Elder Maren** *(dry, gravelly)*: "Well. You\'re either the help or the problem. Which is it?"',
            '',
            '**ClericPerson** *(whispering)*: "Take the job."',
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
            portrait: name => (name === 'Elder Maren' ? '/portraits/maren.png' : name === 'ClericPerson' ? '/portraits/cleric.png' : null),
            side: name => (name === 'ClericPerson' ? 'ally' : 'npc'),
        }),
    );
    expect(html).toContain('chat-dialogue');
    expect(html).toContain('chat-portrait-frame');
    expect(html).toContain('size-[clamp(4.5rem,14cqw,6rem)]');
    expect(html).toContain('chat-dialogue-body');
    expect(html).not.toContain('chat-dialogue-bubble');
    expect(html).not.toContain('rounded-tl-md');
    expect(html).not.toContain('Dungeon Master');
    expect(html).toContain('Elder Maren');
    expect(html).toContain('(dry, gravelly)');
    expect(html).toContain('ClericPerson');
    expect(html).toContain('is-ally');
    expect(html).toContain('text-[#8fc4a3]');
    // Portrait sits on the left, followed by speaker name, stage direction, and dialogue text.
    const portraitIdx = html.indexOf('aria-label="View Elder Maren&#x27;s portrait"');
    const headingIdx = html.indexOf('Elder Maren', portraitIdx + 40);
    const bodyIdx = html.indexOf('chat-dialogue-body', headingIdx);
    const directionIdx = html.indexOf('(dry, gravelly)', bodyIdx);
    const quoteIdx = html.indexOf('either the help or the problem', directionIdx);
    expect(portraitIdx).toBeGreaterThan(-1);
    expect(portraitIdx).toBeLessThan(headingIdx);
    expect(headingIdx).toBeLessThan(bodyIdx);
    expect(bodyIdx).toBeLessThan(directionIdx);
    expect(directionIdx).toBeLessThan(quoteIdx);
});
