import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessageEventStream, type AssistantMessage } from '@mariozechner/pi-ai';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createGameServer } from '../src/app';
import type { LlmBinding } from '../src/llm';
import { llmStartupFailureHint, ModelStartup, probeLlmStartup } from '../src/startup';
import { FAKE_MODEL, scriptedLlm } from './helpers';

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

describe('remote DM startup probe', () => {
    it('sends a tiny non-reasoning test message and resolves with timing', async () => {
        let seenReasoning: boolean | undefined;
        let seenMaxTokens: number | undefined;
        const reasoningModel = { ...FAKE_MODEL, reasoning: true };
        const scripted = scriptedLlm(() => ({ text: 'OK' }), reasoningModel);
        const llm: LlmBinding = {
            ...scripted.binding,
            streamFn: (model, context, options) => {
                seenReasoning = model.reasoning;
                seenMaxTokens = options?.maxTokens;
                return scripted.binding.streamFn!(model, context, options);
            },
        };

        const startup = new ModelStartup();
        const task = startup.track(
            { id: 'llm', label: 'Dungeon Master', model: 'openrouter / test-model' },
            async update => {
                update('Sending test message…');
                return await probeLlmStartup(llm);
            },
            llmStartupFailureHint,
        );
        expect(startup.snapshot()).toMatchObject({
            ready: false,
            models: [{ id: 'llm', label: 'Dungeon Master', model: 'openrouter / test-model', state: 'loading', detail: 'Sending test message…' }],
        });
        await task;
        expect(seenReasoning).toBe(false);
        expect(seenMaxTokens).toBe(32);
        expect(scripted.calls).toHaveLength(1);
        expect(startup.snapshot()).toMatchObject({
            ready: true,
            models: [{ id: 'llm', state: 'ready', detail: expect.stringMatching(/^Ready · \d+(\.\d)?(ms|s)$/) }],
        });
    });

    it('treats provider error stopReason and empty replies as failures with safe hints', async () => {
        const errorStream = (message: AssistantMessage): LlmBinding => ({
            getModel: () => FAKE_MODEL,
            getApiKey: () => 'sk-secret-key',
            streamFn: () => {
                const stream = createAssistantMessageEventStream();
                setTimeout(() => {
                    stream.push({ type: 'error', reason: 'error', error: message });
                }, 0);
                return stream;
            },
        });

        const authFailed = errorStream({
            role: 'assistant',
            content: [],
            api: FAKE_MODEL.api,
            provider: FAKE_MODEL.provider,
            model: FAKE_MODEL.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'error',
            errorMessage: 'HTTP 401 unauthorized for sk-secret-key',
            timestamp: Date.now(),
        });

        const log = vi.fn();
        const startup = new ModelStartup(log);
        await startup.track(
            { id: 'llm', label: 'Dungeon Master', model: 'openai / gpt-4o' },
            () => probeLlmStartup(authFailed),
            llmStartupFailureHint,
        );
        const snap = startup.snapshot();
        expect(snap.ready).toBe(false);
        expect(snap.models[0]).toMatchObject({
            state: 'error',
            detail: expect.stringContaining('Authentication failed'),
        });
        expect(JSON.stringify(snap)).not.toContain('sk-secret-key');
        expect(log).toHaveBeenCalledWith(expect.stringContaining('401'));

        const empty = scriptedLlm(() => ({}));
        await expect(probeLlmStartup(empty.binding)).rejects.toThrow(/empty response/i);
    });

    it('fails with a timeout hint when the DM model does not answer in time', async () => {
        const hanging: LlmBinding = {
            getModel: () => FAKE_MODEL,
            getApiKey: () => 'test-key',
            streamFn: (_model, _context, options) => {
                const stream = createAssistantMessageEventStream();
                options?.signal?.addEventListener('abort', () => {
                    stream.push({
                        type: 'error',
                        reason: 'aborted',
                        error: {
                            role: 'assistant',
                            content: [],
                            api: FAKE_MODEL.api,
                            provider: FAKE_MODEL.provider,
                            model: FAKE_MODEL.id,
                            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
                            stopReason: 'aborted',
                            errorMessage: 'Request was aborted',
                            timestamp: Date.now(),
                        },
                    });
                });
                return stream;
            },
        };

        const startup = new ModelStartup(vi.fn());
        await startup.track(
            { id: 'llm', label: 'Dungeon Master', model: 'anthropic / claude' },
            () => probeLlmStartup(hanging, { timeoutMs: 25 }),
            llmStartupFailureHint,
        );
        expect(startup.snapshot().models[0]).toMatchObject({
            state: 'error',
            detail: expect.stringContaining('did not answer in time'),
        });
    });

    it('maps common provider errors to safe recovery hints', () => {
        expect(llmStartupFailureHint(new Error('402 insufficient credits'))).toContain('credits or rate limit');
        expect(llmStartupFailureHint(new Error('429 rate limit exceeded'))).toContain('credits or rate limit');
        expect(llmStartupFailureHint(new Error('404 model_not_found'))).toContain('was not found');
        expect(llmStartupFailureHint(new Error('fetch failed: ECONNREFUSED'))).toContain('Could not reach');
        expect(llmStartupFailureHint(new Error('unexpected opaque provider blob'))).toContain('Check the server log');
    });
});
