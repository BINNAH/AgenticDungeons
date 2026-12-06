/**
 * Typed client for the standalone server's local provider configuration API
 * (`/api/config`). Returns `null` when unavailable (embedded hosts or remote players).
 */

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

export interface LlmProviderConfig {
    provider: string;
    model: string;
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    contextWindow: number | null;
    reasoning: boolean;
    thinkingFormat: string;
}

export interface TtsProviderConfig {
    provider: 'kokoro' | 'kokoro-gpu' | 'qwen3-tts' | 'openai-compatible' | 'none';
    voice: string;
    model: string;
    baseUrl: string;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    gpuPort: number | null;
}

export interface ImageProviderConfig {
    provider: 'none' | 'local-gpu' | 'comfyui';
    model: string;
    quant: string;
    offload: 'auto' | 'none' | 'model';
    freeAfter: boolean;
    comfyUrl: string;
    comfyDir: string;
    gpuPort: number | null;
    combatPictures: boolean;
    arenaBackgrounds: boolean;
    scenePictures: boolean;
}

export interface ProviderConfigResponse {
    llm: LlmProviderConfig;
    llmProfiles?: Record<string, LlmProviderConfig>;
    tts: TtsProviderConfig;
    images: ImageProviderConfig;
    presets: ProviderPresets;
}

export interface LlmConfigUpdate {
    provider?: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    keepApiKey?: boolean;
    clearApiKey?: boolean;
    contextWindow?: number | null;
    reasoning?: boolean;
    thinkingFormat?: string;
}

export interface TtsConfigUpdate {
    provider?: TtsProviderConfig['provider'];
    voice?: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    keepApiKey?: boolean;
    clearApiKey?: boolean;
    gpuPort?: number | null;
}

export interface ImageConfigUpdate {
    provider?: ImageProviderConfig['provider'];
    model?: string;
    quant?: string;
    offload?: ImageProviderConfig['offload'];
    freeAfter?: boolean;
    comfyUrl?: string;
    comfyDir?: string;
    gpuPort?: number | null;
    combatPictures?: boolean;
    arenaBackgrounds?: boolean;
    scenePictures?: boolean;
}

export interface ProviderConfigUpdate {
    llm?: LlmConfigUpdate;
    tts?: TtsConfigUpdate;
    images?: ImageConfigUpdate;
}

export type ProviderTestTarget = 'llm' | 'tts' | 'images';

export type ProviderTestRequest =
    | { target: 'llm'; config: LlmConfigUpdate }
    | { target: 'tts'; config: TtsConfigUpdate }
    | { target: 'images'; config: ImageConfigUpdate };

export interface ProviderTestResult {
    ok: boolean;
    message: string;
    models?: string[];
}

export interface SaveProviderConfigResult {
    ok: true;
    saved: true;
    config: ProviderConfigResponse;
}

async function parseErrorMessage(response: Response): Promise<string> {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    return data?.error ?? `The server answered ${response.status}.`;
}

/** Fetch the current masked provider configuration, or `null` when unavailable/not local. */
export async function getProviderConfig(): Promise<ProviderConfigResponse | null> {
    let response: Response;
    try {
        response = await fetch('/api/config', {
            cache: 'no-store',
            signal: AbortSignal.timeout(4000),
        });
    } catch {
        return null;
    }
    if (response.status === 403 || response.status === 404) return null;
    if (!response.ok) throw new Error(await parseErrorMessage(response));
    return response.json() as Promise<ProviderConfigResponse>;
}

/** Run a fast connectivity / configuration check against `/api/config/test`. */
export async function testProviderConfig(payload: ProviderTestRequest): Promise<ProviderTestResult> {
    const response = await fetch('/api/config/test', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(await parseErrorMessage(response));
    return response.json() as Promise<ProviderTestResult>;
}

/** Validate and save updated provider settings to `.env`. */
export async function saveProviderConfig(payload: ProviderConfigUpdate): Promise<SaveProviderConfigResult> {
    const response = await fetch('/api/config', {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(await parseErrorMessage(response));
    return response.json() as Promise<SaveProviderConfigResult>;
}
