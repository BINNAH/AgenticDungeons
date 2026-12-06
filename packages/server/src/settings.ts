/**
 * Server settings, read from environment variables (and a .env file when
 * started via main.ts). Every feature except the DM's model is optional.
 */
import { resolve } from 'node:path';

export interface LlmSettings {
    /**
     * A pi-ai provider ("anthropic", "openai", "google", "openrouter", ...) or
     * "openai-compatible" for a local/self-hosted server (llama.cpp, Ollama,
     * LM Studio, vLLM, ...).
     */
    provider: string;
    /** Model id, e.g. "claude-opus-4-6" or whatever your local server calls it. */
    model: string;
    /** Required for openai-compatible, e.g. http://localhost:8080/v1. Overrides a provider's default URL otherwise. */
    baseUrl?: string;
    /** Falls back to the provider's usual env var (ANTHROPIC_API_KEY, OPENAI_API_KEY, ...). */
    apiKey?: string;
    contextWindow?: number;
    maxTokens?: number;
    /** Let reasoning models think before answering. Slower, sometimes smarter. */
    reasoning?: boolean;
    /** openai-compatible only: how the server takes thinking on/off ("qwen" for Qwen chat templates). */
    thinkingFormat?: 'openai' | 'openrouter' | 'deepseek' | 'zai' | 'qwen' | 'qwen-chat-template' | 'qwen4';
    /** OpenRouter upstream provider slugs to skip (for example, after malformed tool responses). */
    openRouterIgnoreProviders?: string[];
}

export type TtsSettings =
    | { provider: 'none' }
    /** Built-in Kokoro via kokoro-js (CPU, no extra server). */
    | { provider: 'kokoro'; voice?: string }
    /** Kokoro on an NVIDIA GPU: a Python server (packages/server/kokoro-gpu) started with uv. */
    | { provider: 'kokoro-gpu'; voice?: string; port: number }
    /** Qwen3-TTS on an NVIDIA GPU: expressive VoiceDesign/CustomVoice server (packages/server/qwen-tts-gpu) started with uv. */
    | { provider: 'qwen3-tts'; voice?: string; port: number; model?: string }
    /** Any OpenAI-style /audio/speech endpoint: Kokoro-FastAPI, OpenAI, ... */
    | { provider: 'openai-compatible'; baseUrl: string; apiKey?: string; model?: string; voice?: string; voices?: string[] };

export type SttSettings =
    | { provider: 'none' }
    | { provider: 'whisper-gpu'; port: number; model: string }
    | { provider: 'openai-compatible'; baseUrl: string; apiKey?: string; model: string };

export type ImageOffloadSetting = 'auto' | 'none' | 'model';

export type ImageSettings =
    | { provider: 'none' }
    /** Local GPU image generation & editing via packages/server/image-gpu (diffusers + SDNQ), started with uv. */
    | {
        provider: 'local-gpu';
        port: number;
        /** Preset (z-image-turbo, z-image-turbo-int8, flux2-klein-4b, flux2-klein-9b) or HF repo id. */
        model?: string;
        /** Quantization mode for unquantized HF repos (auto, 4bit, uint4, int8, fp8, none). */
        quant?: string;
        /** VRAM offload mode (auto, none, model). */
        offload?: ImageOffloadSetting;
        /** Free GPU VRAM after each batch via POST /free. */
        freeAfter?: boolean;
    }
    | {
        provider: 'comfyui';
        url: string;
        /** ComfyUI workflow in API format with {{prompt}}/{{seed}}/{{width}}/{{height}} placeholders. Defaults to a basic SDXL workflow. */
        workflowPath?: string;
        /** Checkpoint for the default workflow. */
        checkpoint?: string;
        /**
         * Ask ComfyUI to free VRAM after each batch (for a DM model on the same GPU).
         * Off by default: the image model stays loaded, so pictures come fast.
         */
        freeAfter?: boolean;
        /** Optional ComfyUI install folder for auto-starting when COMFYUI_URL isn't running. */
        dir?: string;
        /** Optional shell command to auto-start ComfyUI when COMFYUI_URL isn't running. */
        startCommand?: string;
    };

export interface HttpsSettings {
    port: number;
    certFile: string;
    keyFile: string;
    /** Optional public local CA certificate offered to phones for installation. */
    caFile?: string;
}

