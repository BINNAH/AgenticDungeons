/**
 * Local provider configuration API for the standalone server.
 * Safely reads, masks, tests, validates, and atomically updates `.env`
 * without breaking comments, unrelated variables, or server startup.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import express, { Router } from 'express';
import { bindingFromSettings, OPENAI_COMPATIBLE } from './llm';
import { isLocalControlRequest } from './server-control';
import { loadSettings, type ImageOffloadSetting, type LlmSettings } from './settings';
import { isKokoroAvailable } from './tts/kokoro';

const TEST_TIMEOUT_MS = 8_000;
const HEALTH_PROBE_TIMEOUT_MS = 2_000;

export const SECRET_ENV_KEYS = [
    'LLM_API_KEY',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
    'TTS_API_KEY',
] as const;

const PROVIDER_API_KEY_ENV: Record<string, string> = {
    anthropic: 'ANTHROPIC_API_KEY',
    openai: 'OPENAI_API_KEY',
    google: 'GEMINI_API_KEY',
    openrouter: 'OPENROUTER_API_KEY',
    groq: 'GROQ_API_KEY',
    xai: 'XAI_API_KEY',
    mistral: 'MISTRAL_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
};

export interface LlmProviderPreset {
    id: string;
    label: string;
    description: string;
    needsApiKey: boolean;
    needsBaseUrl?: boolean;
    defaultModel: string;
    exampleModels: string[];
    apiKeyEnv?: string;
}

export interface LocalServerPreset {
    id: string;
    label: string;
    baseUrl: string;
    hint: string;
}

export interface TtsProviderPreset {
    id: 'kokoro' | 'kokoro-gpu' | 'qwen3-tts' | 'openai-compatible' | 'none';
    label: string;
    description: string;
    defaultVoice?: string;
    defaultModel?: string;
    defaultBaseUrl?: string;
    defaultPort?: number;
}

export interface ImageProviderPreset {
    id: 'none' | 'local-gpu' | 'comfyui';
    label: string;
    description: string;
    defaultModel?: string;
    defaultPort?: number;
    defaultUrl?: string;
}

export interface ImageModelPreset {
    id: string;
    label: string;
    description: string;
}

export interface ProviderPresets {
    llmProviders: LlmProviderPreset[];
    localServers: LocalServerPreset[];
    ttsProviders: TtsProviderPreset[];
    imageProviders: ImageProviderPreset[];
    imageModels: ImageModelPreset[];
}

export interface PublicLlmConfig {
    provider: string;
    model: string;
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    contextWindow: number | null;
    reasoning: boolean;
    thinkingFormat: string;
}

export interface PublicTtsConfig {
    provider: 'kokoro' | 'kokoro-gpu' | 'qwen3-tts' | 'openai-compatible' | 'none';
    voice: string;
    model: string;
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    gpuPort: number | null;
}

export interface PublicImagesConfig {
    provider: 'none' | 'local-gpu' | 'comfyui';
    model: string;
    quant: string;
    offload: ImageOffloadSetting;
    freeAfter: boolean;
    comfyUrl: string;
    comfyDir: string;
    gpuPort: number | null;
    combatPictures: boolean;
    arenaBackgrounds: boolean;
    scenePictures: boolean;
}

export interface PublicProviderConfig {
    llm: PublicLlmConfig;
    llmProfiles: Record<string, PublicLlmConfig>;
    tts: PublicTtsConfig;
    images: PublicImagesConfig;
    presets: ProviderPresets;
}

export interface LlmConfigInput {
    provider?: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    keepApiKey?: boolean;
    clearApiKey?: boolean;
    contextWindow?: number | string | null;
    reasoning?: boolean;
    thinkingFormat?: string;
}

export interface TtsConfigInput {
    provider?: string;
    voice?: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    keepApiKey?: boolean;
    clearApiKey?: boolean;
    gpuPort?: number | string | null;
}

export interface ImagesConfigInput {
    provider?: string;
    model?: string;
    quant?: string;
    offload?: string;
    freeAfter?: boolean;
    comfyUrl?: string;
    comfyDir?: string;
    gpuPort?: number | string | null;
    combatPictures?: boolean;
    arenaBackgrounds?: boolean;
    scenePictures?: boolean;
}

export interface ProviderConfigUpdate {
    llm?: LlmConfigInput;
    tts?: TtsConfigInput;
    images?: ImagesConfigInput;
}

export interface ProviderTestResult {
    ok: boolean;
    message: string;
    models?: string[];
}

export const PROVIDER_PRESETS: ProviderPresets = {
    llmProviders: [
        {
            id: 'anthropic',
            label: 'Anthropic (Claude)',
            description: 'Claude models via the Anthropic API.',
            needsApiKey: true,
            defaultModel: 'claude-sonnet-4-6',
            exampleModels: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
            apiKeyEnv: 'ANTHROPIC_API_KEY',
        },
        {
            id: 'openai',
            label: 'OpenAI',
            description: 'GPT models via the OpenAI API.',
            needsApiKey: true,
            defaultModel: 'gpt-4.1',
            exampleModels: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini'],
            apiKeyEnv: 'OPENAI_API_KEY',
        },
        {
            id: 'google',
            label: 'Google (Gemini)',
            description: 'Gemini models via Google AI Studio.',
            needsApiKey: true,
            defaultModel: 'gemini-2.5-pro',
            exampleModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
            apiKeyEnv: 'GEMINI_API_KEY',
        },
        {
            id: 'openrouter',
            label: 'OpenRouter',
            description: 'Access hundreds of cloud models with one API key.',
            needsApiKey: true,
            defaultModel: 'anthropic/claude-sonnet-4-6',
            exampleModels: ['deepseek/deepseek-v4.1-flash', 'anthropic/claude-sonnet-4-6', 'google/gemini-2.5-pro', 'openai/gpt-4.1'],
            apiKeyEnv: 'OPENROUTER_API_KEY',
        },
        {
            id: OPENAI_COMPATIBLE,
            label: 'Local / OpenAI-compatible',
            description: 'Ollama, LM Studio, llama.cpp, vLLM, or any OpenAI-compatible endpoint.',
            needsApiKey: false,
            needsBaseUrl: true,
            defaultModel: '',
            exampleModels: [],
        },
    ],
    localServers: [
        { id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1', hint: 'Default Ollama OpenAI endpoint' },
        { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', hint: 'Default LM Studio local server' },
        { id: 'llamacpp', label: 'llama.cpp', baseUrl: 'http://localhost:8080/v1', hint: 'Default llama-server endpoint' },
    ],
    ttsProviders: [
        {
            id: 'kokoro',
            label: 'Built-in Kokoro (CPU)',
            description: 'Runs inside the server on CPU with no extra process (needs optional kokoro-js).',
            defaultVoice: 'af_heart',
        },
        {
            id: 'kokoro-gpu',
            label: 'Kokoro GPU (NVIDIA)',
            description: 'Fast PyTorch Kokoro server started automatically via uv on an NVIDIA GPU.',
            defaultVoice: 'af_heart',
            defaultPort: 3501,
        },
        {
            id: 'qwen3-tts',
            label: 'Qwen3-TTS (NVIDIA GPU)',
            description: 'Expressive GPU voices with natural acting directions via uv (~6 GB VRAM).',
            defaultVoice: 'Ryan',
            defaultModel: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
            defaultPort: 3502,
        },
        {
            id: 'openai-compatible',
            label: 'OpenAI-compatible TTS',
            description: 'Any /audio/speech server such as Kokoro-FastAPI or OpenAI.',
            defaultBaseUrl: 'http://localhost:8880/v1',
            defaultModel: 'kokoro',
            defaultVoice: 'af_heart',
        },
        {
            id: 'none',
            label: 'No voice',
            description: 'Turn off spoken narration and NPC dialogue.',
        },
    ],
    imageProviders: [
        {
            id: 'none',
            label: 'No pictures',
            description: 'Disable generated portraits, locations, and battle art.',
        },
        {
            id: 'local-gpu',
            label: 'Local GPU (Built-in)',
            description: 'Managed diffusers + SDNQ server via uv. No ComfyUI install required.',
            defaultModel: 'z-image-turbo',
            defaultPort: 3503,
        },
        {
            id: 'comfyui',
            label: 'ComfyUI',
            description: 'Connect to an external or auto-started ComfyUI server.',
            defaultUrl: 'http://127.0.0.1:8188',
        },
    ],
    imageModels: [
        { id: 'z-image-turbo', label: 'Z-Image Turbo (4-bit)', description: 'Default · Apache 2.0 · ~6 GB VRAM · 8 steps' },
        { id: 'z-image-turbo-int8', label: 'Z-Image Turbo (8-bit)', description: 'Higher fidelity · Apache 2.0 · ~10 GB VRAM · 8 steps' },
        { id: 'flux2-klein-4b', label: 'FLUX.2 [klein] 4B', description: 'Apache 2.0 · ~5 GB VRAM · 4 steps · supports editing' },
        { id: 'flux2-klein-9b', label: 'FLUX.2 [klein] 9B', description: '~11 GB VRAM · 4 steps · supports editing' },
    ],
};

// ── .env parsing & safe round-trip editing ────────────────────────────

const ENV_LINE_RE = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/;

function parseEnvValue(raw: string): string {
    const trimmedStart = raw.trimStart();
    if (!trimmedStart) return '';

    const first = trimmedStart[0];
    if (first === '"' || first === "'") {
        let out = '';
        for (let i = 1; i < trimmedStart.length; i++) {
            const ch = trimmedStart[i]!;
            if (first === '"' && ch === '\\' && i + 1 < trimmedStart.length) {
                const next = trimmedStart[++i]!;
                if (next === 'n') out += '\n';
                else if (next === 'r') out += '\r';
                else if (next === 't') out += '\t';
                else out += next;
                continue;
            }
            if (ch === first) {
                return out;
            }
            out += ch;
        }
        return out;
    }

    // Unquoted value: strip inline `# comment` when preceded by whitespace.
    let end = trimmedStart.length;
    for (let i = 0; i < trimmedStart.length; i++) {
        if (trimmedStart[i] === '#' && i > 0 && /\s/.test(trimmedStart[i - 1]!)) {
            end = i;
            break;
        }
    }
    return trimmedStart.slice(0, end).trimEnd();
}

/** Parse a `.env` file into key/value pairs without mutating `process.env`. */
export function parseEnvFile(content: string): Record<string, string> {
    const result: Record<string, string> = {};
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const match = ENV_LINE_RE.exec(line);
        if (!match) continue;
        const key = match[3]!;
        const rawValue = match[5] ?? '';
        result[key] = parseEnvValue(rawValue);
    }
    return result;
}

