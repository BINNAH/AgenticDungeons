import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const playState = vi.hoisted(() => {
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: { pathname: '/play/sess-42', search: '', protocol: 'http:', host: 'localhost:3500', origin: 'http://localhost:3500' },
                history: { pushState: () => {}, replaceState: () => {} },
            },
        });
    }
    return {
        sessionId: 'sess-42' as string | null,
        sessionTitle: 'Goblin Cave',
        campaignId: 'camp-1' as string | null,
        campaignName: 'The Goblin Cave',
        ttsEnabled: false,
        seated: true,
        context: null,
        party: [],
        players: [],
        gameState: null,
    };
});

vi.mock('../src/store/play', () => ({
    browserPlayer: { unlock: vi.fn(), play: vi.fn(), stop: vi.fn() },
    myCharacterIds: () => [],
    usePlay: Object.assign(
        (selector: (value: typeof playState) => unknown) => selector(playState),
        {
            getState: () => playState,
            setState: (patch: Partial<typeof playState>) => Object.assign(playState, patch),
        },
    ),
}));

import { InviteModalContent, resolveInviteUrls } from '../src/play/InviteModal';
import { SessionSidebar } from '../src/play/SessionSidebar';

afterEach(() => {
    playState.sessionId = 'sess-42';
    playState.campaignName = 'The Goblin Cave';
});

describe('resolveInviteUrls', () => {
    it('prefers HTTPS LAN URL when HTTPS is configured and includes HTTP fallback + /local-https', () => {
        const resolved = resolveInviteUrls(
            {
                addresses: ['192.168.1.42'],
                httpUrl: 'http://192.168.1.42:3500',
                httpUrls: ['http://192.168.1.42:3500'],
                httpsUrl: 'https://192.168.1.42:3443',
                httpsUrls: ['https://192.168.1.42:3443'],
                httpsSetupUrl: 'http://192.168.1.42:3500/local-https',
            },
            '/play/sess-42',
            'http://localhost:3500',
        );

        expect(resolved.defaultProtocol).toBe('https');
        expect(resolved.httpsUrl).toBe('https://192.168.1.42:3443/play/sess-42');
        expect(resolved.httpUrl).toBe('http://192.168.1.42:3500/play/sess-42');
        expect(resolved.httpsSetupUrl).toBe('http://192.168.1.42:3500/local-https');
        expect(resolved.isLocalOnly).toBe(false);
    });

    it('uses HTTP LAN URL when HTTPS is not active', () => {
        const resolved = resolveInviteUrls(
            {
                addresses: ['192.168.1.42'],
                httpUrl: 'http://192.168.1.42:3500',
                httpUrls: ['http://192.168.1.42:3500'],
                httpsUrl: null,
                httpsUrls: [],
                httpsSetupUrl: null,
            },
            '/play/sess-42',
            'http://localhost:3500',
        );

        expect(resolved.defaultProtocol).toBe('http');
        expect(resolved.httpUrl).toBe('http://192.168.1.42:3500/play/sess-42');
        expect(resolved.httpsUrl).toBeNull();
        expect(resolved.httpsSetupUrl).toBeNull();
        expect(resolved.isLocalOnly).toBe(false);
    });

    it('falls back to browser origin and marks local-only when no LAN interfaces exist', () => {
        const resolved = resolveInviteUrls(
            { addresses: [], httpUrl: null, httpUrls: [], httpsUrl: null, httpsUrls: [], httpsSetupUrl: null },
            '/play/sess-42',
            'http://localhost:3500',
        );

        expect(resolved.defaultProtocol).toBe('http');
        expect(resolved.httpUrl).toBe('http://localhost:3500/play/sess-42');
        expect(resolved.isLocalOnly).toBe(true);
    });
});

describe('InviteModalContent', () => {
    it('renders SVG QR code, HTTPS URL, protocol toggle, copy button, and /local-https mic setup link when HTTPS is active', () => {
        const html = renderToStaticMarkup(createElement(InviteModalContent, {
            sessionPath: '/play/sess-42',
            campaignName: 'The Goblin Cave',
            fallbackOrigin: 'http://localhost:3500',
            lan: {
                addresses: ['192.168.1.42'],
                httpUrl: 'http://192.168.1.42:3500',
                httpUrls: ['http://192.168.1.42:3500'],
                httpsUrl: 'https://192.168.1.42:3443',
                httpsUrls: ['https://192.168.1.42:3443'],
                httpsSetupUrl: 'http://192.168.1.42:3500/local-https',
            },
        }));

        expect(html).toContain('<svg');
        expect(html).toContain('aria-label="QR code to join this session"');
        expect(html).toContain('https://192.168.1.42:3443/play/sess-42');
        expect(html).toContain('HTTPS (mic enabled)');
        expect(html).toContain('HTTP fallback');
        expect(html).toContain('Copy link');
        expect(html).toContain('Phone mic setup:');
        expect(html).toContain('href="http://192.168.1.42:3500/local-https"');
    });

    it('renders HTTP LAN QR without HTTPS toggle or /local-https callout when HTTPS is off', () => {
        const html = renderToStaticMarkup(createElement(InviteModalContent, {
            sessionPath: '/play/sess-42',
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

        expect(html).toContain('http://192.168.1.42:3500/play/sess-42');
        expect(html).toContain('Copy link');
        expect(html).not.toContain('HTTP fallback');
        expect(html).not.toContain('/local-https');
    });

    it('renders a network interface picker when multiple LAN IPv4 addresses are detected', () => {
        const html = renderToStaticMarkup(createElement(InviteModalContent, {
            sessionPath: '/play/sess-42',
            fallbackOrigin: 'http://localhost:3500',
            lan: {
                addresses: ['192.168.1.42', '10.0.0.12'],
                httpUrl: 'http://192.168.1.42:3500',
                httpUrls: ['http://192.168.1.42:3500', 'http://10.0.0.12:3500'],
                httpsUrl: null,
                httpsUrls: [],
                httpsSetupUrl: null,
            },
        }));

        expect(html).toContain('Network interface');
        expect(html).toContain('192.168.1.42');
        expect(html).toContain('10.0.0.12');
    });
});

describe('SessionSidebar Invite trigger', () => {
    it('renders an Invite button in the session sidebar', () => {
        const html = renderToStaticMarkup(createElement(SessionSidebar, {
            menuOpen: false,
            setMenuOpen: () => {},
        }));
        expect(html).toContain('Invite');
        expect(html).toContain('aria-label="Invite"');
    });
});
