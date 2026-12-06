import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindingFromSettings, completeWith } from '../src/llm';
import { createManagedLlama } from '../src/llama';
import type { LlmSettings } from '../src/settings';

const fake = fileURLToPath(new URL('./fake-llama.mjs', import.meta.url));
const guardian = fileURLToPath(new URL('../bin/llama-child.mjs', import.meta.url));
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); while (cleanup.length) await cleanup.pop()!(); });

async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
}

async function waitFor(check: () => Promise<boolean>) {
    const deadline = Date.now() + 5000;
    while (!await check()) {
        if (Date.now() > deadline) throw new Error('Timed out waiting for child');
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

async function up(port: number) {
    try { return (await fetch(`http://127.0.0.1:${port}/v1/models`)).ok; } catch { return false; }
}

async function setup(model = 'local-test') {
    const port = await freePort();
    const dir = mkdtempSync(join(tmpdir(), 'ad-llama-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const settings: LlmSettings = { provider: 'openai-compatible', model, baseUrl: `http://127.0.0.1:${port}/v1` };
    const env = { LLAMA_SERVER_BIN: process.execPath, LLAMA_MODEL_PATH: 'test.gguf', LLAMA_SERVER_ARGS: JSON.stringify([fake]) };
    const managed = createManagedLlama(settings, bindingFromSettings(settings), dir, env, 5000)!;
    cleanup.push(async () => { managed.close(); await waitFor(async () => !await up(port)); });
    return { port, dir, settings, env, managed };
}

describe('managed llama.cpp', () => {
    it('starts once for concurrent calls, serves one-shot calls, and releases the port on close', async () => {
        const { managed, port } = await setup();
        await Promise.all([managed.ready(), managed.ready(), managed.binding.ensureReady!()]);
        const answer = await completeWith(managed.binding, managed.binding.getModel(), {
            messages: [{ role: 'user', content: 'Open the door.', timestamp: 0 }],
        });
        expect(answer.stopReason).toBe('stop');
        expect(answer.content).toContainEqual(expect.objectContaining({ type: 'text', text: 'The door opens.' }));
        managed.close();
        await waitFor(async () => !await up(port));
        await expect(managed.ready()).rejects.toThrow(/closed/);
    });

    it('does not replace or stop a different model using its port', async () => {
        const { managed, port } = await setup();
        const external = spawn(process.execPath, [fake, '--alias', 'different', '--host', '127.0.0.1', '--port', String(port)], { windowsHide: true });
        cleanup.push(async () => { external.kill(); await waitFor(async () => !await up(port)); });
        await waitFor(() => up(port));
        await expect(managed.ready()).rejects.toThrow(/not serving local-test/);
        managed.close();
        expect(await up(port)).toBe(true);
    });

    it('reuses a matching external model without owning it', async () => {
        const { managed, port } = await setup();
        const external = spawn(process.execPath, [fake, '--alias', 'local-test', '--host', '127.0.0.1', '--port', String(port)], { windowsHide: true });
        cleanup.push(async () => { external.kill(); await waitFor(async () => !await up(port)); });
        await waitFor(() => up(port));
        await managed.ready();
        managed.close();
        expect(await up(port)).toBe(true);
    });

    it('closes the runtime when the owning stdin pipe disappears', async () => {
        const port = await freePort();
        const proc = spawn(process.execPath, [guardian, process.execPath, fake, '--alias', 'test', '--host', '127.0.0.1', '--port', String(port)], {
            stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
        });
        cleanup.push(async () => { proc.stdin.end(); await waitFor(async () => !await up(port)); });
        await waitFor(() => up(port));
        proc.stdin.end();
        await waitFor(async () => !await up(port));
    });

    it('waits through a connection closing during server handoff', async () => {
        const { managed, port } = await setup();
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed', {
            cause: { code: 'UND_ERR_SOCKET' },
        }));
        await managed.ready();
        expect(await up(port)).toBe(true);
    });

    it('reports a failed executable without leaving startup pending', async () => {
        const { settings, env, dir } = await setup();
        const broken = createManagedLlama(settings, bindingFromSettings(settings), dir,
            { ...env, LLAMA_SERVER_BIN: join(dir, 'missing-llama-server') }, 5000)!;
        cleanup.push(() => broken.close());
        await expect(broken.ready()).rejects.toThrow(/exited/);
    });

    it('skips cloud providers and rejects remote endpoints or managed flag overrides', async () => {
        const { settings, env, dir } = await setup();
        const binding = bindingFromSettings(settings);
        expect(createManagedLlama({ ...settings, provider: 'openrouter' }, binding, dir, env)).toBeNull();
        expect(() => createManagedLlama({ ...settings, baseUrl: 'http://example.org/v1' }, binding, dir, env)).toThrow(/loopback/);
        expect(() => createManagedLlama(settings, binding, dir, { ...env, LLAMA_SERVER_ARGS: '["--host=0.0.0.0"]' })).toThrow(/LLAMA_SERVER_ARGS/);
        expect(() => createManagedLlama(settings, binding, dir, { ...env, LLAMA_SERVER_ARGS: '{}' })).toThrow(/JSON array/);
    });
});