/** Format a `.env` value safely, quoting when spaces, `#`, quotes, or special characters appear. */
export function formatEnvValue(value: string): string {
    if (value === '') return '';
    if (/[\s#"'`\\$\n\r]/.test(value)) {
        const escaped = value
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\n/g, '\\n')
            .replace(/\r/g, '\\r');
        return `"${escaped}"`;
    }
    return value;
}

/**
 * Update `.env` content while preserving comments, blank lines, and unrelated keys.
 * Keys mapped to `null` are removed; existing keys are updated in-place; new keys are appended.
 */
export function updateEnvContent(existing: string, updates: Record<string, string | null>): string {
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const rawLines = existing === '' ? [] : existing.split(/\r?\n/);
    // Drop the trailing empty element created by splitting a newline-terminated file.
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
        rawLines.pop();
    }

    const handled = new Set<string>();
    const outLines: string[] = [];

    for (const line of rawLines) {
        const match = ENV_LINE_RE.exec(line);
        if (!match) {
            outLines.push(line);
            continue;
        }
        const [, indent, exportPrefix, key] = match;
        if (!(key! in updates)) {
            outLines.push(line);
            continue;
        }
        const nextValue = updates[key!];
        if (nextValue === null || handled.has(key!)) {
            // Remove keys set to null and drop duplicate occurrences of updated keys.
            handled.add(key!);
            continue;
        }
        handled.add(key!);
        outLines.push(`${indent ?? ''}${exportPrefix ?? ''}${key}=${formatEnvValue(nextValue)}`);
    }

    const appended: string[] = [];
    for (const [key, value] of Object.entries(updates)) {
        if (value === null || handled.has(key)) continue;
        appended.push(`${key}=${formatEnvValue(value)}`);
    }

    if (appended.length > 0) {
        if (outLines.length > 0 && outLines[outLines.length - 1]!.trim() !== '') {
            outLines.push('');
        }
        outLines.push(...appended);
    }

    return outLines.length === 0 ? '' : outLines.join(eol) + eol;
}

function writeFileAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    const tmpPath = join(dir, `.env.${process.pid}.${randomUUID()}.tmp`);
    try {
        writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmpPath, targetPath);
    } catch (err) {
        try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* ignore cleanup error */ }
        // Fallback when rename across filesystems or Windows locks fails.
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY') {
            writeFileSync(targetPath, content, { encoding: 'utf8', mode: 0o600 });
            return;
        }
        throw err;
    }
}

// ── Secret masking ────────────────────────────────────────────────────

/** Return a non-reversible masked preview of a secret, or `null` when empty. */
export function maskSecret(value: string | undefined): string | null {
    const trimmed = value?.trim();
    if (!trimmed) return null;
    if (trimmed.length <= 6) return '••••';
    if (trimmed.length <= 10) return `••••${trimmed.slice(-2)}`;
    if (/^[a-zA-Z]{2,4}-/.test(trimmed)) {
        return `${trimmed.slice(0, 3)}...${trimmed.slice(-4)}`;
    }
    return `••••${trimmed.slice(-4)}`;
}

function isMaskedPlaceholder(candidate: string, existingSecret: string | undefined): boolean {
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    if (trimmed.includes('••••')) return true;
    const preview = maskSecret(existingSecret);
    return preview !== null && trimmed === preview;
}

// ── Config reading & merging ──────────────────────────────────────────

function parseBool(value: string | undefined, fallback: boolean): boolean {
    if (value === undefined || value === '') return fallback;
    return /^(1|true|yes|on)$/i.test(value);
}

function parseIntOrNull(value: string | undefined): number | null {
    if (!value?.trim()) return null;
    const n = Number(value.trim());
    return Number.isInteger(n) && n > 0 ? n : null;
}

function providerApiKeyEnvName(provider: string): string | undefined {
    return PROVIDER_API_KEY_ENV[provider.trim().toLowerCase()];
}

function resolveLlmSecretFromEnv(env: Record<string, string | undefined>, provider: string): string | undefined {
    // The active override belongs only to its provider, never the next selection.
    const explicit = provider === env.LLM_PROVIDER?.trim() ? env.LLM_API_KEY?.trim() : undefined;
    if (explicit) return explicit;
    const saved = env[`${llmProfilePrefix(provider)}API_KEY`]?.trim();
    if (saved) return saved;
    const providerVar = providerApiKeyEnvName(provider);
    if (providerVar && env[providerVar]?.trim()) return env[providerVar]!.trim();
    return undefined;
}

const LLM_PROFILE_FIELDS = ['MODEL', 'BASE_URL', 'CONTEXT_WINDOW', 'MAX_TOKENS', 'REASONING', 'THINKING_FORMAT'] as const;

function llmProfilePrefix(provider: string): string {
    const id = provider.replace(/[^a-z0-9]/gi, c => `_${c.charCodeAt(0).toString(16)}_`).toUpperCase();
    return `LLM_PROFILE_${id}_`;
}

function llmProfileEnv(env: Record<string, string | undefined>, provider: string): Record<string, string | undefined> {
    if (provider === env.LLM_PROVIDER?.trim()) return env;
    const prefix = llmProfilePrefix(provider);
    return { LLM_PROVIDER: provider, ...Object.fromEntries(LLM_PROFILE_FIELDS.map(field => [`LLM_${field}`, env[`${prefix}${field}`]])) };
}

function saveLlmProfile(env: Record<string, string | undefined>, provider: string): Record<string, string> {
    if (!provider) return {};
    const prefix = llmProfilePrefix(provider);
    return {
        [`${prefix}PROVIDER`]: provider,
        ...Object.fromEntries(LLM_PROFILE_FIELDS.map(field => [`${prefix}${field}`, env[`LLM_${field}`] ?? ''])),
        [`${prefix}API_KEY`]: resolveLlmSecretFromEnv(env, provider) ?? '',
    };
}

function publicLlmProfile(env: Record<string, string | undefined>, provider: string): PublicLlmConfig {
    const profile = llmProfileEnv(env, provider);
    const secret = resolveLlmSecretFromEnv(env, provider);
    return {
        provider, model: profile.LLM_MODEL?.trim() ?? '', baseUrl: profile.LLM_BASE_URL?.trim() ?? '',
        hasApiKey: Boolean(secret), apiKeyPreview: maskSecret(secret),
        contextWindow: parseIntOrNull(profile.LLM_CONTEXT_WINDOW),
        reasoning: parseBool(profile.LLM_REASONING, false), thinkingFormat: profile.LLM_THINKING_FORMAT?.trim() ?? '',
    };
}

function mergeEnv(
    fileEnv: Record<string, string>,
    baseEnv: NodeJS.ProcessEnv,
    clearedKeys: ReadonlySet<string>,
): Record<string, string | undefined> {
    const merged: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        if (!clearedKeys.has(key)) merged[key] = value;
    }
    for (const [key, value] of Object.entries(fileEnv)) {
        merged[key] = value;
    }
    return merged;
}

