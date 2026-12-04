/**
 * Image generation through a running ComfyUI server.
 *
 * Workflows are ComfyUI "API format" JSON (Workflow → Export (API)) with
 * placeholders. A string that is exactly "{{name}}" is replaced by the value
 * with its type (so "{{seed}}" becomes a number); "{{name}}" inside a longer
 * string is substituted as text. Placeholders: prompt, negative, seed, width,
 * height, checkpoint.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt, randomUUID } from 'node:crypto';

export interface ImageProgress {
    /** Human-readable backend status (e.g. "Loading flux2-klein-9b…", "Step 2/4", "Decoding image…"). */
    status: string;
    /** Optional 1-based current diffusion step. */
    step?: number;
    /** Optional total diffusion steps for the current image. */
    totalSteps?: number;
}

export interface ImageRequest {
    prompt: string;
    negative?: string;
    width: number;
    height: number;
    seed?: number;
    /** Optional reference image(s) (PNG/JPEG bytes) for image editing or img2img. */
    images?: Buffer[];
    /** Transformation strength (0–1) for img2img pipelines that use it. */
    strength?: number;
    /** Optional live status/step updates while this image is being prepared or painted. */
    onProgress?: (progress: ImageProgress) => void;
}

export interface ImageProvider {
    readonly name: string;
    /** True when this provider supports native reference-image editing. */
    readonly supportsEdit?: boolean;
    /** Generate one PNG (or edit when `req.images` is supplied). */
    generate(req: ImageRequest): Promise<Buffer>;
    /** Release GPU memory after a batch, if the backend supports it. */
    release?(): Promise<void>;
}

export interface ComfyCommand {
    cmd: string;
    args: string[];
    cwd: string;
    shell?: boolean;
}

export interface ComfyOptions {
    url: string;
    /** Path to an API-format workflow with placeholders. Defaults to the bundled SDXL workflow. */
    workflowPath?: string;
    /** Value for {{checkpoint}} in the default workflow. */
    checkpoint?: string;
    /** Free ComfyUI's VRAM after each batch. */
    freeAfter?: boolean;
    timeoutMs?: number;
    /** ComfyUI install folder for auto-starting when `url` isn't answering. */
    dir?: string;
    /** Custom shell command to auto-start ComfyUI (uses `dir` as cwd when both are set). */
    startCommand?: string;
    /** Override the command that starts ComfyUI; tests swap in a fake. */
    command?: (url: string) => ComfyCommand;
    /** Redirect ComfyUI stdout/stderr to a log file (also avoids Windows tqdm console errors). */
    logFile?: string;
    /** Give up on a launch that isn't answering after this long (default 3 min). */
    startupTimeoutMs?: number;
    log?: (line: string) => void;
}

export interface ComfyUiProvider extends ImageProvider {
    /** True when auto-start is configured (via `dir`, `startCommand`, or `command`). */
    readonly autoStart: boolean;
    /** Check ComfyUI and start it if configured. Resolves to 'running' (reused) or 'started' (launched by us). */
    ready(): Promise<'running' | 'started'>;
    /** Stop ComfyUI if this process started it. */
    close(): void;
}

export const DEFAULT_WORKFLOW_PATH = fileURLToPath(new URL('../../workflows/sdxl.json', import.meta.url));
const DEFAULT_NEGATIVE = 'blurry, lowres, deformed, extra limbs, extra fingers, bad anatomy, text, watermark, logo, signature';

function listenArgsFor(rawUrl: string): string[] {
    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
        const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
        return ['--listen', host, '--port', port];
    } catch {
        return [];
    }
}

function findVenvPython(dirs: string[]): string | null {
    const rels = [
        join('.venv', 'Scripts', 'python.exe'),
        join('venv', 'Scripts', 'python.exe'),
        join('env', 'Scripts', 'python.exe'),
        join('.venv', 'bin', 'python'),
        join('.venv', 'bin', 'python3'),
        join('venv', 'bin', 'python'),
        join('venv', 'bin', 'python3'),
        join('env', 'bin', 'python'),
        join('env', 'bin', 'python3'),
    ];
    for (const dir of dirs) {
        for (const rel of rels) {
            const candidate = join(dir, rel);
            if (existsSync(candidate)) return candidate;
        }
    }
    return null;
}

