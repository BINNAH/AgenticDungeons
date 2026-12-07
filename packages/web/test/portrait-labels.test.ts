// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Lightbox } from '../src/components/sheet/Portraits';
import type { CampaignPortrait } from '../src/lib/types';
import { DmMessage, PlayerLine } from '../src/play/items';
import { useApp } from '../src/store/app';
import { useNarration, usePlay } from '../src/store/play';

const npc: CampaignPortrait = {
    subject: 'npc:brin', progressId: 'campaign:c:npc:brin', name: 'Brin the Smith',
    appearance: '', enabled: true, generating: false,
    portraits: [
        { key: 'main', label: 'Neutral', url: '/brin.webp' },
        { key: 'surprised', label: 'Surprised', url: '/brin-surprised.webp' },
    ],
};
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    usePlay.setState({ campaignPortraits: [npc] });
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    usePlay.setState({ campaignPortraits: [] });
    useApp.setState({ characterPortraits: {} });
    useNarration.setState({ key: null, playing: false, speech: null });
    vi.unstubAllGlobals();
});

it.each([
    ['gasping', 'Surprised', '/brin-surprised.webp'],
    ['panicked', 'Neutral', '/brin.webp'],
])('labels the displayed NPC expression for %s on hover and zoom, including unavailable-expression fallback', async (direction, label, url) => {
    await act(async () => root.render(createElement(DmMessage, {
        item: { kind: 'dm', key: 'dm1', text: `**Brin the Smith** *(${direction})*: "What?"`, thinking: '', streaming: false, timestamp: 1 },
    })));
    const button = container.querySelector<HTMLButtonElement>('.chat-portrait-frame')!;
    expect(button.textContent).toBe(label);
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.querySelector('img')?.getAttribute('src')).toBe(url);
    await act(async () => button.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(`Brin the SmithExpression: ${label}`);
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(url);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('keeps the hover and open zoom labels in sync with the narrated beat', async () => {
    await act(async () => root.render(createElement(DmMessage, {
        item: { kind: 'dm', key: 'dm1', text: '**Brin** *(gasping)*: "What?"\n**Brin** *(neutral)*: "All right."', thinking: '', streaming: false, timestamp: 1 },
    })));
    const button = container.querySelector<HTMLButtonElement>('.chat-portrait-frame')!;
    await act(async () => button.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Expression: Neutral');
    await act(async () => { useNarration.setState({ key: 'dm1', playing: true, speech: { speaker: 'Brin', text: 'What?', previous: [] } }); });
    expect(button.textContent).toBe('Surprised');
    expect(button.hasAttribute('title')).toBe(false);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Expression: Surprised');
});

it('labels saved player portraits without requiring their old set to remain in the catalog', async () => {
    await act(async () => root.render(createElement(PlayerLine, {
        item: { kind: 'player', key: 'p1', speaker: 'Aria', text: 'Ow.', portraitUrl: '/api/portraits/portrait-hero-oldbatch-hurt.png?v=123', playerId: null, timestamp: 1 },
        mine: true, portraitUrl: null,
    })));
    const button = container.querySelector<HTMLButtonElement>('.chat-portrait-frame')!;
    expect(button.textContent).toBe('Wounded');
    expect(button.hasAttribute('title')).toBe(false);
    await act(async () => button.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('AriaExpression: Wounded');
});

it('matches cached portrait metadata across URL versions and leaves scene artwork unlabeled', async () => {
    useApp.setState({ characterPortraits: { hero: [{ key: 'happy', label: 'Happy', url: '/custom-hero.png?v=2' }] } });
    await act(async () => root.render(createElement(Lightbox, {
        images: [
            { key: 'hero', label: 'Aria', url: '/custom-hero.png?v=1' },
            { key: 'location', label: 'The Angry Inn', url: '/api/locations/location-angry.png' },
        ], start: 0, onClose: () => {},
    })));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Expression: Happy');
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Next"]')!.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('The Angry Inn');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Expression:');
});