export interface ServerSettings {
    dataDir: string;
    host: string;
    port: number;
    /** Additional HTTPS listener; the existing HTTP address stays available. */
    https: HttpsSettings | null;
    llm: LlmSettings | null;
    tts: TtsSettings;
    stt: SttSettings;
    images: ImageSettings;
    /** Generate combat illustrations when an image provider is configured. */
    combatPictures: boolean;
    /** Empty, location-aware arena backgrounds. */
    arenaBackgrounds: boolean;
    /** Let the DM paint custom scene illustrations when an image provider is configured. */
    scenePictures: boolean;
    /** Extra folders of campaign JSON files. */
    campaignDirs: string[];
}

function num(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
}

function bool(value: string | undefined): boolean | undefined {
    if (value === undefined || value === '') return undefined;
    return /^(1|true|yes|on)$/i.test(value);
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): ServerSettings {
    const port = num(env.PORT) ?? 3500;
    let https: HttpsSettings | null = null;
    if (env.HTTPS_CERT_FILE || env.HTTPS_KEY_FILE || env.HTTPS_PORT || env.HTTPS_CA_FILE) {
        if (!env.HTTPS_CERT_FILE?.trim() || !env.HTTPS_KEY_FILE?.trim()) {
            throw new Error('HTTPS needs both HTTPS_CERT_FILE and HTTPS_KEY_FILE. Run npm run https:setup -- <your LAN IP>, or set both paths in .env.');
        }
        const httpsPort = env.HTTPS_PORT ? Number(env.HTTPS_PORT) : 3443;
        if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535 || httpsPort === port) {
            throw new Error('HTTPS_PORT must be a port from 1 to 65535, different from PORT (HTTP).');
        }
        https = {
            port: httpsPort,
            certFile: resolve(env.HTTPS_CERT_FILE.trim()),
            keyFile: resolve(env.HTTPS_KEY_FILE.trim()),
            caFile: env.HTTPS_CA_FILE?.trim() ? resolve(env.HTTPS_CA_FILE.trim()) : undefined,
        };
    }
    const llm: LlmSettings | null = env.LLM_PROVIDER && env.LLM_MODEL
        ? {
            provider: env.LLM_PROVIDER.trim(),
            model: env.LLM_MODEL.trim(),
            baseUrl: env.LLM_BASE_URL?.trim() || undefined,
            apiKey: env.LLM_API_KEY?.trim() || undefined,
            contextWindow: num(env.LLM_CONTEXT_WINDOW),
            maxTokens: num(env.LLM_MAX_TOKENS),
            reasoning: bool(env.LLM_REASONING),
            thinkingFormat: (env.LLM_THINKING_FORMAT?.trim() || undefined) as LlmSettings['thinkingFormat'],
            openRouterIgnoreProviders: env.OPENROUTER_IGNORE_PROVIDERS?.split(',').map(p => p.trim()).filter(Boolean),
        }
        : null;

    let tts: TtsSettings;
    const ttsProvider = (env.TTS_PROVIDER || 'kokoro').trim();
    if (ttsProvider === 'none') {
        tts = { provider: 'none' };
    } else if (ttsProvider === 'openai-compatible') {
        if (!env.TTS_BASE_URL) throw new Error('TTS_PROVIDER=openai-compatible needs TTS_BASE_URL (e.g. http://localhost:8880/v1)');
        tts = {
            provider: 'openai-compatible',
            baseUrl: env.TTS_BASE_URL.trim(),
            apiKey: env.TTS_API_KEY?.trim() || undefined,
            model: env.TTS_MODEL?.trim() || undefined,
            voice: env.TTS_VOICE?.trim() || undefined,
            voices: env.TTS_VOICES ? env.TTS_VOICES.split(',').map(v => v.trim()).filter(Boolean) : undefined,
        };
    } else if (ttsProvider === 'kokoro') {
        tts = { provider: 'kokoro', voice: env.TTS_VOICE?.trim() || undefined };
    } else if (ttsProvider === 'kokoro-gpu') {
        tts = { provider: 'kokoro-gpu', voice: env.TTS_VOICE?.trim() || undefined, port: num(env.TTS_GPU_PORT) ?? 3501 };
    } else if (ttsProvider === 'qwen3-tts') {
        tts = {
            provider: 'qwen3-tts',
            voice: env.TTS_VOICE?.trim() || undefined,
            port: num(env.TTS_GPU_PORT) ?? 3502,
            model: env.TTS_MODEL?.trim() || undefined,
        };
    } else {
        throw new Error(`Unknown TTS_PROVIDER "${ttsProvider}". Use kokoro, kokoro-gpu, qwen3-tts, openai-compatible, or none.`);
    }

    const sttProvider = env.STT_PROVIDER?.trim() || 'none';
    let stt: SttSettings;
    if (sttProvider === 'none') stt = { provider: 'none' };
    else if (sttProvider === 'whisper-gpu') {
        const sttPort = env.STT_GPU_PORT ? Number(env.STT_GPU_PORT) : 3504;
        if (!Number.isInteger(sttPort) || sttPort < 1 || sttPort > 65535) throw new Error('STT_GPU_PORT must be a port from 1 to 65535.');
        stt = { provider: 'whisper-gpu', port: sttPort, model: env.STT_MODEL?.trim() || 'distil-large-v3' };
    } else if (sttProvider === 'openai-compatible') {
        const baseUrl = env.STT_BASE_URL?.trim();
        if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error('STT_PROVIDER=openai-compatible needs STT_BASE_URL (e.g. http://localhost:3504/v1).');
        stt = { provider: 'openai-compatible', baseUrl, model: env.STT_MODEL?.trim() || 'whisper-1', apiKey: env.STT_API_KEY?.trim() || undefined };
    } else throw new Error(`Unknown STT_PROVIDER "${sttProvider}". Use none, whisper-gpu, or openai-compatible.`);

    const comfyUrl = env.COMFYUI_URL?.trim().replace(/\/+$/, '');
    const rawImageProvider = env.IMAGE_PROVIDER?.trim().toLowerCase();
    const imageProvider = rawImageProvider || (comfyUrl ? 'comfyui' : 'none');
    let images: ImageSettings;
    if (imageProvider === 'none') {
        images = { provider: 'none' };
    } else if (imageProvider === 'local-gpu') {
        const rawOffload = env.IMAGE_OFFLOAD?.trim().toLowerCase();
        const offload: ImageOffloadSetting = rawOffload === 'none' || rawOffload === 'model' || rawOffload === 'auto'
            ? rawOffload
            : (rawOffload ? (() => { throw new Error(`Unknown IMAGE_OFFLOAD "${env.IMAGE_OFFLOAD}". Use auto, none, or model.`); })() : 'auto');
        images = {
            provider: 'local-gpu',
            port: num(env.IMAGE_GPU_PORT) ?? 3503,
            model: env.IMAGE_MODEL?.trim() || undefined,
            quant: env.IMAGE_QUANT?.trim() || undefined,
            offload,
            freeAfter: bool(env.IMAGE_FREE_AFTER) ?? false,
        };
    } else if (imageProvider === 'comfyui') {
        if (!comfyUrl) throw new Error('IMAGE_PROVIDER=comfyui requires COMFYUI_URL.');
        images = {
            provider: 'comfyui',
            url: comfyUrl,
            workflowPath: env.COMFYUI_WORKFLOW?.trim() || undefined,
            checkpoint: env.COMFYUI_CHECKPOINT?.trim() || undefined,
            freeAfter: bool(env.COMFYUI_FREE_AFTER) ?? bool(env.IMAGE_FREE_AFTER) ?? false,
            dir: env.COMFYUI_DIR?.trim() || undefined,
            startCommand: env.COMFYUI_START_CMD?.trim() || undefined,
        };
    } else {
        throw new Error(`Unknown IMAGE_PROVIDER "${imageProvider}". Use local-gpu, comfyui, or none.`);
    }

    return {
        dataDir: resolve(env.AGENTIC_DUNGEONS_DATA || 'data'),
        host: env.HOST || '0.0.0.0',
        port,
        https,
        llm,
        tts,
        stt,
        images,
        combatPictures: bool(env.COMBAT_PICTURES) ?? true,
        arenaBackgrounds: bool(env.ARENA_BACKGROUNDS) ?? true,
        scenePictures: bool(env.SCENE_PICTURES) ?? true,
        campaignDirs: env.CAMPAIGN_DIRS ? env.CAMPAIGN_DIRS.split(/[;,]/).map(d => d.trim()).filter(Boolean) : [],
    };
}