/**
 * Determine how to launch ComfyUI from `dir` and/or `startCommand`.
 * Returns null when auto-start is not configured.
 */
export function resolveComfyCommand(url: string, opts: { dir?: string; startCommand?: string }): ComfyCommand | null {
    const startCommand = opts.startCommand?.trim();
    const rawDir = opts.dir?.trim();

    if (startCommand) {
        const cwd = rawDir ? resolve(rawDir) : process.cwd();
        if (rawDir && !existsSync(cwd)) {
            throw new Error(`COMFYUI_DIR "${cwd}" does not exist. Check COMFYUI_DIR in .env.`);
        }
        return { cmd: startCommand, args: [], cwd, shell: true };
    }
    if (!rawDir) return null;

    const dir = resolve(rawDir);
    if (!existsSync(dir)) {
        throw new Error(`COMFYUI_DIR "${dir}" does not exist. Check COMFYUI_DIR in .env.`);
    }

    const listenArgs = listenArgsFor(url);

    // 1. Windows portable root: <dir>/python_embeded/python.exe + <dir>/ComfyUI/main.py
    const embeddedHere = join(dir, 'python_embeded', 'python.exe');
    const nestedMain = join(dir, 'ComfyUI', 'main.py');
    if (existsSync(embeddedHere) && existsSync(nestedMain)) {
        return {
            cmd: embeddedHere,
            args: ['-s', join('ComfyUI', 'main.py'), '--windows-standalone-build', ...listenArgs],
            cwd: dir,
        };
    }

    // 2. Inner ComfyUI/ folder inside a Windows portable root: <dir>/main.py + ../python_embeded/python.exe
    const directMain = join(dir, 'main.py');
    const parentDir = dirname(dir);
    const embeddedParent = join(parentDir, 'python_embeded', 'python.exe');
    if (existsSync(directMain) && existsSync(embeddedParent)) {
        return {
            cmd: embeddedParent,
            args: ['-s', join(basename(dir), 'main.py'), '--windows-standalone-build', ...listenArgs],
            cwd: parentDir,
        };
    }

    // 3. Standard install with <dir>/main.py (or <dir>/ComfyUI/main.py without embedded Python)
    const appDir = existsSync(directMain) ? dir : (existsSync(nestedMain) ? join(dir, 'ComfyUI') : null);
    if (appDir) {
        const venvPython = findVenvPython(appDir === dir ? [dir] : [appDir, dir]);
        const python = venvPython ?? (process.platform === 'win32' ? 'python' : 'python3');
        return {
            cmd: python,
            args: ['main.py', ...listenArgs],
            cwd: appDir,
        };
    }

    throw new Error(`Could not find ComfyUI's main.py in "${dir}". Point COMFYUI_DIR at your ComfyUI folder (or the portable root containing ComfyUI/main.py), or set COMFYUI_START_CMD.`);
}

interface ComfyProbe {
    device?: string;
    version?: string;
}

/** ComfyUI's status, 'other' if another server answers there, null if nothing is listening. */
async function probeComfy(url: string): Promise<ComfyProbe | 'other' | null> {
    try {
        const res = await fetch(`${url}/system_stats`, { signal: AbortSignal.timeout(2000) });
        const body = await res.json().catch(() => null) as {
            system?: { comfyui_version?: string };
            devices?: Array<{ name?: string; type?: string }>;
        } | null;
        if (res.ok && body && typeof body === 'object' && body.system && Array.isArray(body.devices)) {
            return {
                device: body.devices[0]?.name ?? body.devices[0]?.type,
                version: body.system.comfyui_version,
            };
        }
        return 'other';
    } catch (err) {
        return (err as Error).name === 'TimeoutError' ? 'other' : null;
    }
}

