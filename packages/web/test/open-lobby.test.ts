import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CampaignListItem, CharacterView } from '../src/lib/types';

const state = vi.hoisted(() => {
    const loc = { pathname: '/campaigns', search: '', origin: 'http://localhost:3500', protocol: 'http:', host: 'localhost:3500' };
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            location: loc,
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: loc,
                history: { pushState: () => {}, replaceState: () => {} },
                scrollTo: () => {},
            },
        });
    }
    return {
        me: null as CharacterView | null,
        campaigns: null as CampaignListItem[] | null,
        campaignsError: null as string | null,
        status: null,
        statusError: null,
        connection: 'open' as 'open' | 'connecting' | 'closed',
        lobbyVersion: {} as Record<string, number>,
        loadCampaigns: vi.fn(),
        loadStatus: vi.fn(),
        toast: vi.fn(),
    };
});

vi.mock('../src/store/app', () => ({
    useApp: Object.assign(
        (selector: (value: typeof state) => unknown) => selector(state),
        { getState: () => state },
    ),
    attempt: async <T,>(fn: () => Promise<T>) => fn(),
}));

import { InviteModalContent } from '../src/components/InviteModal';
import { CampaignsPage } from '../src/pages/CampaignsPage';

const hero: CharacterView = {
    id: 'hero-1',
    name: 'Poop Man',
    gender: 'Male',
    race: 'Human',
    class: 'Fighter',
    level: 1,
    hp_current: 12,
    hp_max: 12,
    ac: 18,
    xp: 0,
    stats: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 },
    backstory: null,
    appearance: null,
    appearance_expanded: null,
    inventory: { equipped: {}, items: [], gold: 10 },
    spell_state: null,
    portrait: null,
    voice_id: null,
    dice_appearance: null,
    died_at: null,
    created_at: 1,
    updated_at: 1,
    portraitUrl: null,
    portraitsGenerating: false,
};

afterEach(() => {
    state.me = null;
    state.campaigns = null;
    state.campaignsError = null;
});

describe('Open lobby (CampaignsPage)', () => {
    it('surfaces live tables at the top with direct join links and lets any hero join any open campaign', () => {
        state.me = hero;
        state.campaigns = [
            {
                id: 'camp-live',
                name: 'The Goblin Cave',
                setting: 'A frontier village',
                dm_notes: null,
                created_at: 1,
                updated_at: 2,
                characters: [],
                live: {
                    campaignId: 'camp-live',
                    sessionId: 'sess-live-1',
                    onlineCount: 2,
                    players: [
                        { id: 'p1', name: 'Aldric', characterIds: ['c1'] },
                        { id: 'p2', name: 'RogueKid', characterIds: ['c2'] },
                    ],
                    busy: false,
                },
            },
            {
                id: 'camp-mine',
                name: 'Sunken Crown',
                setting: 'Deep ruins',
                dm_notes: null,
                created_at: 1,
                updated_at: 2,
                characters: [{ ...hero, is_active: true, joined_at: 1, player: 'Poop Man', auto_combat: false }],
                live: null,
            },
            {
                id: 'camp-open',
                name: 'Tavern One-Shot',
                setting: 'The Rusty Tankard',
                dm_notes: null,
                created_at: 1,
                updated_at: 2,
                characters: [],
                live: null,
            },
        ];

        const html = renderToStaticMarkup(createElement(CampaignsPage));
        expect(html).toContain('Open lobby');
        expect(html).toContain('Join on phone');
        expect(html).toContain('Live tables');
        expect(html).toContain('Live · 2 playing');
        expect(html).toContain('At the table: Aldric, RogueKid');
        expect(html).toContain('href="/play/sess-live-1"');
        expect(html).toContain('Join live table');
        expect(html).toContain('Your campaigns');
        expect(html).toContain('Sunken Crown');
        expect(html).toContain('Other open campaigns');
        expect(html).toContain('Tavern One-Shot');
        expect(html).toContain('Join campaign');
        expect(html).not.toContain('One campaign at a time');
        expect(html.indexOf('Live tables')).toBeLessThan(html.indexOf('Your campaigns'));
        expect(html.indexOf('Your campaigns')).toBeLessThan(html.indexOf('Other open campaigns'));
    });

    it('supports a custom lobby description in InviteModalContent', () => {
        const html = renderToStaticMarkup(createElement(InviteModalContent, {
            sessionPath: '/campaigns',
            description: 'Scan on a phone connected to the same Wi-Fi to open the lobby and drop into any active table.',
            fallbackOrigin: 'http://localhost:3500',
            lan: {
                addresses: ['192.168.1.42'],
                httpUrl: 'http://192.168.1.42:3500',
                httpUrls: ['http://192.168.1.42:3500'],
                httpsUrl: null,
                httpsUrls: [],
                httpsSetupUrl: null,
            },
        }));
        expect(html).toContain('http://192.168.1.42:3500/campaigns');
        expect(html).toContain('open the lobby and drop into any active table');
    });
});
