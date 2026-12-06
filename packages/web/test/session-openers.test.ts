// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ session: vi.fn(), campaign: vi.fn() }));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'player', send: vi.fn(), join: vi.fn(), leave: vi.fn(), subscribe: vi.fn(), onStateChange: vi.fn(),
} }));
vi.mock('../src/lib/api', () => ({ api: { session: mocks.session, campaign: mocks.campaign } }));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({ play: vi.fn(), stop: vi.fn(), unlock: vi.fn() }),
}));

import { usePlay } from '../src/store/play';
import { SessionIntro } from '../src/play/ChatView';
import { sessionOpeners } from '../src/play/session-openers';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.session.mockResolvedValue({ session: { campaign_id: 'campaign', title: 'Adventure' }, transcript: [], busy: false });
    mocks.campaign.mockResolvedValue({ campaign: { name: 'Campaign' }, characters: [], gameState: null, scene: null, tts: { enabled: false } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});
afterEach(async () => {
    await act(async () => root.unmount());
    usePlay.getState().close();
    container.remove();
    vi.unstubAllGlobals();
});

it('keeps four distinct suggestions with zero, one, or two remembered openers', () => {
    const defaults = sessionOpeners();
    expect(defaults).toHaveLength(4);
    expect(sessionOpeners(['A remembered opening.'])).toEqual(['A remembered opening.', ...defaults.slice(0, 3)]);
    expect(sessionOpeners(["LET'S  BEGIN OUR ADVENTURE.", 'My own prompt.']))
        .toEqual(["LET'S  BEGIN OUR ADVENTURE.", 'My own prompt.', ...defaults.slice(1, 3)]);
    expect(sessionOpeners(['Duplicate.', 'duplicate!'])).toEqual(['Duplicate.', ...defaults.slice(0, 3)]);
});

it('loads remembered prompts into the four buttons and sends the full selected text', async () => {
    const prompts = ['I ask the village elder about the missing travelers.', 'A long opening. '.repeat(60).trim()];
    mocks.session.mockResolvedValueOnce({ session: { campaign_id: 'campaign', title: 'Adventure' }, transcript: [], busy: false, openingPrompts: prompts });
    const onPick = vi.fn();
    await act(async () => {
        await usePlay.getState().open('session');
        root.render(createElement(SessionIntro, { onPick }));
    });
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('.session-intro-actions button')];
    expect(buttons.map(button => button.textContent)).toEqual([...prompts, ...sessionOpeners().slice(0, 2)]);
    await act(async () => buttons[1].click());
    expect(onPick).toHaveBeenCalledExactlyOnceWith(prompts[1]);
    expect(buttons[1].title).toBe(prompts[1]);

    await act(async () => { await usePlay.getState().open('another-session'); });
    expect(usePlay.getState().openingPrompts).toEqual([]);
    expect([...container.querySelectorAll('.session-intro-actions button')].map(button => button.textContent)).toEqual(sessionOpeners());
});