function buildPublicConfig(env: Record<string, string | undefined>): PublicProviderConfig {
    const llmProvider = env.LLM_PROVIDER?.trim() ?? '';
    const providers = new Set([
        ...PROVIDER_PRESETS.llmProviders.map(p => p.id), llmProvider,
        ...Object.entries(env).filter(([key]) => /^LLM_PROFILE_.*_PROVIDER$/.test(key)).map(([, value]) => value ?? ''),
    ].filter(Boolean));

    const rawTtsProvider = (env.TTS_PROVIDER || 'kokoro').trim();
    const ttsProvider: PublicTtsConfig['provider'] =
        rawTtsProvider === 'kokoro' ||
        rawTtsProvider === 'kokoro-gpu' ||
        rawTtsProvider === 'qwen3-tts' ||
        rawTtsProvider === 'openai-compatible' ||
        rawTtsProvider === 'none'
            ? rawTtsProvider
            : 'kokoro';
    const ttsSecret = env.TTS_API_KEY?.trim() || undefined;

    const comfyUrl = env.COMFYUI_URL?.trim().replace(/\/+$/, '') ?? '';
    const rawImageProvider = env.IMAGE_PROVIDER?.trim().toLowerCase();
    const inferredImageProvider = rawImageProvider || (comfyUrl ? 'comfyui' : 'none');
    const imageProvider: PublicImagesConfig['provider'] =
        inferredImageProvider === 'local-gpu' || inferredImageProvider === 'comfyui' || inferredImageProvider === 'none'
            ? inferredImageProvider
            : 'none';
    const rawOffload = env.IMAGE_OFFLOAD?.trim().toLowerCase();
    const offload: ImageOffloadSetting =
        rawOffload === 'none' || rawOffload === 'model' || rawOffload === 'auto' ? rawOffload : 'auto';
    const freeAfter = imageProvider === 'comfyui'
        ? parseBool(env.COMFYUI_FREE_AFTER ?? env.IMAGE_FREE_AFTER, false)
        : parseBool(env.IMAGE_FREE_AFTER, false);

    return {
        llm: publicLlmProfile(env, llmProvider),
        llmProfiles: Object.fromEntries([...providers].map(provider => [provider, publicLlmProfile(env, provider)])),
        tts: {
            provider: ttsProvider,
            voice: env.TTS_VOICE?.trim() ?? '',
            model: env.TTS_MODEL?.trim() ?? '',
            baseUrl: env.TTS_BASE_URL?.trim() ?? '',
            hasApiKey: Boolean(ttsSecret),
            apiKeyPreview: maskSecret(ttsSecret),
            gpuPort: parseIntOrNull(env.TTS_GPU_PORT),
        },
        images: {
            provider: imageProvider,
            model: env.IMAGE_MODEL?.trim() ?? '',
            quant: env.IMAGE_QUANT?.trim() ?? '',
            offload,
            freeAfter,
            comfyUrl,
            comfyDir: env.COMFYUI_DIR?.trim() ?? '',
            gpuPort: parseIntOrNull(env.IMAGE_GPU_PORT),
            combatPictures: parseBool(env.COMBAT_PICTURES, true),
            arenaBackgrounds: parseBool(env.ARENA_BACKGROUNDS, true),
            scenePictures: parseBool(env.SCENE_PICTURES, true),
        },
        presets: PROVIDER_PRESETS,
    };
}

// ── Connectivity testing helpers ──────────────────────────────────────

function parseHttpUrl(raw: string, label: string): URL {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        throw new Error(`${label} must be a valid http:// or https:// URL.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error(`${label} must use http:// or https://.`);
    }
    return url;
}

function formatFetchError(err: unknown): string {
    if (err instanceof Error) {
        if (err.name === 'AbortError' || err.name === 'TimeoutError') {
            return 'Request timed out after 8s.';
        }
        const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
        if (cause?.code) return `${err.message} (${cause.code})`;
        if (cause?.message) return cause.message;
        return err.message;
    }
    return String(err);
}

async function fetchWithTimeout(
    fetchFn: typeof fetch,
    url: string,
    init: RequestInit = {},
    timeoutMs = TEST_TIMEOUT_MS,
): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetchFn(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function extractModelIds(payload: unknown): string[] {
    if (!payload || typeof payload !== 'object') return [];
    const record = payload as { data?: unknown; models?: unknown };
    const list = Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : [];
    const ids: string[] = [];
    for (const item of list) {
        if (typeof item === 'string' && item.trim()) {
            ids.push(item.trim());
        } else if (item && typeof item === 'object') {
            const obj = item as { id?: unknown; name?: unknown };
            const raw = typeof obj.id === 'string' ? obj.id : typeof obj.name === 'string' ? obj.name : '';
            if (raw.trim()) {
                // Google Gemini returns `models/gemini-2.5-pro`; trim the prefix for display.
                ids.push(raw.trim().replace(/^models\//, ''));
            }
        }
    }
    return [...new Set(ids)];
}

function defaultCheckUv(): Promise<string | null> {
    return new Promise(resolve => {
        execFile('uv', ['--version'], { timeout: 4_000, windowsHide: true }, (err, stdout) => {
            if (err) {
                resolve(null);
                return;
            }
            resolve(stdout.trim() || 'uv');
        });
    });
}

async function probeLocalHealth(
    fetchFn: typeof fetch,
    port: number,
    expectedService: string,
): Promise<{ status: 'match'; gpu?: string; device?: string } | { status: 'other' } | { status: 'none' }> {
    try {
        const res = await fetchWithTimeout(fetchFn, `http://127.0.0.1:${port}/health`, {}, HEALTH_PROBE_TIMEOUT_MS);
        const body = await res.json().catch(() => null) as { service?: string; gpu?: string; device?: string } | null;
        if (res.ok && body?.service === expectedService) {
            return { status: 'match', gpu: body.gpu, device: body.device };
        }
        return { status: 'other' };
    } catch (err) {
        if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
            return { status: 'other' };
        }
        return { status: 'none' };
    }
}

function resolveOptionalPositiveInt(value: number | string | null | undefined, label: string, max?: number): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(n) || n < 1 || (max !== undefined && n > max)) {
        throw new Error(max ? `${label} must be a whole number between 1 and ${max}.` : `${label} must be a positive whole number.`);
    }
    return n;
}

function resolveSecretInput(
    input: { apiKey?: string; keepApiKey?: boolean; clearApiKey?: boolean } | undefined,
    existingSecret: string | undefined,
): { action: 'keep' | 'set' | 'clear'; value?: string } {
    if (!input) return { action: 'keep', value: existingSecret };
    if (input.clearApiKey) return { action: 'clear', value: undefined };
    if (input.apiKey === undefined) return { action: 'keep', value: existingSecret };
    const trimmed = input.apiKey.trim();
    if (!trimmed) {
        // An empty string without explicit clearApiKey preserves the saved key if keepApiKey is true or omitted.
        return input.keepApiKey === false ? { action: 'clear', value: undefined } : { action: 'keep', value: existingSecret };
    }
    if (isMaskedPlaceholder(trimmed, existingSecret)) {
        return { action: 'keep', value: existingSecret };
    }
    return { action: 'set', value: trimmed };
}

