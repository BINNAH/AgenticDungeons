import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ServerMessage } from '../src/lib/types';
import type { TableChatMessage } from '../src/lib/table-chat-types';

const mocks = vi.hoisted(() => ({
    listeners: [] as ((message: ServerMessage) => void)[],
    receive: (message: ServerMessage) => { for (const listener of mocks.listeners) listener(message); },
    send: vi.fn(), session: vi.fn(), campaign: vi.fn(), play: vi.fn(), unlock: vi.fn(),
}));
vi.mock('../src/lib/socket', () => ({ socket: {
    playerId: 'aria', state: 'open', send: mocks.send, join: vi.fn(), leave: vi.fn(),
    onStateChange: vi.fn(),
    subscribe: (listener: (message: ServerMessage) => void) => { mocks.listeners.push(listener); },
} }));
vi.mock('../src/lib/api', () => ({ api: { session: mocks.session, campaign: mocks.campaign } }));
vi.mock('../src/audio/narration', async original => ({
    ...await original<typeof import('../src/audio/narration')>(),
    createBrowserPlayer: () => ({ play: mocks.play, stop: vi.fn(), unlock: mocks.unlock }),
}));
vi.mock('../src/play/useDictation', () => ({ useDictation: () => ({ phase: 'idle', active: false, available: true, isActive: () => false }) }));

import { usePlay } from '../src/store/play';
import { socket } from '../src/lib/socket';
import { useSettings } from '../src/store/settings';
import { Composer } from '../src/play/Composer';
import { TableChatLine } from '../src/play/items';
import { chatDraft, withTableChat } from '../src/play/table-chat';
import { applyLive, segmentKey, type Item } from '../src/play/transcript';

const game = { combat: null, enemies: [] };
const chat: TableChatMessage = { id: 'chat-1', playerId: 'bram', speaker: 'Bram', text: 'Let’s make a plan.', portraitUrl: '/bram.png', timestamp: 150 };
const table: Extract<ServerMessage, { type: 'table' }> = {
    type: 'table', sessionId: 'session', campaignId: 'camp', gameState: game, scene: null, busy: false,
    players: [{ id: 'aria', name: 'Aria', online: true, characterIds: [] }, { id: 'bram', name: 'Bram', online: true, characterIds: [] }],
};

beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    socket.state = 'open';
    mocks.session.mockResolvedValue({ session: { campaign_id: 'camp', title: 'Table chat' }, transcript: [], busy: false });
    mocks.campaign.mockResolvedValue({ campaign: { name: 'Campaign' }, characters: [], gameState: game, scene: null, tts: { enabled: true } });
    useSettings.setState({ voice: true, playerVoice: true, hearSelf: true, dice: 'off', sfx: false });
    await usePlay.getState().open('session');
});
afterEach(() => {
    usePlay.getState().close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('routes the selected destination and per-message prefix, with no empty OOC sends', () => {
    expect(chatDraft('  hello  ', 'dm')).toEqual({ type: 'say', text: 'hello' });
    expect(chatDraft('  hello  ', 'table')).toEqual({ type: 'table_chat', text: 'hello' });
    expect(chatDraft(' // secret ', 'dm')).toEqual({ type: 'table_chat', text: 'secret' });
    expect(chatDraft('//\nsecret', 'dm')).toEqual({ type: 'table_chat', text: 'secret' });
    expect(chatDraft('//', 'dm').text).toBe('');
    expect(chatDraft('https://example.com', 'dm').type).toBe('say');
    expect(chatDraft('I say // hello', 'dm').type).toBe('say');
    usePlay.getState().say('// secret');
    usePlay.getState().tableSay('hello');
    usePlay.getState().say('//  ');
    expect(mocks.send.mock.calls).toEqual([[{ type: 'table_chat', text: 'secret' }], [{ type: 'table_chat', text: 'hello' }]]);
    expect(mocks.unlock).not.toHaveBeenCalled();
    usePlay.getState().say('I open the door.');
    expect(mocks.send).toHaveBeenLastCalledWith({ type: 'say', text: 'I open the door.' });
});

it('shows the correct destination for default, saved OOC, and prefix drafts', () => {
    let savedText = ''; let savedMode = 'dm';
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => key.startsWith('draft-mode.') ? savedMode : savedText });
    const render = () => renderToStaticMarkup(createElement(Composer, { sessionId: 'session' }));
    const toggle = /aria-label="Out-of-character \(OOC\) table chat" aria-pressed="(true|false)"/;
    expect(render()).toContain('aria-label="Send to DM"');
    expect(render().match(toggle)?.[1]).toBe('false');
    savedMode = 'table'; savedText = 'Ready?';
    let html = render();
    expect(html).toContain('aria-label="Send to table"');
    expect(html).toContain('Players only · DM won’t hear this');
    expect(html.match(toggle)?.[1]).toBe('true');
    savedMode = 'dm'; savedText = '// Plan first';
    html = render();
    expect(html).toContain('aria-label="Send to table"');
    expect(html.match(toggle)?.[1]).toBe('true');
    savedText = 'I open the door.';
    expect(render()).toContain('aria-label="Send to DM"');
});

