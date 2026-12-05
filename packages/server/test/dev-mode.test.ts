/**
 * End-to-end verification of `npm start` (`packages/server/bin/dev.mjs`):
 * Vite dev middleware (HMR client, Tailwind CSS, SPA routing without swallowing /api),
 * live WebSocket coexistence, manual restarts, opt-in auto-reload, and clean shutdown.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { pidFilePath, readInstance, stopPreviousInstance } from '../src/instance';

const DEV_LAUNCHER = fileURLToPath(new URL('../bin/dev.mjs', import.meta.url));

const children: ChildProcess[] = [];
const tempDirs: string[] = [];

type Status = { dm: { model: string } };
type Control = { instanceId: string; restartToken: string | null };

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-dev-'));
    tempDirs.push(dir);
    return dir;
}

async function freePort(): Promise<number> {
    const s = createServer();
    await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
    const addr = s.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    await new Promise<void>(resolve => s.close(() => resolve()));
    return port;
}

function startDev(dataDir: string, port: number, watchBackend = false) {
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        AGENTIC_DUNGEONS_DATA: dataDir,
        HOST: '127.0.0.1',
        PORT: String(port),
        LLM_PROVIDER: undefined,
        LLM_BASE_URL: undefined,
        LLM_MODEL: undefined,
        TTS_PROVIDER: undefined,
        STT_PROVIDER: 'none',
        IMAGE_PROVIDER: 'none',
        COMFYUI_URL: '',
        COMFYUI_DIR: '',
        COMFYUI_START_CMD: '',
        HTTPS_PORT: '',
        HTTPS_CERT_FILE: '',
        HTTPS_KEY_FILE: '',
        HTTPS_CA_FILE: '',
    };
    const child = spawn(process.execPath, [DEV_LAUNCHER, ...(watchBackend ? ['--watch-backend'] : [])], {
        cwd: dataDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    children.push(child);
    let out = '';
    let err = '';
    let resolveReady!: () => void;
    let rejectReady!: (e: Error) => void;
    const ready = new Promise<void>((res, rej) => { resolveReady = res; rejectReady = rej; });
    child.stdout?.on('data', chunk => {
        out += chunk.toString();
        if (out.includes('AgenticDungeons running at')) resolveReady();
    });
    child.stderr?.on('data', chunk => { err += chunk.toString(); });
    const exited = new Promise<number | null>(resolve => {
        child.on('exit', code => {
            rejectReady(new Error(`dev launcher exited early (${code}): ${err || out}`));
            resolve(code);
        });
    });
    return { child, stdout: () => out, stderr: () => err, ready, exited };
}

afterEach(async () => {
    for (const dir of tempDirs) {
        await stopPreviousInstance(dir, { log: () => {} }).catch(() => {});
    }
    while (children.length) {
        const c = children.pop()!;
        if (c.exitCode === null) {
            try { c.kill('SIGKILL'); } catch { /* gone */ }
        }
    }
    while (tempDirs.length) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe('dev launcher (npm start)', () => {
    it.each([
        { mode: 'manual backend restarts by default', watchBackend: false },
        { mode: 'opt-in backend auto-reload', watchBackend: true },
    ])('$mode: serves frontend HMR, API, and /ws, applies config changes, and shuts down cleanly', async ({ watchBackend }) => {
        const dir = makeTempDir();
        const port = await freePort();
        const origin = `http://127.0.0.1:${port}`;
        const writeEnv = (body: string) => writeFileSync(join(dir, '.env'), body);

        writeEnv('TTS_PROVIDER=none\nLLM_PROVIDER=openai-compatible\nLLM_BASE_URL=http://127.0.0.1:9/v1\nLLM_MODEL=initial-dev-model\n');

        const dev = startDev(dir, port, watchBackend);
        await dev.ready;
        expect(dev.stdout()).toContain(`dev mode: Vite HMR + ${watchBackend ? 'backend auto-reload' : 'manual backend restarts'}`);

        // 1. Vite serves transformed index.html with HMR client + React entry, and dev assets.
        const htmlRes = await fetch(`${origin}/`);
        expect(htmlRes.status).toBe(200);
        const html = await htmlRes.text();
        expect(html).toContain('/@vite/client');
        expect(html).toContain('/src/main.tsx');

        const viteClientRes = await fetch(`${origin}/@vite/client`);
        expect(viteClientRes.status).toBe(200);

        const cssRes = await fetch(`${origin}/src/index.css`);
        expect(cssRes.status).toBe(200);
        expect(await cssRes.text()).toContain('--color-bg');

        // 2. API and server-control work, and unknown /api paths return 404 (not SPA HTML).
        const status = await (await fetch(`${origin}/api/status`)).json() as Status;
        expect(status.dm.model).toBe('openai-compatible / initial-dev-model');

        const missingApi = await fetch(`${origin}/api/does-not-exist`);
        expect(missingApi.status).toBe(404);

        const control = await (await fetch(`${origin}/api/server-control`)).json() as Control;
        expect(control.restartToken).toBeTruthy();

        // 3. Game WebSocket on /ws connects cleanly alongside Vite's HMR WebSocket.
        await new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
            ws.once('open', () => { ws.close(); resolve(); });
            ws.once('error', reject);
        });

        // 4. By default, .env edits leave the backend alive until an explicit restart.
        const firstPid = readInstance(dir)?.pid;
        expect(firstPid).toBeTruthy();
        writeEnv('TTS_PROVIDER=none\nLLM_PROVIDER=openai-compatible\nLLM_BASE_URL=http://127.0.0.1:9/v1\nLLM_MODEL=reloaded-dev-model\n');
        if (!watchBackend) {
            // Observe beyond the watcher's debounce instead of asserting immediately after writing.
            for (let i = 0; i < 5; i++) {
                await delay(200);
                expect(readInstance(dir)?.pid).toBe(firstPid);
                const unchanged = await (await fetch(`${origin}/api/status`)).json() as Status;
                expect(unchanged.dm.model).toBe('openai-compatible / initial-dev-model');
            }
            expect(dev.stdout()).not.toContain('[dev] Changed');
            const restarted = await fetch(`${origin}/api/server-control/restart`, {
                method: 'POST', headers: { 'x-restart-token': control.restartToken! },
            });
            expect(restarted.status).toBe(202);
        }
        await expect.poll(async () => {
            try { return (await (await fetch(`${origin}/api/status`)).json() as Status).dm.model; }
            catch { return null; }
        }, { timeout: 15_000 }).toBe('openai-compatible / reloaded-dev-model');
        expect(readInstance(dir)?.pid).not.toBe(firstPid);

        // 5. Watch mode also stays alive after a bad config and recovers when fixed.
        if (watchBackend) {
            writeEnv('TTS_PROVIDER=invalid-test-provider\n');
            await expect.poll(() => dev.stderr(), { timeout: 15_000 }).toContain('Waiting for file changes to restart');
            expect(dev.child.exitCode).toBeNull();

            writeEnv('TTS_PROVIDER=none\nLLM_PROVIDER=openai-compatible\nLLM_BASE_URL=http://127.0.0.1:9/v1\nLLM_MODEL=recovered-dev-model\n');
            await expect.poll(async () => {
                try { return (await (await fetch(`${origin}/api/status`)).json() as Status).dm.model; }
                catch { return null; }
            }, { timeout: 15_000 }).toBe('openai-compatible / recovered-dev-model');
        }

        // 6. Clean single-instance stop shuts down both child and dev launcher cleanly.
        expect(await stopPreviousInstance(dir, { log: () => {} })).toBe(true);
        expect(await dev.exited).toBe(0);
        expect(existsSync(pidFilePath(dir))).toBe(false);
    }, 45_000);

    it('exits with actionable output when a manual restart encounters a bad config', async () => {
        const dir = makeTempDir();
        const port = await freePort();
        const origin = `http://127.0.0.1:${port}`;
        writeFileSync(join(dir, '.env'), 'TTS_PROVIDER=none\n');
        const dev = startDev(dir, port);
        await dev.ready;
        const control = await (await fetch(`${origin}/api/server-control`)).json() as Control;

        writeFileSync(join(dir, '.env'), 'TTS_PROVIDER=invalid-test-provider\n');
        const restarted = await fetch(`${origin}/api/server-control/restart`, {
            method: 'POST', headers: { 'x-restart-token': control.restartToken! },
        });
        expect(restarted.status).toBe(202);
        expect(await dev.exited).toBe(1);
        expect(dev.stderr()).toContain('Unknown TTS_PROVIDER');
        expect(dev.stderr()).toContain('run npm start again');
        expect(existsSync(pidFilePath(dir))).toBe(false);
    }, 30_000);
});
