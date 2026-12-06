/** Optional standalone llama.cpp child. All model calls still use LlmBinding. */
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { streamSimple } from '@mariozechner/pi-ai';
import type { LlmBinding } from './llm';
import type { LlmSettings } from './settings';

const GUARDIAN = fileURLToPath(new URL('../bin/llama-child.mjs', import.meta.url));

export interface ManagedLlama {
    binding: LlmBinding;
    ready(): Promise<void>;
    close(): void;
}

export function createManagedLlama(
    settings: LlmSettings,
    binding: LlmBinding,
    dataDir: string,
    env: NodeJS.ProcessEnv = process.env,
    startupTimeoutMs = 180_000,
): ManagedLlama | null {
    // Switching to a cloud provider leaves the local model unloaded.
    if (settings.provider !== 'openai-compatible' || !env.LLAMA_SERVER_BIN?.trim()) return null;
    const binary = env.LLAMA_SERVER_BIN.trim();
    const modelPath = env.LLAMA_MODEL_PATH?.trim();
    if (!modelPath) throw new Error('Set LLAMA_MODEL_PATH to your GGUF file, or remove LLAMA_SERVER_BIN to use an external server.');
    const url = new URL(settings.baseUrl!);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/v1') {
        throw new Error('Managed llama.cpp needs a loopback LLM_BASE_URL such as http://127.0.0.1:8080/v1.');
    }
    let extra: string[] = [];
    if (env.LLAMA_SERVER_ARGS?.trim()) {
        const parsed: unknown = JSON.parse(env.LLAMA_SERVER_ARGS);
        if (!Array.isArray(parsed) || !parsed.every(value => typeof value === 'string')) {
            throw new Error('LLAMA_SERVER_ARGS must be a JSON array of argument strings.');
        }
        extra = parsed;
    }
    // Endpoint, model identity and context must agree with the game settings.
    const reserved = new Set(['-m', '--model', '-a', '--alias', '--host', '--port', '-c', '--ctx-size', '-np', '--parallel']);
    if (extra.some(arg => reserved.has(arg.split('=')[0]!))) {
        throw new Error('Set the model, URL and context with LLAMA_MODEL_PATH and LLM_* settings, not LLAMA_SERVER_ARGS.');
    }
    const baseUrl = url.href.replace(/\/$/, '');
    const logFile = join(dataDir, 'llama.log');
    let child: ChildProcess | null = null;
    let starting: Promise<void> | null = null;
    let closed = false;
    let failure: Error | null = null;

    async function probe(retry = 0): Promise<'ready' | 'loading' | 'absent'> {
        let response: Response;
        try {
            response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(2000) });
        } catch (error) {
            const code = (error as { cause?: { code?: string } }).cause?.code;
            if (code === 'ECONNREFUSED') return 'absent';
            // The preceding game instance may be closing its runtime during handoff.
            if ((code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') && retry < 4 && !closed) {
                await new Promise(resolve => setTimeout(resolve, 250));
                return probe(retry + 1);
            }
            throw new Error('Cannot reach local llama.cpp. Check LLM_BASE_URL and the process using its port.', { cause: error });
        }
        if (response.status === 503) return 'loading';
        const body = await response.json().catch(() => null) as { data?: { id?: string }[] } | null;
        if (!response.ok || !body?.data?.some(model => model.id === settings.model)) {
            throw new Error(`The server at LLM_BASE_URL is not serving ${settings.model}. Use a free port or matching LLM_MODEL.`);
        }
        return 'ready';
    }

    async function launch(): Promise<void> {
        const existing = await probe();
        if (closed) throw new Error('Local DM server is closed.');
        if (existing === 'ready') return;
        if (existing === 'absent' && !child) {
            mkdirSync(dataDir, { recursive: true });
            const logFd = openSync(logFile, 'a');
            failure = null;
            try {
                const args = [...extra,
                    '--model', modelPath!, '--alias', settings.model,
                    '--host', url.hostname === 'localhost' ? '127.0.0.1' : url.hostname.replace(/[\[\]]/g, ''),
                    '--port', url.port || '80', '--ctx-size', String(settings.contextWindow ?? 32768), '--parallel', '1',
                ];
                const proc = spawn(process.execPath, [GUARDIAN, binary, ...args], {
                    stdio: ['pipe', logFd, logFd], windowsHide: true,
                });
                child = proc;
                proc.stdin?.on('error', () => {});
                proc.once('error', error => { failure = error; if (child === proc) child = null; });
                proc.once('exit', code => {
                    failure = new Error(`llama.cpp exited (${code}). Check ${logFile}.`);
                    if (child === proc) child = null;
                });
            } finally { closeSync(logFd); }
            console.log(`[llama] Loading ${settings.model}; runtime log: ${logFile}`);
        }
        const deadline = Date.now() + startupTimeoutMs;
        while (Date.now() < deadline) {
            if (closed) throw new Error('Local DM server is closed.');
            if (failure) throw failure;
            if (await probe() === 'ready') return;
            await new Promise(resolve => setTimeout(resolve, 250));
        }
        // Only stop a process we own, never a server started elsewhere.
        child?.stdin?.end();
        throw new Error(`llama.cpp did not become ready. Check ${logFile} and the model's memory requirements.`);
    }

    function ready(): Promise<void> {
        if (closed) return Promise.reject(new Error('Local DM server is closed.'));
        if (!starting) starting = launch().finally(() => { starting = null; });
        return starting;
    }
    return {
        ready,
        binding: {
            ...binding,
            ensureReady: async () => { await ready(); return binding.getModel(); },
            streamFn: async (model, context, options) => {
                await ready();
                return (binding.streamFn ?? streamSimple)(model, context, options);
            },
        },
        close() { closed = true; child?.stdin?.end(); },
    };
}