async function testLlmConfig(
    input: LlmConfigInput,
    currentEnv: Record<string, string | undefined>,
    fetchFn: typeof fetch,
): Promise<ProviderTestResult> {
    const provider = input.provider?.trim() ?? '';
    const model = input.model?.trim() ?? '';
    const baseUrl = input.baseUrl?.trim().replace(/\/+$/, '') ?? '';

    if (!provider) {
        return { ok: false, message: 'Choose an LLM provider first.' };
    }

    const existingSecret = resolveLlmSecretFromEnv(currentEnv, provider);
    const resolvedSecret = resolveSecretInput(input, existingSecret);
    const apiKey = resolvedSecret.value;

    if (provider === OPENAI_COMPATIBLE) {
        if (!baseUrl) {
            return { ok: false, message: 'Enter a Base URL (for example http://localhost:11434/v1 for Ollama).' };
        }
        try {
            parseHttpUrl(baseUrl, 'Base URL');
        } catch (err) {
            return { ok: false, message: (err as Error).message };
        }

        if (model) {
            try {
                const contextWindow = resolveOptionalPositiveInt(input.contextWindow, 'Context window');
                const llmSettings: LlmSettings = {
                    provider,
                    model,
                    baseUrl,
                    apiKey,
                    contextWindow,
                    reasoning: input.reasoning,
                    thinkingFormat: (input.thinkingFormat?.trim() || undefined) as LlmSettings['thinkingFormat'],
                };
                bindingFromSettings(llmSettings);
            } catch (err) {
                return { ok: false, message: (err as Error).message };
            }
        }

        try {
            const headers: Record<string, string> = {};
            if (apiKey && apiKey !== 'none') headers.Authorization = `Bearer ${apiKey}`;
            const res = await fetchWithTimeout(fetchFn, `${baseUrl}/models`, { headers });
            if (res.status === 401 || res.status === 403) {
                return { ok: false, message: `Server rejected authentication (HTTP ${res.status}). Check your API key.` };
            }
            if (!res.ok) {
                return { ok: false, message: `Server answered HTTP ${res.status} at ${baseUrl}/models.` };
            }
            const body = await res.json().catch(() => null);
            const models = extractModelIds(body);
            if (!model) {
                return {
                    ok: true,
                    message: models.length > 0
                        ? `Connected! Found ${models.length} model${models.length === 1 ? '' : 's'}. Pick one below.`
                        : 'Connected to the server. Enter the model ID your server expects.',
                    models,
                };
            }
            if (models.length > 0 && !models.includes(model)) {
                return {
                    ok: true,
                    message: `Connected (${models.length} model${models.length === 1 ? '' : 's'} available). "${model}" wasn't in /models — double-check or pick one below.`,
                    models,
                };
            }
            return {
                ok: true,
                message: models.length > 0
                    ? `Connected! "${model}" is ready (${models.length} model${models.length === 1 ? '' : 's'} available).`
                    : `Connected to ${baseUrl} (${model}).`,
                models,
            };
        } catch (err) {
            return {
                ok: false,
                message: `Could not reach ${baseUrl}: ${formatFetchError(err)} Make sure your local server is running.`,
            };
        }
    }

    if (!model) {
        return { ok: false, message: 'Enter or select a model ID for this provider.' };
    }
    if (baseUrl) {
        try {
            parseHttpUrl(baseUrl, 'Base URL');
        } catch (err) {
            return { ok: false, message: (err as Error).message };
        }
    }

    try {
        const contextWindow = resolveOptionalPositiveInt(input.contextWindow, 'Context window');
        const llmSettings: LlmSettings = {
            provider,
            model,
            baseUrl: baseUrl || undefined,
            apiKey: apiKey ?? '',
            contextWindow,
            reasoning: input.reasoning,
            thinkingFormat: (input.thinkingFormat?.trim() || undefined) as LlmSettings['thinkingFormat'],
        };
        // Pass an explicit key check so process.env from outside mergedEnv cannot leak in.
        if (!apiKey) {
            const envHint = providerApiKeyEnvName(provider);
            return {
                ok: false,
                message: `No API key for ${provider}. Enter an API key${envHint ? ` (or set ${envHint})` : ''}.`,
            };
        }
        bindingFromSettings({ ...llmSettings, apiKey });
    } catch (err) {
        return { ok: false, message: (err as Error).message };
    }

    // Lightweight, zero-token endpoint check for supported cloud providers.
    try {
        let res: Response | null = null;
        if (provider === 'openai') {
            const root = baseUrl || 'https://api.openai.com/v1';
            res = await fetchWithTimeout(fetchFn, `${root}/models`, {
                headers: { Authorization: `Bearer ${apiKey}` },
            });
        } else if (provider === 'openrouter') {
            const root = baseUrl || 'https://openrouter.ai/api/v1';
            res = await fetchWithTimeout(fetchFn, `${root}/auth/key`, {
                headers: { Authorization: `Bearer ${apiKey}` },
            });
        } else if (provider === 'anthropic') {
            const root = baseUrl || 'https://api.anthropic.com';
            const modelsUrl = root.endsWith('/v1') ? `${root}/models` : `${root}/v1/models`;
            res = await fetchWithTimeout(fetchFn, modelsUrl, {
                headers: { 'x-api-key': apiKey!, 'anthropic-version': '2023-06-01' },
            });
        } else if (provider === 'google') {
            const root = baseUrl || 'https://generativelanguage.googleapis.com';
            const modelsUrl = root.includes('/v1') ? `${root}/models?pageSize=25` : `${root}/v1beta/models?pageSize=25`;
            res = await fetchWithTimeout(fetchFn, modelsUrl, {
                headers: { 'x-goog-api-key': apiKey! },
            });
        }

        if (!res) {
            return { ok: true, message: `Configuration valid for ${provider} / ${model}.` };
        }
        if (res.status === 401 || res.status === 403) {
            return { ok: false, message: `Authentication failed for ${provider} (HTTP ${res.status}). Check your API key.` };
        }
        if (!res.ok) {
            return { ok: false, message: `${provider} answered HTTP ${res.status}. Verify your API key and endpoint.` };
        }
        const body = await res.json().catch(() => null);
        let models = extractModelIds(body);
        if (provider === 'openrouter') {
            // /auth/key verifies the credential but doesn't contain the model catalog.
            try {
                const root = baseUrl || 'https://openrouter.ai/api/v1';
                const catalog = await fetchWithTimeout(fetchFn, `${root}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
                if (catalog.ok) models = extractModelIds(await catalog.json());
            } catch { /* A catalog outage shouldn't hide a successful authentication check. */ }
        }
        return {
            ok: true,
            message: `Connected to ${provider}! Ready to use ${model}.`,
            ...(models.length > 0 ? { models } : {}),
        };
    } catch (err) {
        return { ok: false, message: `Could not reach ${provider}: ${formatFetchError(err)}` };
    }
}

async function testTtsConfig(
    input: TtsConfigInput,
    currentEnv: Record<string, string | undefined>,
    fetchFn: typeof fetch,
    checkUv: () => Promise<string | null>,
    checkKokoro: () => Promise<boolean>,
): Promise<ProviderTestResult> {
    const provider = (input.provider?.trim() || 'kokoro');
    if (provider === 'none') {
        return { ok: true, message: 'Voice disabled.' };
    }
    if (provider === 'kokoro') {
        const available = await checkKokoro();
        return available
            ? { ok: true, message: 'Built-in Kokoro (CPU) is installed and ready.' }
            : { ok: false, message: 'kokoro-js is not installed. Run `npm install kokoro-js` in packages/server, or pick another voice provider.' };
    }
    if (provider === 'kokoro-gpu' || provider === 'qwen3-tts') {
        let port: number;
        try {
            port = resolveOptionalPositiveInt(input.gpuPort, 'TTS GPU port', 65535) ?? (provider === 'qwen3-tts' ? 3502 : 3501);
        } catch (err) {
            return { ok: false, message: (err as Error).message };
        }
        const service = provider === 'qwen3-tts' ? 'agentic-dungeons-qwen3-tts' : 'agentic-dungeons-kokoro';
        const health = await probeLocalHealth(fetchFn, port, service);
        if (health.status === 'match') {
            return {
                ok: true,
                message: `${provider} server is already running on port ${port}${health.gpu ? ` (${health.gpu})` : ''}.`,
            };
        }
        if (health.status === 'other') {
            return {
                ok: false,
                message: `Port ${port} is already taken by another program. Choose a different GPU port.`,
            };
        }
        const uvVersion = await checkUv();
        if (!uvVersion) {
            return {
                ok: false,
                message: `uv is not installed. Install uv (https://docs.astral.sh/uv/) for ${provider}, or switch to kokoro / none.`,
            };
        }
        return {
            ok: true,
            message: `${uvVersion} found. ${provider} will start on port ${port} after you save and restart.`,
        };
    }
    if (provider === 'openai-compatible') {
        const baseUrl = input.baseUrl?.trim().replace(/\/+$/, '') ?? '';
        if (!baseUrl) {
            return { ok: false, message: 'Enter a TTS Base URL (for example http://localhost:8880/v1).' };
        }
        try {
            parseHttpUrl(baseUrl, 'TTS Base URL');
        } catch (err) {
            return { ok: false, message: (err as Error).message };
        }
        const resolvedSecret = resolveSecretInput(input, currentEnv.TTS_API_KEY?.trim());
        const headers: Record<string, string> = {};
        if (resolvedSecret.value) headers.Authorization = `Bearer ${resolvedSecret.value}`;

        try {
            let res = await fetchWithTimeout(fetchFn, `${baseUrl}/models`, { headers });
            if (res.status === 404) {
                // Servers like Kokoro-FastAPI may expose /audio/voices instead of /models.
                res = await fetchWithTimeout(fetchFn, `${baseUrl}/audio/voices`, { headers });
            }
            if (res.status === 401 || res.status === 403) {
                return { ok: false, message: `TTS server rejected authentication (HTTP ${res.status}). Check TTS API key.` };
            }
            if (!res.ok) {
                return { ok: false, message: `TTS server answered HTTP ${res.status} at ${baseUrl}.` };
            }
            return { ok: true, message: `Connected to TTS server at ${baseUrl}.` };
        } catch (err) {
            return { ok: false, message: `Could not reach TTS server at ${baseUrl}: ${formatFetchError(err)}` };
        }
    }
    return {
        ok: false,
        message: `Unknown TTS provider "${provider}". Use kokoro, kokoro-gpu, qwen3-tts, openai-compatible, or none.`,
    };
}

async function testImagesConfig(
    input: ImagesConfigInput,
    fetchFn: typeof fetch,
    checkUv: () => Promise<string | null>,
): Promise<ProviderTestResult> {
    const provider = (input.provider?.trim().toLowerCase() || 'none');
    if (provider === 'none') {
        return { ok: true, message: 'Portraits disabled.' };
    }
    if (provider === 'local-gpu') {
        let port: number;
        try {
            port = resolveOptionalPositiveInt(input.gpuPort, 'Image GPU port', 65535) ?? 3503;
        } catch (err) {
            return { ok: false, message: (err as Error).message };
        }
        const health = await probeLocalHealth(fetchFn, port, 'agentic-dungeons-image-gpu');
        if (health.status === 'match') {
            return {
                ok: true,
                message: `Local GPU image server is running on port ${port}${health.gpu ? ` (${health.gpu})` : ''}.`,
            };
        }
        if (health.status === 'other') {
            return {
                ok: false,
                message: `Port ${port} is already taken by another program. Choose a different GPU port.`,
            };
        }
        const uvVersion = await checkUv();
        if (!uvVersion) {
            return {
                ok: false,
                message: 'uv is not installed. Install uv (https://docs.astral.sh/uv/) for Local GPU portraits, or choose ComfyUI / None.',
            };
        }
        return {
            ok: true,
            message: `${uvVersion} found. Local GPU image server will start on port ${port} after you save and restart.`,
        };
    }
    if (provider === 'comfyui') {
        const comfyUrl = input.comfyUrl?.trim().replace(/\/+$/, '') ?? '';
        if (!comfyUrl) {
            return { ok: false, message: 'Enter your ComfyUI URL (for example http://127.0.0.1:8188).' };
        }
        try {
            parseHttpUrl(comfyUrl, 'ComfyUI URL');
        } catch (err) {
            return { ok: false, message: (err as Error).message };
        }
        try {
            const res = await fetchWithTimeout(fetchFn, `${comfyUrl}/system_stats`);
            if (!res.ok) {
                return { ok: false, message: `ComfyUI answered HTTP ${res.status} at ${comfyUrl}/system_stats.` };
            }
            const body = await res.json().catch(() => null) as { devices?: { name?: string }[] } | null;
            const device = body?.devices?.[0]?.name;
            return {
                ok: true,
                message: `Connected to ComfyUI at ${comfyUrl}${device ? ` (${device})` : ''}.`,
            };
        } catch (err) {
            return { ok: false, message: `Could not reach ComfyUI at ${comfyUrl}: ${formatFetchError(err)}` };
        }
    }
    return {
        ok: false,
        message: `Unknown image provider "${provider}". Use local-gpu, comfyui, or none.`,
    };
}

// ── Building `.env` updates from PUT body ─────────────────────────────

function buildEnvUpdates(
    body: ProviderConfigUpdate,
    currentEnv: Record<string, string | undefined>,
    fileEnv: Record<string, string>,
): Record<string, string | null> {
    const updates: Record<string, string | null> = {};

    if (body.llm) {
        const llm = body.llm;
        const provider = llm.provider?.trim() ?? '';
        const previousProvider = currentEnv.LLM_PROVIDER?.trim() ?? '';
        const switching = provider !== previousProvider;
        Object.assign(updates, saveLlmProfile(currentEnv, previousProvider));
        const savedProfile = llmProfileEnv(currentEnv, provider);
        if (switching) {
            for (const field of LLM_PROFILE_FIELDS) updates[`LLM_${field}`] = savedProfile[`LLM_${field}`] || null;
        }
        const model = llm.model?.trim() ?? '';
        if ((provider && !model) || (!provider && model)) {
            throw new Error('Set both an LLM provider and model, or leave both empty.');
        }

        const baseUrl = llm.baseUrl?.trim().replace(/\/+$/, '') ?? '';
        if (baseUrl) parseHttpUrl(baseUrl, 'LLM Base URL');

        updates.LLM_PROVIDER = provider || null;
        updates.LLM_MODEL = model || null;
        updates.LLM_BASE_URL = baseUrl || null;

        const existingSecret = resolveLlmSecretFromEnv(currentEnv, provider || (currentEnv.LLM_PROVIDER?.trim() ?? ''));
        const secretAction = resolveSecretInput(llm, existingSecret);
        if (secretAction.action === 'set' && secretAction.value) {
            updates.LLM_API_KEY = secretAction.value;
        } else if (secretAction.action === 'keep' && switching) {
            updates.LLM_API_KEY = secretAction.value || null;
        } else if (secretAction.action === 'clear') {
            updates.LLM_API_KEY = null;
            const nextProviderVar = providerApiKeyEnvName(provider);
            if (nextProviderVar) updates[nextProviderVar] = null;
            updates[`${llmProfilePrefix(provider)}API_KEY`] = '';
        }

        if (llm.contextWindow !== undefined) {
            const cw = resolveOptionalPositiveInt(llm.contextWindow, 'Context window');
            updates.LLM_CONTEXT_WINDOW = cw ? String(cw) : null;
        }
        if (llm.reasoning !== undefined) {
            updates.LLM_REASONING = llm.reasoning ? 'true' : (fileEnv.LLM_REASONING !== undefined ? 'false' : null);
        }
        if (llm.thinkingFormat !== undefined) {
            const tf = llm.thinkingFormat.trim();
            updates.LLM_THINKING_FORMAT = tf || null;
        }
        const nextEnv = { ...currentEnv, ...Object.fromEntries(Object.entries(updates).map(([key, value]) => [key, value ?? undefined])) };
        Object.assign(updates, saveLlmProfile(nextEnv, provider));
    }

    if (body.tts) {
        const tts = body.tts;
        const provider = (tts.provider?.trim() || 'kokoro');
        updates.TTS_PROVIDER = provider;

        if (tts.voice !== undefined) updates.TTS_VOICE = tts.voice.trim() || null;
        if (tts.model !== undefined) updates.TTS_MODEL = tts.model.trim() || null;
        if (tts.baseUrl !== undefined) {
            const url = tts.baseUrl.trim().replace(/\/+$/, '');
            if (url) parseHttpUrl(url, 'TTS Base URL');
            updates.TTS_BASE_URL = url || null;
        }
        if (tts.gpuPort !== undefined) {
            const port = resolveOptionalPositiveInt(tts.gpuPort, 'TTS GPU port', 65535);
            updates.TTS_GPU_PORT = port ? String(port) : null;
        }

        const secretAction = resolveSecretInput(tts, currentEnv.TTS_API_KEY?.trim());
        if (secretAction.action === 'set' && secretAction.value) {
            updates.TTS_API_KEY = secretAction.value;
        } else if (secretAction.action === 'clear') {
            updates.TTS_API_KEY = null;
        }
    }

    if (body.images) {
        const img = body.images;
        const provider = (img.provider?.trim().toLowerCase() || 'none');
        updates.IMAGE_PROVIDER = provider;

        if (img.model !== undefined) updates.IMAGE_MODEL = img.model.trim() || null;
        if (img.quant !== undefined) updates.IMAGE_QUANT = img.quant.trim() || null;
        if (img.offload !== undefined) {
            const offload = img.offload.trim().toLowerCase();
            updates.IMAGE_OFFLOAD = offload && offload !== 'auto' ? offload : (fileEnv.IMAGE_OFFLOAD !== undefined ? 'auto' : null);
        }
        if (img.freeAfter !== undefined) {
            if (provider === 'comfyui') {
                updates.COMFYUI_FREE_AFTER = img.freeAfter ? 'true' : (fileEnv.COMFYUI_FREE_AFTER !== undefined ? 'false' : null);
            } else {
                updates.IMAGE_FREE_AFTER = img.freeAfter ? 'true' : (fileEnv.IMAGE_FREE_AFTER !== undefined ? 'false' : null);
            }
        }
        if (img.comfyUrl !== undefined) {
            const url = img.comfyUrl.trim().replace(/\/+$/, '');
            if (url) parseHttpUrl(url, 'ComfyUI URL');
            updates.COMFYUI_URL = url || null;
        }
        if (img.comfyDir !== undefined) updates.COMFYUI_DIR = img.comfyDir.trim() || null;
        if (img.gpuPort !== undefined) {
            const port = resolveOptionalPositiveInt(img.gpuPort, 'Image GPU port', 65535);
            updates.IMAGE_GPU_PORT = port ? String(port) : null;
        }
        if (img.combatPictures !== undefined) {
            updates.COMBAT_PICTURES = img.combatPictures ? (fileEnv.COMBAT_PICTURES !== undefined ? 'true' : null) : 'false';
        }
        if (img.arenaBackgrounds !== undefined) {
            updates.ARENA_BACKGROUNDS = img.arenaBackgrounds ? (fileEnv.ARENA_BACKGROUNDS !== undefined ? 'true' : null) : 'false';
        }
        if (img.scenePictures !== undefined) {
            updates.SCENE_PICTURES = img.scenePictures ? (fileEnv.SCENE_PICTURES !== undefined ? 'true' : null) : 'false';
        }
    }

    return updates;
}

// ── Express Router ────────────────────────────────────────────────────

export interface ProviderConfigRouterOptions {
    envPath: string;
    getEnv?: () => NodeJS.ProcessEnv;
    busy: () => boolean;
    /** Test overrides. */
    fetchFn?: typeof fetch;
    checkUv?: () => Promise<string | null>;
    checkKokoro?: () => Promise<boolean>;
}

export function createProviderConfigRouter(opts: ProviderConfigRouterOptions): Router {
    const router = Router();
    const getBaseEnv = opts.getEnv ?? (() => process.env);
    const fetchFn = opts.fetchFn ?? fetch;
    const checkUv = opts.checkUv ?? defaultCheckUv;
    const checkKokoro = opts.checkKokoro ?? isKokoroAvailable;
    // Keys removed by PUT during this process lifetime shouldn't fall back to stale process.env before restart.
    const clearedKeys = new Set<string>();

    function readRawEnvFile(): string {
        return existsSync(opts.envPath) ? readFileSync(opts.envPath, 'utf8') : '';
    }

    router.use((_req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        next();
    });
    router.use((req, res, next) => {
        if (!isLocalControlRequest(req)) {
            res.status(403).json({
                error: 'Open the app using localhost on the server computer, or its local IP address from a device on the same network, to configure providers.',
            });
            return;
        }
        next();
    });
    router.use(express.json({ limit: '256kb' }));

    router.get('/', (_req, res) => {
        try {
            const fileEnv = parseEnvFile(readRawEnvFile());
            const merged = mergeEnv(fileEnv, getBaseEnv(), clearedKeys);
            res.json(buildPublicConfig(merged));
        } catch (err) {
            res.status(500).json({ error: `Could not read provider configuration: ${(err as Error).message}` });
        }
    });

    router.post('/test', async (req, res) => {
        const body = req.body as { target?: string; config?: Record<string, unknown> } | undefined;
        const target = body?.target;
        const config = body?.config ?? {};
        if (target !== 'llm' && target !== 'tts' && target !== 'images') {
            res.status(400).json({ error: 'Test target must be "llm", "tts", or "images".' });
            return;
        }
        try {
            const fileEnv = parseEnvFile(readRawEnvFile());
            const currentEnv = mergeEnv(fileEnv, getBaseEnv(), clearedKeys);
            let result: ProviderTestResult;
            if (target === 'llm') {
                result = await testLlmConfig(config as LlmConfigInput, currentEnv, fetchFn);
            } else if (target === 'tts') {
                result = await testTtsConfig(config as TtsConfigInput, currentEnv, fetchFn, checkUv, checkKokoro);
            } else {
                result = await testImagesConfig(config as ImagesConfigInput, fetchFn, checkUv);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({ ok: false, message: (err as Error).message });
        }
    });

    router.put('/', (req, res) => {
        if (opts.busy()) {
            res.status(409).json({
                error: 'The DM is still taking a turn. Wait for it to finish, or stop it at the table, before saving provider settings.',
            });
            return;
        }
        const body = req.body as ProviderConfigUpdate | undefined;
        if (!body || typeof body !== 'object') {
            res.status(400).json({ error: 'Send a JSON body with llm, tts, or images settings.' });
            return;
        }

        try {
            const existingRaw = readRawEnvFile();
            const existingFileEnv = parseEnvFile(existingRaw);
            const currentEnv = mergeEnv(existingFileEnv, getBaseEnv(), clearedKeys);

            const updates = buildEnvUpdates(body, currentEnv, existingFileEnv);
            const nextRaw = updateEnvContent(existingRaw, updates);
            const nextFileEnv = parseEnvFile(nextRaw);

            // Validate against the merged env BEFORE touching disk so invalid settings can never brick startup.
            const candidateCleared = new Set(clearedKeys);
            for (const [k, v] of Object.entries(updates)) {
                if (v === null) candidateCleared.add(k);
                else candidateCleared.delete(k);
            }
            const candidateEnv = mergeEnv(nextFileEnv, getBaseEnv(), candidateCleared);
            const validated = loadSettings(candidateEnv);
            if (validated.llm) {
                const resolvedKey = resolveLlmSecretFromEnv(candidateEnv, validated.llm.provider);
                if (validated.llm.provider !== OPENAI_COMPATIBLE && !resolvedKey) {
                    const envHint = providerApiKeyEnvName(validated.llm.provider);
                    throw new Error(
                        `No API key for ${validated.llm.provider}. Enter an API key${envHint ? ` (or set ${envHint})` : ''}.`,
                    );
                }
                bindingFromSettings({ ...validated.llm, apiKey: resolvedKey });
            }

            writeFileAtomic(opts.envPath, nextRaw);
            for (const [k, v] of Object.entries(updates)) {
                if (v === null) clearedKeys.add(k);
                else clearedKeys.delete(k);
            }

            res.json({
                ok: true,
                saved: true,
                config: buildPublicConfig(candidateEnv),
            });
        } catch (err) {
            res.status(400).json({ error: (err as Error).message });
        }
    });

    return router;
}