function readLogTail(logFile: string, fromOffset: number, maxLines = 12): string[] {
    try {
        const size = statSync(logFile).size;
        if (size <= fromOffset) return [];
        const start = Math.max(fromOffset, size - 65_536);
        const len = size - start;
        const buf = Buffer.alloc(len);
        const fd = openSync(logFile, 'r');
        try {
            readSync(fd, buf, 0, len, start);
        } finally {
            closeSync(fd);
        }
        return buf.toString('utf8').split(/\r?\n|\r/).map(l => l.trim()).filter(Boolean).slice(-maxLines);
    } catch {
        return [];
    }
}

function stopChild(proc: ChildProcess, usedShell: boolean): void {
    if (proc.exitCode !== null) return;
    const pid = proc.pid;
    if (pid && process.platform === 'win32' && usedShell) {
        try {
            spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
                stdio: 'ignore',
                windowsHide: true,
                timeout: 3000,
            });
            return;
        } catch { /* fall through */ }
    }
    if (pid && process.platform !== 'win32' && usedShell) {
        try {
            process.kill(-pid, 'SIGTERM');
            return;
        } catch { /* fall through */ }
    }
    try { proc.kill(); } catch { /* already gone */ }
}

class ComfyConnectionError extends Error {}

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

/** Replace {{placeholders}} throughout a workflow. */
export function fillWorkflow(workflow: Json, values: Record<string, string | number>): Json {
    if (typeof workflow === 'string') {
        const exact = /^\{\{(\w+)\}\}$/.exec(workflow);
        if (exact && exact[1] in values) return values[exact[1]];
        return workflow.replace(/\{\{(\w+)\}\}/g, (all, key: string) => (key in values ? String(values[key]) : all));
    }
    if (Array.isArray(workflow)) return workflow.map(v => fillWorkflow(v, values));
    if (workflow && typeof workflow === 'object') {
        return Object.fromEntries(Object.entries(workflow).map(([k, v]) => [k, fillWorkflow(v, values)]));
    }
    return workflow;
}

interface HistoryEntry {
    outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
    status?: { status_str?: string; completed?: boolean; messages?: unknown[] };
}

/** The useful part of a failed run: which node broke and why (the log starts with routine entries). */
export function describeComfyError(messages: unknown[] | undefined): string {
    for (const m of messages ?? []) {
        if (!Array.isArray(m) || m[0] !== 'execution_error' || !m[1] || typeof m[1] !== 'object') continue;
        const e = m[1] as { node_id?: string; node_type?: string; exception_type?: string; exception_message?: string; traceback?: unknown };
        const node = [e.node_type, e.node_id && `#${e.node_id}`].filter(Boolean).join(' ');
        const why = [e.exception_type, e.exception_message?.trim()].filter(Boolean).join(': ');
        const summary = `${node || 'a node'} raised ${why || 'an error'}`.slice(0, 500);
        const frames = Array.isArray(e.traceback) ? e.traceback.filter((f): f is string => typeof f === 'string') : [];
        const lastFrame = frames.at(-1)?.replace(/\\/g, '/') ?? '';
        // On Windows, a detached console can break tqdm's stderr writes before sampling starts.
        // Errno 22 alone is ambiguous; only offer this fix when the traceback ends in console I/O.
        if (e.exception_type === 'OSError' && e.exception_message?.includes('[Errno 22]')
            && frames.some(f => /[\\/]tqdm[\\/]/.test(f))
            && /\/app\/logger\.py/.test(lastFrame) && /in (?:write|flush)\b/.test(lastFrame)) {
            return `${summary}. ComfyUI could not write its console progress output. Restart ComfyUI with stdout and stderr redirected to log files, then retry`;
        }
        return summary;
    }
    return JSON.stringify(messages ?? []).slice(-300);
}

