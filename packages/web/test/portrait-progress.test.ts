// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXPRESSION_VARIANTS } from '@agentic-dungeons/server/portrait-expressions';
import { describePortraitProgress, PortraitGallery, sortPortraits, usePortraits } from '../src/components/sheet/Portraits';
import { api } from '../src/lib/api';
import type { CharacterView } from '../src/lib/types';
import { useApp } from '../src/store/app';

const hero: CharacterView = {
    id: 'hero-1',
    name: 'Puddles',
    gender: null,
    race: 'Human',
    class: 'Fighter',
    level: 1,
    hp_current: 12,
    hp_max: 12,
    ac: 16,
    xp: 0,
    fighting_style: null,
    stats: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 },
    backstory: null,
    appearance: 'Two gleaming swords and a dented iron helm',
    appearance_expanded: null,
    inventory: { equipped: {}, items: [], gold: 0 },
    spell_state: null,
    portrait: 'portraits/hero-1-main.png',
    voice_id: null,
    dice_appearance: null,
    died_at: null,
    created_at: 1,
    updated_at: 1,
    portraitUrl: '/api/portraits/hero-1-main.png?v=1',
    portraitsGenerating: true,
};

afterEach(() => {
    useApp.setState({ portraits: {}, characterPortraits: {}, characterVersion: {} });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('describePortraitProgress', () => {
    it('shows standalone startup and download statuses directly', () => {
        expect(describePortraitProgress({
            done: 0, total: 1, variant: 'main', status: 'Loading flux2-klein-9b weights (55%)…',
        })).toEqual({
            label: 'Loading flux2-klein-9b weights (55%)…',
            counter: '0/1',
            percent: 6,
        });
    });

    it('shows step counter and smooth sub-step percentage for a single portrait', () => {
        expect(describePortraitProgress({
            done: 0, total: 1, variant: 'main', status: 'Step 2/4', step: 2, totalSteps: 4,
        })).toEqual({
            label: 'Painting main…',
            counter: 'Step 2/4',
            percent: 50,
        });

        expect(describePortraitProgress({
            done: 0, total: 1, variant: 'main', status: 'Decoding image…', step: 4, totalSteps: 4,
        })).toEqual({
            label: 'Painting main · Decoding image…',
            counter: 'Step 4/4',
            percent: 100,
        });
    });

    it('combines batch count and step progress for a full portrait set', () => {
        expect(describePortraitProgress({
            done: 1, total: 5, variant: 'happy', status: 'Step 2/4', step: 2, totalSteps: 4,
        })).toEqual({
            label: 'Painting happy · Step 2/4',
            counter: '1/5',
            percent: 30,
        });
    });
});

describe('sortPortraits', () => {
    it('orders main first, then expressions in generation order, then unknown keys', () => {
        const sorted = sortPortraits([
            { key: 'custom', label: 'Custom', url: '/custom.png' },
            { key: 'happy', label: 'Happy', url: '/happy.png' },
            { key: 'main', label: 'Neutral', url: '/main.png' },
            { key: 'laughing', label: 'Laughing', url: '/laughing.png' },
            { key: 'excited', label: 'Excited', url: '/excited.png' },
        ]);
        expect(sorted.map(p => p.key)).toEqual(['main', 'laughing', 'excited', 'happy', 'custom']);
    });
});

describe('PortraitGallery live expression generation', () => {
    it('shows finished expressions, the active painting tile, and queued slots during an expression batch', () => {
        const html = renderToStaticMarkup(createElement(PortraitGallery, {
            character: hero,
            portraits: [
                { key: 'main', label: 'Neutral', url: '/api/portraits/main.png' },
                { key: 'laughing', label: 'Laughing', url: '/api/portraits/laughing.png' },
            ],
            progress: { done: 1, total: 12, variant: 'excited', step: 2, totalSteps: 4 },
        }));

        expect(html).toContain('/api/portraits/laughing.png');
        expect(html).toContain('aria-label="Laughing"');
        expect(html).toContain('aria-label="Painting Excited"');
        expect(html).toContain('2/4');
        expect(html).toContain('aria-label="Happy queued"');
        expect(html).toContain('aria-label="Wounded queued"');
        for (const variant of EXPRESSION_VARIANTS) {
            expect(html).toContain(variant.label);
        }
    });

    it('does not show empty expression slots while painting a single main portrait', () => {
        const html = renderToStaticMarkup(createElement(PortraitGallery, {
            character: hero,
            portraits: [{ key: 'main', label: 'Neutral', url: '/api/portraits/main.png' }],
            progress: { done: 0, total: 1, variant: 'main', step: 1, totalSteps: 4 },
        }));

        expect(html).toContain('Painting');
        expect(html).not.toContain('Portrait expressions');
        expect(html).not.toContain('queued');
    });

    it('updates live as characterPortraits arrives in the store without waiting for portrait_done', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.spyOn(api, 'character').mockResolvedValue({
            character: hero,
            portraits: [{ key: 'main', label: 'Neutral', url: '/api/portraits/main.png' }],
        });

        function Harness() {
            const portraits = usePortraits(hero.id);
            return createElement(PortraitGallery, { character: hero, portraits });
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root: Root = createRoot(container);
        try {
            useApp.setState({
                portraits: { [hero.id]: { done: 0, total: 12, variant: 'laughing', step: 1, totalSteps: 4 } },
            });
            await act(async () => { root.render(createElement(Harness)); });
            expect(container.querySelector('[aria-label="Painting Laughing"]')).not.toBeNull();
            expect(container.querySelector('img[src="/api/portraits/laughing.png"]')).toBeNull();

            await act(async () => {
                useApp.setState({
                    characterPortraits: {
                        [hero.id]: [
                            { key: 'main', label: 'Neutral', url: '/api/portraits/main.png' },
                            { key: 'laughing', label: 'Laughing', url: '/api/portraits/laughing.png' },
                        ],
                    },
                    portraits: { [hero.id]: { done: 1, total: 12, variant: 'excited', step: 1, totalSteps: 4 } },
                });
            });

            expect(container.querySelector('img[src="/api/portraits/laughing.png"]')).not.toBeNull();
            expect(container.querySelector('[aria-label="Painting Excited"]')).not.toBeNull();
        } finally {
            await act(async () => { root.unmount(); });
            container.remove();
        }
    });
});
