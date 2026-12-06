import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CampaignListItem, CharacterView } from '../src/lib/types';

const state = vi.hoisted(() => {
    const loc = { pathname: '/', search: '', origin: 'http://localhost:3500', protocol: 'http:', host: 'localhost:3500' };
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
        connection: 'open' as 'open' | 'connecting' | 'closed',
        sidebarCollapsed: false,
        set: vi.fn(),
    };
});

vi.mock('../src/store/app', () => ({
    useApp: (selector: (value: typeof state) => unknown) => selector(state),
}));
vi.mock('../src/store/settings', () => ({
    useSettings: Object.assign(
        () => ({ sidebarCollapsed: state.sidebarCollapsed, set: state.set }),
        { subscribe: () => () => {}, getState: () => ({ sidebarCollapsed: state.sidebarCollapsed, set: state.set }) },
    ),
}));

import { AppShell, AppSidebar } from '../src/components/shell';

const sampleHero: CharacterView = {
    id: 'hero-1',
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
    dice_appearance: null,
    died_at: null,
    created_at: 1,
    updated_at: 1,
    portraitUrl: null,
    portraitsGenerating: false,
};

const sampleCampaign: CampaignListItem = {
    id: 'camp-1',
    name: 'The Goblin Cave',
    setting: 'A frontier village',
    dm_notes: null,
    created_at: 1,
    updated_at: 2,
    characters: [],
};

afterEach(() => {
    state.me = null;
    state.campaigns = null;
    state.connection = 'open';
    state.sidebarCollapsed = false;
    (globalThis.location as { pathname: string; search: string }).pathname = '/';
    (globalThis.location as { pathname: string; search: string }).search = '';
});

describe('AppSidebar & AppShell', () => {
    it('starts with character navigation and reveals campaigns after choosing a character', () => {
        const html = renderToStaticMarkup(createElement(AppSidebar, { menuOpen: false, setMenuOpen: () => {} }));
        expect(html).toContain('AgenticDungeons');
        expect(html).toContain('Characters');
        expect(html).toContain('New character');
        expect(html).not.toContain('href="/campaigns"');
        expect(html).toContain('Settings');
        expect(html).toContain('Join on phone');
        expect(html).toContain('Connected');
        expect(html).not.toContain('Your campaigns');
    });

    it('shows the selected hero, their campaigns, and any live tables in the sidebar', () => {
        state.me = sampleHero;
        state.campaigns = [
            { ...sampleCampaign, characters: [{ ...sampleHero, is_active: true, joined_at: 1, player: null, auto_combat: false }] },
            { ...sampleCampaign, id: 'other', name: 'Another party' },
            {
                ...sampleCampaign,
                id: 'live-1',
                name: 'Open Dragon Lair',
                live: { campaignId: 'live-1', sessionId: 'sess-live', onlineCount: 2, players: [{ id: 'p1', name: 'Bram', characterIds: [] }, { id: 'p2', name: 'Cora', characterIds: [] }], busy: false },
            },
        ];
        (globalThis.location as { pathname: string }).pathname = '/campaigns/camp-1';
        const html = renderToStaticMarkup(createElement(AppSidebar, { menuOpen: false, setMenuOpen: () => {} }));
        expect(html).toContain('Playing as');
        expect(html).toContain('The Goblin Cave');
        expect(html).toContain('href="/campaigns/camp-1"');
        expect(html).toContain('Open Dragon Lair');
        expect(html).toContain('href="/play/sess-live"');
        expect(html).toContain('aria-current="page"');
        expect(html).toContain('Lyra');
        expect(html).toContain('Rogue · Lv 3');
        expect(html).toContain('href="/characters/hero-1"');
        expect(html).not.toContain('Another party');
        expect(html.indexOf('title="Characters"')).toBeLessThan(html.indexOf('title="Campaigns"'));
        expect(html).toContain('href="/" class="app-sidebar-label app-sidebar-brand"');
    });

    it('highlights only New character on the creation screen', () => {
        (globalThis.location as { pathname: string }).pathname = '/characters/new';
        const html = renderToStaticMarkup(createElement(AppSidebar, { menuOpen: false, setMenuOpen: () => {} }));
        expect(html.match(/aria-current="page"/g)).toHaveLength(1);
        expect(html).toContain('aria-current="page" title="New character"');
    });

    it('applies the collapsed class when sidebarCollapsed is enabled', () => {
        state.me = sampleHero;
        state.sidebarCollapsed = true;
        const html = renderToStaticMarkup(createElement(AppSidebar, { menuOpen: false, setMenuOpen: () => {} }));
        expect(html).toContain('app-sidebar is-collapsed');
        expect(html).toContain('Expand sidebar');
    });

    it('wraps page content in the persistent sidebar + scrollable main workspace', () => {
        state.me = sampleHero;
        state.campaigns = [sampleCampaign];
        const html = renderToStaticMarkup(createElement(AppShell, null, createElement('div', null, 'Main workspace body')));
        expect(html).toContain('app-shell');
        expect(html).toContain('app-sidebar');
        expect(html).toContain('app-main-scroll');
        expect(html).toContain('Main workspace body');
    });
});
