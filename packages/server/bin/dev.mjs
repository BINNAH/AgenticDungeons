/**
 * Development launcher (`npm start` / `npm run dev`):
 * - Runs the standalone server with Vite HMR middleware mounted directly on PORT (and HTTPS_PORT).
 * - Keeps backend restarts manual so code edits don't interrupt games or reload models.
 * - Supervises the child so the in-app "Restart server" button reloads code and `.env`.
 * - With --watch-backend, watches server/engine source, workflows, vite.config.ts, and .env
 *   for automatic restarts. Frontend edits always use Vite's instant HMR.
 */
import { fork } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = new URL('../src/main.ts', import.meta.url);
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const DEBOUNCE_MS = 200;
const watchBackend = process.argv.includes('--watch-backend');

let child = null;
let stopping = false;
let restartPending = false;
let shutdownRequested = false;
let forceKillTimer = null;
let debounceTimer = null;
let lastChanged = null;
const watchers = [];

function shouldIgnore(relPath) {
    const normalized = relPath.replace(/\\/g, '/');
    const parts = normalized.split('/');
    const base = parts[parts.length - 1] ?? '';
    if (parts.some(p => p.startsWith('.'))) return true;
    if (/(\.tmp|~|\.swp|\.swx|\.bak)$/i.test(base) || base === '4913') return true;
    if (/\.test\.[cm]?[jt]sx?$/i.test(base)) return true;
    return false;
}

function clearForceKill() {
    if (!forceKillTimer) return;
    clearTimeout(forceKillTimer);
    forceKillTimer = null;
}

function closeWatchers() {
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
    while (watchers.length) {
        try { watchers.pop().close(); } catch { /* already closed */ }
    }
}

function start() {
    if (stopping) return;
    shutdownRequested = false;
    child = fork(entry, [], {
        execArgv: ['--import', import.meta.resolve('tsx')],
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        windowsHide: true,
        // Never load .env in the launcher: every child reads the current file.
        env: {
            ...process.env,
            AGENTIC_DUNGEONS_SUPERVISED: '1',
            AGENTIC_DUNGEONS_DEV: '1',
            AGENTIC_DUNGEONS_WATCH_BACKEND: watchBackend ? '1' : '0',
        },
    });
    const current = child;
    current.on('message', message => {
        if (message?.type !== 'restart' || stopping) return;
        requestRestart('restart requested from the app');
    });
    current.on('error', err => {
        console.error(`[dev] Could not launch the server: ${err.message}`);
    });
    current.on('exit', (code, signal) => {
        if (child === current) child = null;
        clearForceKill();
        shutdownRequested = false;
        if (stopping) {
            closeWatchers();
            process.exitCode = code ?? (signal ? 1 : 0);
            return;
        }
        if (restartPending) {
            restartPending = false;
            start();
            return;
        }
        if (code === 0) {
            // Graceful stop (e.g. replaced by another instance): exit cleanly.
            closeWatchers();
            process.exitCode = 0;
            return;
        }
        if (watchBackend) {
            console.error(`[dev] Server stopped (${signal ?? `exit code ${code}`}). Waiting for file changes to restart...`);
        } else {
            console.error(`[dev] Server stopped (${signal ?? `exit code ${code}`}). Fix the error above, then run npm start again.`);
            process.exitCode = code ?? 1;
        }
    });
}

function requestRestart(reason) {
    if (stopping) return;
    if (!child) {
        restartPending = false;
        start();
        return;
    }
    restartPending = true;
    if (shutdownRequested) return;
    shutdownRequested = true;
    if (child.connected) {
        child.send({ type: 'shutdown', reason });
    } else {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
    }
    clearForceKill();
    const target = child;
    forceKillTimer = setTimeout(() => {
        try { target.kill('SIGKILL'); } catch { /* already gone */ }
    }, 4000);
    forceKillTimer.unref();
}

function scheduleFileRestart(label) {
    if (stopping) return;
    lastChanged = label;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
        debounceTimer = null;
        const file = lastChanged;
        lastChanged = null;
        console.log(`[dev] Changed ${file} — restarting server...`);
        requestRestart(`file changed: ${file}`);
    }, DEBOUNCE_MS);
}

function watchDir(dir) {
    if (!existsSync(dir)) return;
    try {
        const w = watch(dir, { recursive: true }, (_event, filename) => {
            if (!filename) return;
            const name = filename.toString();
            if (shouldIgnore(name)) return;
            const rel = relative(repoRoot, join(dir, name)).replace(/\\/g, '/');
            scheduleFileRestart(rel);
        });
        w.on('error', err => console.warn(`[dev] Watcher warning (${dir}): ${err.message}`));
        watchers.push(w);
    } catch (err) {
        console.warn(`[dev] Could not watch ${dir}: ${err.message}`);
    }
}

function watchSingleFile(filePath, label = basename(filePath)) {
    const dir = join(filePath, '..');
    const targetName = basename(filePath);
    if (!existsSync(dir)) return;
    try {
        const w = watch(dir, { recursive: false }, (_event, filename) => {
            if (!filename) return;
            if (filename.toString() === targetName) scheduleFileRestart(label);
        });
        w.on('error', err => console.warn(`[dev] Watcher warning (${label}): ${err.message}`));
        watchers.push(w);
    } catch (err) {
        console.warn(`[dev] Could not watch ${label}: ${err.message}`);
    }
}

function stop(signal) {
    if (stopping) return;
    stopping = true;
    restartPending = false;
    closeWatchers();
    if (!child) {
        process.exitCode = 0;
        return;
    }
    if (child.connected) {
        child.send({ type: 'shutdown', reason: signal });
    } else {
        try { child.kill(signal); } catch { /* already gone */ }
    }
    clearForceKill();
    const target = child;
    forceKillTimer = setTimeout(() => {
        try { target.kill('SIGKILL'); } catch { /* already gone */ }
    }, 4000);
    forceKillTimer.unref();
}

if (watchBackend) {
    watchDir(join(repoRoot, 'packages', 'server', 'src'));
    watchDir(join(repoRoot, 'packages', 'server', 'workflows'));
    watchDir(join(repoRoot, 'packages', 'engine', 'src'));
    watchSingleFile(join(repoRoot, 'packages', 'web', 'vite.config.ts'), 'packages/web/vite.config.ts');
    watchSingleFile(join(process.cwd(), '.env'), '.env');
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
start();
