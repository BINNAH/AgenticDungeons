/**
 * Single-instance graceful handoff: PID file helpers, token checks, and a real
 * two-process test launching `main.ts` twice on the same port and data dir.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpsGet } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    clearInstance, isLoopback, loopbackHostFor, pidFilePath, readInstance,
    SHUTDOWN_HEADER, SHUTDOWN_PATH, stopPreviousInstance, verifyShutdownToken, writeInstance,
} from '../src/instance';
import { findOpenSsl, generateLocalCertificates } from '../src/https-certificates';

const MAIN_TS = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const LAUNCHER = fileURLToPath(new URL('../bin/start.mjs', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const TSX_LOADER = pathToFileURL(join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;

const children: ChildProcess[] = [];
const tempDirs: string[] = [];
let openssl: string | undefined;
try { openssl = findOpenSsl(); } catch { /* HTTPS integration needs the optional setup tool. */ }
type Control = { instanceId: string; restartToken: string };
type Status = { dm: { model: string } };
type CharacterResponse = { character: { id: string; name: string } };

async function getJson<T>(url: string): Promise<T> {
    return await (await fetch(url)).json() as T;
}

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-instance-'));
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

function startMain(dataDir: string, port: number, supervised = false, envPatch: NodeJS.ProcessEnv = {}): { child: ChildProcess; stdout: () => string; stderr: () => string; ready: Promise<void>; exited: Promise<number | null> } {
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        AGENTIC_DUNGEONS_DATA: dataDir,
        HOST: '127.0.0.1',
        PORT: String(port),
        LLM_PROVIDER: '',
        LLM_MODEL: '',
        TTS_PROVIDER: 'none',
        IMAGE_PROVIDER: 'none',
        COMFYUI_URL: '',
        COMFYUI_DIR: '',
        COMFYUI_START_CMD: '',
        HTTPS_PORT: '', HTTPS_CERT_FILE: '', HTTPS_KEY_FILE: '', HTTPS_CA_FILE: '',
        ...envPatch,
    };
    const child = spawn(process.execPath, supervised ? [LAUNCHER] : ['--import', TSX_LOADER, MAIN_TS], { cwd: dataDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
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
            rejectReady(new Error(`server exited early (${code}): ${err || out}`));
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

describe('instance helpers', () => {
    it('writes, reads, and only clears its own PID file', () => {
        const dir = makeTempDir();
        writeInstance(dir, { pid: 111, port: 3500, host: '127.0.0.1', token: 'secret-a' });
        expect(readInstance(dir)).toEqual({ pid: 111, port: 3500, host: '127.0.0.1', token: 'secret-a' });

        // Another PID must not clear PID 111's record.
        clearInstance(dir, 222);
        expect(existsSync(pidFilePath(dir))).toBe(true);

        clearInstance(dir, 111);
        expect(existsSync(pidFilePath(dir))).toBe(false);
    });

    it('cleans up stale PID files without error', async () => {
        const dir = makeTempDir();
        writeInstance(dir, { pid: 999999, port: 3500, host: '127.0.0.1', token: 'stale' });
        expect(await stopPreviousInstance(dir)).toBe(false);
        expect(existsSync(pidFilePath(dir))).toBe(false);
    });

    it('checks loopback addresses and tokens strictly', () => {
        expect(isLoopback('127.0.0.1')).toBe(true);
        expect(isLoopback('::1')).toBe(true);
        expect(isLoopback('::ffff:127.0.0.1')).toBe(true);
        expect(isLoopback('192.168.1.5')).toBe(false);
        expect(isLoopback(undefined)).toBe(false);

        expect(loopbackHostFor('0.0.0.0')).toBe('127.0.0.1');
        expect(loopbackHostFor('::')).toBe('[::1]');
        expect(loopbackHostFor('127.0.0.1')).toBe('127.0.0.1');

        expect(verifyShutdownToken('abc123', 'abc123')).toBe(true);
        expect(verifyShutdownToken('abc123', 'abc124')).toBe(false);
        expect(verifyShutdownToken('abc123', 'short')).toBe(false);
        expect(verifyShutdownToken('abc123', undefined)).toBe(false);
    });
});

describe('graceful server replacement', () => {
    it.skipIf(!openssl)('replaces and shuts down both HTTP and HTTPS listeners together', async () => {
        const dir = makeTempDir();
        const port = await freePort();
        let httpsPort = await freePort();
        while (httpsPort === port) httpsPort = await freePort();
        const certificates = generateLocalCertificates(join(dir, 'certs'), [], openssl);
        const tls = {
            HTTPS_PORT: String(httpsPort), HTTPS_CERT_FILE: certificates.certFile,
            HTTPS_KEY_FILE: certificates.keyFile, HTTPS_CA_FILE: certificates.caFile,
        };
        const status = () => new Promise<number>((resolve, reject) => {
            const request = httpsGet(`https://127.0.0.1:${httpsPort}/api/status`, { ca: readFileSync(certificates.caFile) }, response => {
                response.resume();
                response.on('end', () => resolve(response.statusCode!));
            });
            request.on('error', reject);
        });
        const first = startMain(dir, port, false, tls);
        await first.ready;
        expect(await status()).toBe(200);
        expect((await fetch(`http://127.0.0.1:${port}/local-https/certificate.cer`)).status).toBe(200);
        const second = startMain(dir, port, false, tls);
        const [exit] = await Promise.all([first.exited, second.ready]);
        expect(exit).toBe(0);
        expect(await status()).toBe(200);
        expect(await stopPreviousInstance(dir, { log: () => {} })).toBe(true);
        expect(await second.exited).toBe(0);
        await expect(status()).rejects.toThrow();
    }, 20_000);

    it('restarts repeatedly in the same launcher, reloads .env, and keeps saved characters', async () => {
        const dir = makeTempDir();
        const port = await freePort();
        const base = `http://127.0.0.1:${port}/api`;
        const writeEnv = (model: string) => writeFileSync(join(dir, '.env'),
            `LLM_PROVIDER=openai-compatible\nLLM_BASE_URL=http://127.0.0.1:9/v1\nLLM_MODEL=${model}\n`);
        writeEnv('before-restart');
        const running = startMain(dir, port, true, { LLM_PROVIDER: undefined, LLM_BASE_URL: undefined, LLM_MODEL: undefined });
        await running.ready;
        expect((await getJson<Status>(`${base}/status`)).dm.model).toBe('openai-compatible / before-restart');
        const created = await fetch(`${base}/characters`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Restart Hero', class: 'fighter' }),
        });
        expect(created.status).toBe(201);
        const { character } = await created.json() as CharacterResponse;

        for (const model of ['after-restart', 'second-restart']) {
            const previous = readInstance(dir)!;
            const control = await getJson<Control>(`${base}/server-control`);
            writeEnv(model);
            const response = await fetch(`${base}/server-control/restart`, {
                method: 'POST', headers: { 'x-restart-token': control.restartToken, Origin: `http://localhost:${port}` },
            });
            expect(response.status).toBe(202);
            expect(await response.json()).toEqual({ instanceId: control.instanceId });
            await expect.poll(async () => {
                try { return (await getJson<Status>(`${base}/status`)).dm.model; }
                catch { return null; }
            }, { timeout: 10_000 }).toBe(`openai-compatible / ${model}`);
            expect(readInstance(dir)?.pid).not.toBe(previous.pid);
            const current = await getJson<Control>(`${base}/server-control`);
            expect(current.instanceId).not.toBe(control.instanceId);
            expect(current.restartToken).not.toBe(control.restartToken);
            expect((await getJson<CharacterResponse>(`${base}/characters/${character.id}`)).character.name).toBe('Restart Hero');
            expect(running.child.exitCode).toBeNull();
        }

        // Ordinary shutdowns must stop the launcher too, without respawning.
        expect(await stopPreviousInstance(dir, { log: () => {} })).toBe(true);
        expect(await running.exited).toBe(0);
        expect(existsSync(pidFilePath(dir))).toBe(false);
    }, 30_000);

    it('surfaces startup failures after a restart without a respawn loop', async () => {
        const dir = makeTempDir();
        const port = await freePort();
        writeFileSync(join(dir, '.env'), 'TTS_PROVIDER=none\n');
        const running = startMain(dir, port, true, { TTS_PROVIDER: undefined });
        await running.ready;
        const control = await getJson<Control>(`http://127.0.0.1:${port}/api/server-control`);
        writeFileSync(join(dir, '.env'), 'TTS_PROVIDER=invalid-test-provider\n');
        expect((await fetch(`http://127.0.0.1:${port}/api/server-control/restart`, {
            method: 'POST', headers: { 'x-restart-token': control.restartToken },
        })).status).toBe(202);
        expect(await running.exited).toBe(1);
        expect(running.stderr()).toContain('Unknown TTS_PROVIDER');
        expect(existsSync(pidFilePath(dir))).toBe(false);
    }, 20_000);

    it('gracefully shuts down an existing server when a second instance starts on the same port', async () => {
        const dir = makeTempDir();
        const port = await freePort();

        const first = startMain(dir, port);
        await first.ready;

        const info1 = readInstance(dir);
        expect(info1?.pid).toBe(first.child.pid);
        expect(info1?.port).toBe(port);

        // Unauthorized shutdown attempts must be rejected and leave the server running.
        const bad = await fetch(`http://127.0.0.1:${port}${SHUTDOWN_PATH}`, {
            method: 'POST',
            headers: { [SHUTDOWN_HEADER]: 'wrong-token' },
        });
        expect(bad.status).toBe(403);
        expect((await fetch(`http://127.0.0.1:${port}/api/status`)).status).toBe(200);

        // Starting a second instance stops the first gracefully and takes over the port.
        const second = startMain(dir, port);
        const [firstExit] = await Promise.all([first.exited, second.ready]);
        expect(firstExit).toBe(0);
        expect(first.stdout()).toContain('replaced by a new instance');
        expect(second.stdout()).toContain('stopped previous instance');

        const info2 = readInstance(dir);
        expect(info2?.pid).toBe(second.child.pid);
        expect(info2?.pid).not.toBe(first.child.pid);
        expect((await fetch(`http://127.0.0.1:${port}/api/status`)).status).toBe(200);

        // Stopping the second instance via stopPreviousInstance shuts it down gracefully and clears the PID file.
        expect(await stopPreviousInstance(dir, { log: () => {} })).toBe(true);
        expect(await second.exited).toBe(0);
        expect(existsSync(pidFilePath(dir))).toBe(false);
    }, 20_000);
});
