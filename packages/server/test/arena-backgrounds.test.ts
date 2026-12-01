import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GameState } from '@agentic-dungeons/engine';
import { ArenaBackgrounds, ARENA_NEGATIVE } from '../src/images/arenas';
import { ImageQueue } from '../src/images/queue';
import type { ImageRequest } from '../src/images/comfyui';
import type { LlmBinding } from '../src/llm';
import { SessionStore } from '../src/store';
import { scriptedLlm, TINY_PNG } from './helpers';

let dir: string;
let sqlite: Database.Database;
let store: SessionStore;
let session: string;
const trail: GameState = { combat: null, enemies: [], templateId: 'goblin_cave', currentLocationId: 'forest_trail', notes: [{ id: 1, text: 'SECRET treasure' }] };
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-arenas-'));
    sqlite = new Database(':memory:');
    store = new SessionStore(sqlite);
    session = store.createSession('campaign', 'Battle');
});
afterEach(() => { sqlite.close(); rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

function setup(generate: (req: ImageRequest) => Promise<Buffer> = async () => TINY_PNG, llm?: LlmBinding, width = 96) {
    const images = { name: 'fake', generate: vi.fn(generate) };
    const onUpdate = vi.fn();
    const before = vi.fn(async () => {});
    const arenas = new ArenaBackgrounds({
        store, queue: new ImageQueue(images, { before }), llm, dir, width, height: 64,
        urlFor: file => `/arenas/${file}`, onUpdate,
    });
    return { arenas, images, onUpdate, before };
}

it('prepares the current location without waiting, shares an in-flight render, and persists it for replay', async () => {
    let finish!: (png: Buffer) => void;
    const { arenas, images } = setup(() => new Promise(resolve => { finish = resolve; }));
    arenas.prefetch(trail);
    arenas.capture(session, 'first-fight', trail);
    const elsewhere = store.createSession('campaign', 'Another table');
    arenas.capture(elsewhere, 'same-place', trail);
    expect(arenas.list(session)[0]).toMatchObject({ status: 'pending', url: null, location: 'Forest Trail' });
    await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
    const request = images.generate.mock.calls[0][0];
    expect(request.prompt).toContain('forest');
    expect(request.prompt).toContain('completely empty');
    expect(request.prompt).toContain('quiet low-detail center');
    expect(request.prompt).not.toContain('SECRET');
    expect(request.negative).toBe(ARENA_NEGATIVE);
    finish(TINY_PNG);
    await arenas.idle();
    const saved = store.listArenaBackgrounds(session)[0];
    expect(existsSync(join(dir, saved.file))).toBe(true);
    expect(arenas.list(session)[0]).toMatchObject({ status: 'ready', url: `/arenas/${saved.file}` });
    expect(arenas.list(elsewhere)[0].url).toBe(arenas.list(session)[0].url);
    // A recreated service and another fight at this location reuse the same file.
    const again = setup();
    again.arenas.capture(session, 'second-fight', trail);
    again.arenas.capture(session, 'first-fight', { ...trail, currentLocationId: 'main_chamber' });
    await again.arenas.idle();
    expect(again.images.generate).not.toHaveBeenCalled();
    expect(again.arenas.list(session).map(p => p.url)).toEqual([`/arenas/${saved.file}`, `/arenas/${saved.file}`]);
    expect(new SessionStore(sqlite).listArenaBackgrounds(session)).toHaveLength(2);
});

it('rewrites populated places as empty scenery before GPU hooks and leaves hidden facts out of both models', async () => {
    const llm = scriptedLlm(() => ({ text: 'An empty timber village around a stone well at dusk.' }));
    const { arenas, images, before } = setup(undefined, llm.binding);
    arenas.capture(session, 'start', { ...trail, currentLocationId: 'millhaven' });
    await arenas.idle();
    expect(llm.calls[0].systemPrompt).toContain('Remove ALL people');
    expect(JSON.stringify(llm.calls[0])).not.toContain('SECRET');
    expect(images.generate.mock.calls[0][0].prompt).toContain('stone well at dusk');
    expect(before).toHaveBeenCalledOnce();
    expect(images.generate).toHaveBeenCalledAfter(before);
});

it('uses a different cache entry for another location or resolution and skips unknown locations', async () => {
    const first = setup();
    first.arenas.capture(session, 'trail', trail);
    first.arenas.capture(session, 'cave', { ...trail, currentLocationId: 'main_chamber' });
    first.arenas.capture(session, 'unknown', { combat: null, enemies: [] });
    await first.arenas.idle();
    expect(first.images.generate).toHaveBeenCalledTimes(2);
    const second = setup(undefined, undefined, 192);
    second.arenas.capture(session, 'larger', trail);
    await second.arenas.idle();
    expect(new Set(store.listArenaBackgrounds(session).map(p => p.file)).size).toBe(3);
});

it('falls back after a brief failure and backs off on provider failure without blocking combat', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const emptyLlm = scriptedLlm(() => ({ text: '' }));
    const fallback = setup(undefined, emptyLlm.binding);
    fallback.arenas.capture(session, 'fallback', trail);
    await fallback.arenas.idle();
    expect(fallback.arenas.list(session)[0].status).toBe('ready');
    const broken = setup(async () => { throw new Error('offline'); });
    const cave = { ...trail, currentLocationId: 'main_chamber' };
    broken.arenas.capture(session, 'failed', cave);
    await broken.arenas.idle();
    broken.arenas.capture(session, 'still-offline', cave);
    await broken.arenas.idle();
    expect(broken.images.generate).toHaveBeenCalledOnce();
    expect(broken.arenas.list(session).slice(1).map(p => p.status)).toEqual(['failed', 'failed']);
});

it('does not revive deleted sessions or publish after shutdown; pending records recover on restart', async () => {
    for (const close of [false, true]) {
        session = store.createSession('campaign', 'Transient');
        let finish!: (png: Buffer) => void;
        const { arenas, images, onUpdate } = setup(() => new Promise(resolve => { finish = resolve; }), undefined, close ? 192 : 96);
        arenas.capture(session, 'start', trail);
        await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
        if (close) arenas.close();
        else store.deleteSession(session);
        finish(TINY_PNG);
        await arenas.idle();
        expect(onUpdate).toHaveBeenCalledOnce();
        if (!close) expect(store.listArenaBackgrounds(session)).toEqual([]);
        else expect(new SessionStore(sqlite).listArenaBackgrounds(session)[0].status).toBe('failed');
    }
});
