import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createComfyUi, resolveComfyCommand, type ComfyOptions } from '../src/images/comfyui';
import { stopPreviousInstance } from '../src/instance';
import { loadSettings } from '../src/settings';

const FAKE = fileURLToPath(new URL('./fake-comfyui.mjs', import.meta.url));
const MAIN_TS = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');
const fakeCommand = (url: string) => ({
    cmd: process.execPath,
    args: [FAKE, new URL(url).port],
    cwd: process.cwd(),
});
const missingCommand = () => ({ cmd: 'no-such-comfy-cmd-for-agentic-dungeons', args: [], cwd: process.cwd() });

const cleanup: (() => void)[] = [];
const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-comfy-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
    while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = createNetServer().listen(0, '127.0.0.1', () => {
            const { port } = srv.address() as { port: number };
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function isUp(port: number): Promise<boolean> {
    try {
        return (await fetch(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
        return false;
    }
}

async function waitFor(check: () => Promise<boolean>, ms = 5000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error('timed out');
        await new Promise(r => setTimeout(r, 50));
    }
}

async function startExternal(port: number) {
    const proc = spawn(process.execPath, [FAKE, String(port)], { stdio: 'ignore', windowsHide: true });
    cleanup.push(() => { try { proc.kill(); } catch { /* gone */ } });
    await waitFor(() => isUp(port));
    return proc;
}

function make(opts: ComfyOptions) {
    const logs: string[] = [];
    const comfy = createComfyUi({ log: line => logs.push(line), startupTimeoutMs: 10_000, ...opts });
    cleanup.push(() => comfy.close());
    return { comfy, logs };
}

describe('ComfyUI settings & command resolution', () => {
    it('loads COMFYUI_DIR and COMFYUI_START_CMD from environment', () => {
        const s = loadSettings({
            COMFYUI_URL: 'http://127.0.0.1:8188/',
            COMFYUI_DIR: ' /opt/ComfyUI ',
            COMFYUI_START_CMD: ' comfy launch ',
        });
        expect(s.images).toMatchObject({
            provider: 'comfyui',
            url: 'http://127.0.0.1:8188',
            dir: '/opt/ComfyUI',
            startCommand: 'comfy launch',
        });
        expect(loadSettings({ COMFYUI_DIR: '/opt/ComfyUI' }).images).toEqual({ provider: 'none' });
    });

    it('returns null when neither dir nor startCommand is set', () => {
        expect(resolveComfyCommand('http://127.0.0.1:8188', {})).toBeNull();
    });

    it('detects Windows portable root and inner ComfyUI folder layouts', () => {
        const root = makeTempDir();
        mkdirSync(join(root, 'python_embeded'), { recursive: true });
        mkdirSync(join(root, 'ComfyUI'), { recursive: true });
        writeFileSync(join(root, 'python_embeded', 'python.exe'), '');
        writeFileSync(join(root, 'ComfyUI', 'main.py'), '');

        const fromRoot = resolveComfyCommand('http://localhost:8190', { dir: root });
        expect(fromRoot).toEqual({
            cmd: join(root, 'python_embeded', 'python.exe'),
            args: ['-s', join('ComfyUI', 'main.py'), '--windows-standalone-build', '--listen', '127.0.0.1', '--port', '8190'],
            cwd: root,
        });

        const fromInner = resolveComfyCommand('http://127.0.0.1:8188', { dir: join(root, 'ComfyUI') });
        expect(fromInner).toEqual({
            cmd: join(root, 'python_embeded', 'python.exe'),
            args: ['-s', join('ComfyUI', 'main.py'), '--windows-standalone-build', '--listen', '127.0.0.1', '--port', '8188'],
            cwd: root,
        });
    });

    it('detects a standard checkout with a venv or falls back to system python', () => {
        const withVenv = makeTempDir();
        mkdirSync(join(withVenv, '.venv', 'Scripts'), { recursive: true });
        writeFileSync(join(withVenv, '.venv', 'Scripts', 'python.exe'), '');
        writeFileSync(join(withVenv, 'main.py'), '');

        expect(resolveComfyCommand('http://127.0.0.1:8188', { dir: withVenv })).toEqual({
            cmd: join(withVenv, '.venv', 'Scripts', 'python.exe'),
            args: ['main.py', '--listen', '127.0.0.1', '--port', '8188'],
            cwd: withVenv,
        });

        const plain = makeTempDir();
        writeFileSync(join(plain, 'main.py'), '');
        expect(resolveComfyCommand('http://127.0.0.1:8188', { dir: plain })).toEqual({
            cmd: process.platform === 'win32' ? 'python' : 'python3',
            args: ['main.py', '--listen', '127.0.0.1', '--port', '8188'],
            cwd: plain,
        });
    });

    it('uses startCommand with optional dir as cwd and rejects missing dirs or main.py', () => {
        const dir = makeTempDir();
        expect(resolveComfyCommand('http://127.0.0.1:8188', { dir, startCommand: 'comfy launch' })).toEqual({
            cmd: 'comfy launch',
            args: [],
            cwd: dir,
            shell: true,
        });
        expect(() => resolveComfyCommand('http://127.0.0.1:8188', { dir })).toThrow(/main\.py.*COMFYUI_START_CMD/);
        expect(() => resolveComfyCommand('http://127.0.0.1:8188', { dir: join(dir, 'nope') })).toThrow(/does not exist/);
    });
});

describe('ComfyUI auto-start lifecycle', () => {
    it('starts ComfyUI, logs to file, paints a PNG, and stops it on close', async () => {
        const port = await freePort();
        const dir = makeTempDir();
        const logFile = join(dir, 'comfyui.log');
        const { comfy, logs } = make({ url: `http://127.0.0.1:${port}`, command: fakeCommand, logFile });

        expect(comfy.autoStart).toBe(true);
        expect(await comfy.ready()).toBe('started');
        expect(logs.join('\n')).toMatch(/ready at .*Fake GPU/);
        expect(existsSync(logFile)).toBe(true);
        expect(readFileSync(logFile, 'utf8')).toContain(`Fake ComfyUI listening on 127.0.0.1:${port}`);

        const png = await comfy.generate({ prompt: 'a lantern', width: 64, height: 64 });
        expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

        comfy.close();
        await waitFor(async () => !(await isUp(port)));
    });

    it('starts via COMFYUI_START_CMD shell command and stops the process tree on close', async () => {
        const port = await freePort();
        const startCommand = `"${process.execPath}" "${FAKE}" ${port}`;
        const { comfy } = make({ url: `http://127.0.0.1:${port}`, startCommand });

        expect(await comfy.ready()).toBe('started');
        expect(await isUp(port)).toBe(true);

        comfy.close();
        await waitFor(async () => !(await isUp(port)));
    });

    it('reuses a ComfyUI already running on the port and leaves it running on close', async () => {
        const port = await freePort();
        await startExternal(port);
        const { comfy, logs } = make({ url: `http://127.0.0.1:${port}`, command: missingCommand });

        expect(await comfy.ready()).toBe('running');
        expect(logs.join('\n')).toMatch(/already running/);

        comfy.close();
        expect(await isUp(port)).toBe(true);
    });

    it('restarts ComfyUI if the connection drops mid-session', async () => {
        const port = await freePort();
        const external = await startExternal(port);
        const { comfy, logs } = make({ url: `http://127.0.0.1:${port}`, command: fakeCommand });

        await comfy.generate({ prompt: 'one', width: 64, height: 64 });
        external.kill();
        await waitFor(async () => !(await isUp(port)));

        const second = await comfy.generate({ prompt: 'two', width: 64, height: 64 });
        expect(second.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        expect(logs.join('\n')).toMatch(/restarting/);
    });

    it('reports early startup exit with log output and allows retrying later', async () => {
        const port = await freePort();
        const dir = makeTempDir();
        const logFile = join(dir, 'comfyui.log');
        let attempt = 0;
        const { comfy } = make({
            url: `http://127.0.0.1:${port}`,
            logFile,
            command: url => {
                attempt += 1;
                if (attempt === 1) {
                    return { cmd: process.execPath, args: ['-e', 'console.error("CUDA out of memory"); process.exit(2)'], cwd: process.cwd() };
                }
                return fakeCommand(url);
            },
        });

        await expect(comfy.ready()).rejects.toThrow(/exited \(code 2\)[\s\S]*CUDA out of memory/);
        expect(await comfy.ready()).toBe('started');
    });

    it('reports when another program holds the port', async () => {
        const other = createServer((_req, res) => res.writeHead(404).end('nope'));
        const port = await new Promise<number>(r => other.listen(0, '127.0.0.1', () => r((other.address() as { port: number }).port)));
        cleanup.push(() => other.close());

        const { comfy } = make({ url: `http://127.0.0.1:${port}`, command: fakeCommand });
        await expect(comfy.ready()).rejects.toThrow(/Another program is already answering.*COMFYUI_URL/);
    });

    it('without auto-start configured, reports how to enable it when ComfyUI is offline', async () => {
        const port = await freePort();
        const { comfy } = make({ url: `http://127.0.0.1:${port}` });
        expect(comfy.autoStart).toBe(false);
        await expect(comfy.ready()).rejects.toThrow(/COMFYUI_DIR or COMFYUI_START_CMD/);

        await startExternal(port);
        expect(await comfy.ready()).toBe('running');
    });

    it('launches ComfyUI on server startup, warms the model, and stops it on server shutdown', async () => {
        const serverPort = await freePort();
        const comfyPort = await freePort();
        const dataDir = makeTempDir();
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            AGENTIC_DUNGEONS_DATA: dataDir,
            HOST: '127.0.0.1',
            PORT: String(serverPort),
            LLM_PROVIDER: '',
            LLM_MODEL: '',
            TTS_PROVIDER: 'none',
            COMFYUI_URL: `http://127.0.0.1:${comfyPort}`,
            COMFYUI_START_CMD: `"${process.execPath}" "${FAKE}" ${comfyPort}`,
            COMFYUI_DIR: '',
            COMFYUI_FREE_AFTER: 'false',
            HTTPS_PORT: '', HTTPS_CERT_FILE: '', HTTPS_KEY_FILE: '', HTTPS_CA_FILE: '',
        };

        const proc = spawn(process.execPath, ['--import', TSX_LOADER, MAIN_TS], {
            cwd: dataDir,
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        cleanup.push(() => { if (proc.exitCode === null) try { proc.kill('SIGKILL'); } catch { /* gone */ } });

        let out = '';
        let err = '';
        proc.stdout?.on('data', chunk => { out += chunk.toString(); });
        proc.stderr?.on('data', chunk => { err += chunk.toString(); });

        await waitFor(async () => out.includes('image model loaded and warm'), 15_000);
        expect(out).toContain('auto-start');
        expect(err).not.toContain('ComfyUI startup failed');
        expect(await isUp(comfyPort)).toBe(true);
        expect(existsSync(join(dataDir, 'comfyui.log'))).toBe(true);

        expect(await stopPreviousInstance(dataDir, { log: () => {} })).toBe(true);
        await waitFor(async () => !(await isUp(comfyPort)), 10_000);
    }, 30_000);
});
