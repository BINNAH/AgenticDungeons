/**
 * Single-instance handoff for the standalone server: records the running
 * server's PID, port, and a per-run shutdown token in `<dataDir>/server.pid`.
 *
 * When a new `npm start` / `npm run dev` launches against the same data folder,
 * it asks the previous server to shut down gracefully over loopback using that
 * token (works identically on Windows, macOS, and Linux, and cannot accidentally
 * kill an unrelated process if the OS reused an old PID).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SHUTDOWN_PATH = '/_internal/shutdown';
export const SHUTDOWN_HEADER = 'x-shutdown-token';

export interface InstanceInfo {
    pid: number;
    port: number;
    host: string;
    token: string;
}

export function pidFilePath(dataDir: string): string {
    return join(dataDir, 'server.pid');
}

export function createShutdownToken(): string {
    return randomBytes(24).toString('hex');
}

/** Loopback host to contact a server bound to `bindHost`. */
export function loopbackHostFor(bindHost: string): string {
    const h = bindHost.trim().toLowerCase();
    if (!h || h === '0.0.0.0' || h === 'localhost') return '127.0.0.1';
    if (h === '::' || h === '::1' || h === '[::1]') return '[::1]';
    return bindHost;
}

/** True when an incoming socket address is local loopback (IPv4 or IPv6). */
export function isLoopback(remoteAddress: string | undefined): boolean {
    if (!remoteAddress) return false;
    return remoteAddress === '127.0.0.1'
        || remoteAddress === '::1'
        || remoteAddress === '::ffff:127.0.0.1';
}

/** Constant-time check for the per-instance shutdown token. */
export function verifyShutdownToken(expected: string, received: string | undefined): boolean {
    if (!received) return false;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(received, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
}

export function isProcessAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

export function readInstance(dataDir: string): InstanceInfo | null {
    const file = pidFilePath(dataDir);
    if (!existsSync(file)) return null;
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<InstanceInfo>;
        if (typeof parsed.pid === 'number' && typeof parsed.port === 'number' && typeof parsed.token === 'string' && parsed.token) {
            return {
                pid: parsed.pid,
                port: parsed.port,
                host: typeof parsed.host === 'string' && parsed.host ? parsed.host : '127.0.0.1',
                token: parsed.token,
            };
        }
    } catch {
        // Corrupt or unreadable file — treat as stale.
    }
    return null;
}

export function writeInstance(dataDir: string, info: InstanceInfo): void {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(pidFilePath(dataDir), JSON.stringify(info), { mode: 0o600 });
}

/** Remove the PID file only if it still points to `pid` (never delete a newer server's file). */
export function clearInstance(dataDir: string, pid: number = process.pid): void {
    const current = readInstance(dataDir);
    if (current && current.pid !== pid) return;
    try {
        rmSync(pidFilePath(dataDir), { force: true });
    } catch { /* already gone */ }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!isProcessAlive(pid)) return true;
        await new Promise(r => setTimeout(r, 50));
    }
    return !isProcessAlive(pid);
}

export interface StopPreviousOptions {
    /** How long to wait for the old server to finish its graceful shutdown. Default 4000ms. */
    gracefulMs?: number;
    /** How long to wait for the HTTP shutdown request itself. Default 1500ms. */
    requestMs?: number;
    log?: (msg: string) => void;
}

/**
 * If a previous AgenticDungeons server for `dataDir` is still running, ask it
 * to shut down gracefully and wait for it to exit before returning.
 *
 * Returns true if a previous server was stopped, false if none was running.
 */
export async function stopPreviousInstance(dataDir: string, opts: StopPreviousOptions = {}): Promise<boolean> {
    const existing = readInstance(dataDir);
    if (!existing || existing.pid === process.pid) return false;

    const log = opts.log ?? (msg => console.log(msg));
    if (!isProcessAlive(existing.pid)) {
        clearInstance(dataDir, existing.pid);
        return false;
    }

    const requestMs = opts.requestMs ?? 1500;
    const gracefulMs = opts.gracefulMs ?? 4000;
    const url = `http://${existing.host}:${existing.port}${SHUTDOWN_PATH}`;

    let accepted = false;
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { [SHUTDOWN_HEADER]: existing.token },
            signal: AbortSignal.timeout(requestMs),
        });
        accepted = res.status === 202 || res.ok;
        if (!accepted) {
            // Something else is listening on that port (wrong token / another app): don't kill it.
            clearInstance(dataDir, existing.pid);
            return false;
        }
    } catch {
        // Port isn't reachable: the old server is gone (PID reused or crashed) — clean stale file without killing an unrelated process.
        clearInstance(dataDir, existing.pid);
        return false;
    }

    if (await waitForExit(existing.pid, gracefulMs)) {
        clearInstance(dataDir, existing.pid);
        log(`[server] stopped previous instance (PID ${existing.pid})`);
        return true;
    }

    // The previous server acknowledged shutdown with our token but stalled while closing: force-stop it.
    try {
        process.kill(existing.pid, 'SIGKILL');
    } catch { /* already exited */ }
    await waitForExit(existing.pid, 1500);
    clearInstance(dataDir, existing.pid);
    log(`[server] force-stopped unresponsive previous instance (PID ${existing.pid})`);
    return true;
}