export function createComfyUi(opts: ComfyOptions): ComfyUiProvider {
    const url = opts.url.replace(/\/+$/, '');
    const workflowPath = opts.workflowPath ?? DEFAULT_WORKFLOW_PATH;
    const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
    const log = opts.log ?? (line => console.log(line));
    const autoStart = Boolean(opts.command || opts.startCommand?.trim() || opts.dir?.trim());

    let child: ChildProcess | null = null;
    let childUsedShell = false;
    let starting: Promise<'running' | 'started'> | null = null;
    let closed = false;

    function loadWorkflow(): Json {
        try {
            const parsed = JSON.parse(readFileSync(workflowPath, 'utf8'));
            // Accept either the bare node map or {"prompt": {...}} as some exports produce.
            return parsed.prompt && typeof parsed.prompt === 'object' ? parsed.prompt : parsed;
        } catch (err) {
            throw new Error(`Can't read ComfyUI workflow ${workflowPath}: ${(err as Error).message}`);
        }
    }

    async function comfy(path: string, init?: RequestInit): Promise<Response> {
        try {
            return await fetch(`${url}${path}`, init);
        } catch (err) {
            const hint = autoStart
                ? 'Check COMFYUI_URL, COMFYUI_DIR, or COMFYUI_START_CMD.'
                : 'Is it running? Check COMFYUI_URL, or set COMFYUI_DIR or COMFYUI_START_CMD to auto-start it.';
            throw new ComfyConnectionError(`Can't reach ComfyUI at ${url} (${(err as Error).message}). ${hint}`);
        }
    }

    async function launch(): Promise<'running' | 'started'> {
        if (closed) throw new Error('ComfyUI was closed while starting.');
        const existing = await probeComfy(url);
        if (existing === 'other') {
            throw new Error(`Another program is already answering at ${url}. Point COMFYUI_URL at a free port or stop the other program.`);
        }
        if (existing) {
            if (autoStart) {
                log(`[comfyui] using ComfyUI already running at ${url}${existing.device ? ` (${existing.device})` : ''}`);
            }
            return 'running';
        }
        if (!autoStart) {
            throw new Error(`Can't reach ComfyUI at ${url}. Is it running? Start it yourself, or set COMFYUI_DIR or COMFYUI_START_CMD in .env to auto-start it.`);
        }
        if (closed) throw new Error('ComfyUI was closed while starting.');

        const spec = opts.command ? opts.command(url) : resolveComfyCommand(url, opts);
        if (!spec) {
            throw new Error(`Can't reach ComfyUI at ${url}. Set COMFYUI_DIR or COMFYUI_START_CMD in .env to auto-start it.`);
        }

        const useShell = Boolean(spec.shell);
        const logFile = opts.logFile;
        let logFd: number | null = null;
        let logStartOffset = 0;

        if (logFile) {
            mkdirSync(dirname(logFile), { recursive: true });
            logStartOffset = existsSync(logFile) ? statSync(logFile).size : 0;
            logFd = openSync(logFile, 'a');
            writeSync(logFd, `\n--- AgenticDungeons starting ComfyUI (${new Date().toISOString()}) ---\n`);
        }

        log(`[comfyui] starting ComfyUI at ${url}${logFile ? ` (log: ${logFile})` : ''}`);

        let proc: ChildProcess;
        try {
            proc = spawn(spec.cmd, spec.args, {
                cwd: spec.cwd,
                shell: useShell,
                detached: process.platform !== 'win32' && useShell,
                stdio: logFd !== null ? ['ignore', logFd, logFd] : ['ignore', 'pipe', 'pipe'],
                env: { ...process.env, PYTHONUNBUFFERED: '1' },
                windowsHide: true,
            });
        } finally {
            if (logFd !== null) {
                try { closeSync(logFd); } catch { /* already closed */ }
            }
        }

        child = proc;
        childUsedShell = useShell;

        const tail: string[] = [];
        if (logFd === null) {
            const capture = (chunk: Buffer) => {
                for (const line of chunk.toString().split(/\r?\n|\r/)) {
                    if (!line.trim()) continue;
                    tail.push(line.trim());
                    if (tail.length > 12) tail.shift();
                }
            };
            proc.stdout?.on('data', capture);
            proc.stderr?.on('data', capture);
        }

        const formatTail = () => {
            const lines = logFile ? readLogTail(logFile, logStartOffset) : tail;
            const snippet = lines.length ? `:\n  ${lines.join('\n  ')}` : '';
            const logHint = logFile ? ` (see ${logFile})` : '';
            return `${logHint}${snippet}`;
        };

        const exited = new Promise<never>((_, reject) => {
            proc.once('error', err => reject((err as NodeJS.ErrnoException).code === 'ENOENT'
                ? new Error(`Could not run "${spec.cmd}". Check COMFYUI_DIR or COMFYUI_START_CMD in .env.`)
                : err));
            proc.once('exit', (code, signal) => reject(new Error(
                `ComfyUI exited (${signal ?? `code ${code}`}) before it was ready${formatTail()}`,
            )));
        });
        exited.catch(() => {});
        proc.once('exit', () => { if (child === proc) child = null; });

        const startupTimeoutMs = opts.startupTimeoutMs ?? 3 * 60_000;
        const deadline = Date.now() + startupTimeoutMs;
        while (Date.now() < deadline) {
            await Promise.race([exited, new Promise(r => setTimeout(r, 500))]);
            if (closed) {
                stopChild(proc, useShell);
                throw new Error('ComfyUI was closed while starting.');
            }
            const health = await probeComfy(url);
            if (health && health !== 'other') {
                log(`[comfyui] ready at ${url}${health.device ? ` (${health.device})` : ''}`);
                return 'started';
            }
        }
        stopChild(proc, useShell);
        throw new Error(`ComfyUI didn't answer at ${url} within ${Math.round(startupTimeoutMs / 1000)}s${formatTail()}.`);
    }

    function ensure(): Promise<'running' | 'started'> {
        if (!starting) {
            starting = launch().catch(err => {
                starting = null;
                throw err;
            });
        }
        return starting;
    }

    async function submitAndWait(req: ImageRequest): Promise<Buffer> {
        const workflow = fillWorkflow(loadWorkflow(), {
            prompt: req.prompt,
            negative: req.negative ?? DEFAULT_NEGATIVE,
            seed: req.seed ?? randomInt(0, 2 ** 48 - 1),
            width: req.width,
            height: req.height,
            checkpoint: opts.checkpoint ?? 'sd_xl_base_1.0.safetensors',
        });

        const submit = await comfy('/prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: workflow, client_id: randomUUID() }),
        });
        const submitted = await submit.json().catch(() => ({})) as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown };
        if (!submit.ok || !submitted.prompt_id) {
            const detail = submitted.error?.message ?? JSON.stringify(submitted.node_errors ?? submitted).slice(0, 300);
            throw new Error(`ComfyUI rejected the workflow: ${detail}. Check COMFYUI_WORKFLOW and that its models (e.g. COMFYUI_CHECKPOINT) are installed.`);
        }

        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 1000));
            const res = await comfy(`/history/${submitted.prompt_id}`);
            if (!res.ok) continue;
            const entry = (await res.json() as Record<string, HistoryEntry>)[submitted.prompt_id];
            if (!entry) continue;
            if (entry.status?.status_str === 'error') {
                throw new Error(`ComfyUI failed while generating: ${describeComfyError(entry.status.messages)}. See the ComfyUI console or log for the full traceback.`);
            }
            const image = Object.values(entry.outputs ?? {}).flatMap(o => o.images ?? [])[0];
            if (!image) {
                if (entry.status?.completed) throw new Error('ComfyUI finished but the workflow produced no image. Does it end in a SaveImage node?');
                continue;
            }
            const params = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
            const view = await comfy(`/view?${params}`);
            if (!view.ok) throw new Error(`ComfyUI /view failed: HTTP ${view.status}`);
            return Buffer.from(await view.arrayBuffer());
        }
        throw new Error(`ComfyUI didn't finish within ${Math.round(timeoutMs / 1000)}s.`);
    }

    return {
        name: `comfyui:${url}`,
        autoStart,

        ready: ensure,

        async generate(req) {
            if (!autoStart) return submitAndWait(req);
            await ensure();
            try {
                return await submitAndWait(req);
            } catch (err) {
                if (!(err instanceof ComfyConnectionError) || closed) throw err;
                log('[comfyui] lost connection to ComfyUI; restarting it');
                starting = null;
                await ensure();
                return submitAndWait(req);
            }
        },

        async release() {
            if (!opts.freeAfter) return;
            await comfy('/free', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ unload_models: true, free_memory: true }),
            }).catch(() => {});
        },

        close() {
            closed = true;
            if (!child) return;
            const proc = child;
            child = null;
            stopChild(proc, childUsedShell);
        },
    };
}
