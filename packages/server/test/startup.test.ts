import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createGameServer } from '../src/app';
import { ModelStartup } from '../src/startup';

const info = (id: string) => ({ id, label: id, model: `${id}-model` });

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

describe('model startup readiness', () => {
    it('is immediately ready with no models to preload', () => {
        expect(new ModelStartup().snapshot()).toEqual({ ready: true, models: [] });
    });

    it('waits for every model and its warm-up, reporting progress without mutating old snapshots', async () => {
        const startup = new ModelStartup();
        const voice = deferred();
        const image = deferred();
        const warmup = deferred();
        const tasks = [
            startup.track(info('voice'), () => voice.promise, 'Check voice settings.'),
            startup.track(info('images'), async update => {
                await image.promise;
                update('Warming up…');
                await warmup.promise;
            }, 'Check image settings.'),
        ];
        const first = startup.snapshot();
        expect(first.ready).toBe(false);
        expect(first.models.map(model => model.state)).toEqual(['loading', 'loading']);
        voice.resolve();
        image.resolve();
        await tasks[0];
        expect(startup.snapshot()).toMatchObject({ ready: false, models: [
            { state: 'ready' }, { state: 'loading', detail: 'Warming up…' },
        ] });
        warmup.resolve();
        await Promise.all(tasks);
        expect(startup.snapshot().ready).toBe(true);
        expect(first.models.every(model => model.state === 'loading')).toBe(true);
    });

    it('treats a loaded fallback as usable and keeps failures actionable without leaking logs', async () => {
        const log = vi.fn();
        const startup = new ModelStartup(log);
        await startup.track(info('voice'), async () => 'Ready · using Kokoro on CPU', 'Check voice settings.');
        expect(startup.snapshot().ready).toBe(true);
        await startup.track(info('images'), async () => { throw new Error('private child process details'); }, 'Check image settings.');
        expect(startup.snapshot()).toMatchObject({ ready: false, models: [
            { state: 'ready', detail: 'Ready · using Kokoro on CPU' },
            { state: 'error', detail: 'Check image settings.' },
        ] });
        expect(JSON.stringify(startup.snapshot())).not.toContain('private');
        expect(log).toHaveBeenCalledWith(expect.stringContaining('private child process details'));
    });

    it('serves live startup state over HTTP while models are still loading', async () => {
        const startup = new ModelStartup();
        const loaded = deferred();
        const task = startup.track(info('voice'), () => loaded.promise, 'Check voice settings.');
        const dataDir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-startup-'));
        const game = createGameServer({ dataDir, llm: null, startup: startup.snapshot });
        const app = express();
        app.use('/api', game.router);
        const server = createServer(app);
        try {
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            const { port } = server.address() as { port: number };
            const status = () => fetch(`http://127.0.0.1:${port}/api/status`).then(res => res.json());
            expect(await status()).toMatchObject({ startup: { ready: false, models: [{ state: 'loading' }] } });
            loaded.resolve();
            await task;
            expect(await status()).toMatchObject({ startup: { ready: true, models: [{ state: 'ready' }] } });
        } finally {
            loaded.resolve();
            await task;
            await new Promise<void>(resolve => server.close(() => resolve()));
            game.close();
            rmSync(dataDir, { recursive: true, force: true });
        }
    });
});