it('loads, deduplicates, and retains table chat through streaming, resync, and rewind without voice', async () => {
    mocks.receive({ ...table, tableChat: [chat] });
    mocks.receive({ type: 'player_message', playerId: 'aria', speaker: 'Aria', text: 'Look around.', portraitUrl: null, timestamp: 100 });
    mocks.receive({ type: 'dm_start', turnId: 'turn' });
    mocks.receive({ type: 'text_delta', delta: 'A quiet ' });
    const key = usePlay.getState().items.at(-1)?.key;
    mocks.receive({ type: 'table_chat', ...chat });
    mocks.receive({ type: 'table_chat', ...chat, id: 'chat-2' });
    mocks.receive({ type: 'text_delta', delta: 'room.' });
    expect(usePlay.getState().items.at(-1)).toMatchObject({ key, text: 'A quiet room.', streaming: true });
    expect(usePlay.getState().tableChat).toHaveLength(2);
    expect(mocks.play).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    const allChat = usePlay.getState().tableChat;
    mocks.receive({ ...table, tableChat: allChat }); // reconnect triggers REST resync
    await vi.waitFor(() => expect(mocks.session).toHaveBeenCalledTimes(2));
    expect(usePlay.getState().tableChat).toEqual(allChat);
    mocks.receive({ type: 'restored', transcript: [], gameState: game, scene: null,
        checkpoints: [], combatPictures: [], scenePictures: [], arenaBackgrounds: [] });
    expect(usePlay.getState().items).toEqual([]);
    expect(usePlay.getState().tableChat).toEqual(allChat);
    usePlay.getState().close();
    expect(usePlay.getState().tableChat).toEqual([]);
});

it('renders OOC alongside game messages without splitting DM segments or exposing playback controls', () => {
    const dm: Item = { kind: 'dm', key: 'dm', text: 'A quiet ', thinking: '', streaming: true, timestamp: 100 };
    const tool: Item = { kind: 'tool', key: 'tool', name: 'roll_dice', args: {}, result: null, events: [], live: true, isError: false, timestamp: 200 };
    const merged = withTableChat([dm, tool], [chat]);
    expect(merged.map(item => item.kind)).toEqual(['dm', 'table_chat', 'tool']);
    expect(merged[0]).toBe(dm);
    expect(segmentKey(merged, 0)).toBe('dm');
    const updated = applyLive([dm], { type: 'text_delta', delta: 'room.' });
    expect(withTableChat(updated, [chat])[0]).toMatchObject({ key: 'dm', text: 'A quiet room.' });
    const item = merged[1] as Extract<Item, { kind: 'table_chat' }>;
    const html = renderToStaticMarkup(createElement(TableChatLine, { item }));
    expect(html).toContain('Table chat · DM didn’t hear this');
    expect(html).toContain('Bram');
    expect(html).toContain('Let’s make a plan.');
    expect(html).not.toContain('<button');
});

it('refreshes presence expiry, clears idle and offline seats, and never queues presence while disconnected', () => {
    usePlay.getState().typing('typing');
    expect(mocks.send).not.toHaveBeenCalled(); // not seated yet
    mocks.receive(table);
    usePlay.getState().typing('typing');
    expect(mocks.send).toHaveBeenLastCalledWith({ type: 'typing', state: 'typing' });
    socket.state = 'closed';
    mocks.send.mockClear();
    usePlay.getState().typing('speaking');
    expect(mocks.send).not.toHaveBeenCalled();
    socket.state = 'open';
    const active = () => ({ type: 'presence' as const, playerId: 'bram', speaker: 'Bram', state: 'speaking' as const, expiresAt: Date.now() + 6000 });
    mocks.receive(active());
    vi.advanceTimersByTime(5000);
    mocks.receive(active());
    vi.advanceTimersByTime(5000);
    expect(usePlay.getState().presence).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(usePlay.getState().presence).toEqual([]);
    mocks.receive({ ...active(), expiresAt: Date.now() - 60_000 }); // a server clock behind this device
    expect(usePlay.getState().presence).toHaveLength(1);
    vi.advanceTimersByTime(6000);
    expect(usePlay.getState().presence).toEqual([]);
    mocks.receive(active());
    mocks.receive({ ...active(), state: 'idle' });
    expect(usePlay.getState().presence).toEqual([]);
    mocks.receive(active());
    mocks.receive({ type: 'players', players: table.players.filter(p => p.id !== 'bram') });
    expect(usePlay.getState().presence).toEqual([]);
    mocks.receive({ ...table, presence: [active()] });
    expect(usePlay.getState().presence).toHaveLength(1);
    usePlay.getState().close();
    expect(usePlay.getState().presence).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
});
