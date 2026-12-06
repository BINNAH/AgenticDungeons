/**
 * The DM's model.
 *
 * Standalone, the model comes from settings: a cloud provider with an API key,
 * or any OpenAI-compatible server. A host app can instead
 * pass its own LlmBinding, e.g. to share a model it manages and to reload it
 * after another app borrowed the GPU.
 */
import {
    completeSimple, getEnvApiKey, getModels, getProviders, streamSimple,
    type Api, type AssistantMessage, type Context, type KnownProvider, type Model, type OpenAICompletionsCompat, type SimpleStreamOptions,
} from '@mariozechner/pi-ai';
import type { StreamFn } from '@mariozechner/pi-agent-core';
import type { LlmSettings } from './settings';
import { splitThinking } from './thinking';

export interface LlmBinding {
    /** The model to use right now. */
    getModel(): Model<Api>;
    /** Called before every DM turn; resolve once the model is ready (e.g. after reloading a local server). */
    ensureReady?(): Promise<Model<Api>>;
    /** API key for a provider. Defaults to none (local servers). */
    getApiKey?(provider: string): string | undefined | Promise<string | undefined>;
    /** Replace the network call entirely (proxies, tests). */
    streamFn?: StreamFn;
}

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export const OPENAI_COMPATIBLE = 'openai-compatible';

function isKnownProvider(p: string): p is KnownProvider {
    return (getProviders() as string[]).includes(p);
}

/** Build a pi-ai Model from settings. Throws with a fix-it message when the settings can't work. */
export function resolveModel(s: LlmSettings): Model<Api> {
    if (s.provider === OPENAI_COMPATIBLE) {
        if (!s.baseUrl) throw new Error('LLM_PROVIDER=openai-compatible needs LLM_BASE_URL, e.g. http://localhost:8080/v1');
        const model: Model<'openai-completions'> = {
            id: s.model,
            name: s.model,
            api: 'openai-completions',
            provider: OPENAI_COMPATIBLE,
            baseUrl: s.baseUrl.replace(/\/+$/, ''),
            reasoning: s.reasoning ?? false,
            input: ['text'],
            cost: ZERO_COST,
            contextWindow: s.contextWindow ?? 32768,
            maxTokens: s.maxTokens ?? 4096,
            // Conservative defaults that llama.cpp, Ollama, LM Studio, and vLLM all accept.
            compat: {
                supportsStore: false,
                supportsDeveloperRole: false,
                supportsReasoningEffort: false,
                maxTokensField: 'max_tokens',
                supportsStrictMode: false,
                ...(s.thinkingFormat && s.thinkingFormat !== 'qwen4' ? { thinkingFormat: s.thinkingFormat } : {}),
            },
        };
        return model;
    }

    if (!isKnownProvider(s.provider)) {
        throw new Error(`Unknown LLM_PROVIDER "${s.provider}". Use ${OPENAI_COMPATIBLE} or one of: ${getProviders().join(', ')}`);
    }

    const catalog = getModels(s.provider) as Model<Api>[];
    if (catalog.length === 0) throw new Error(`No models known for provider "${s.provider}".`);

    // Models newer than the catalog still work: borrow the provider's API
    // settings from a catalog entry and swap in the requested id.
    const known = catalog.find(m => m.id === s.model);
    const base = known ?? { ...catalog[0], id: s.model, name: s.model };
    const resolved: Model<Api> = {
        ...base,
        ...(s.baseUrl ? { baseUrl: s.baseUrl } : {}),
        ...(s.contextWindow ? { contextWindow: s.contextWindow } : {}),
        ...(s.maxTokens ? { maxTokens: s.maxTokens } : {}),
        ...(s.reasoning !== undefined ? { reasoning: s.reasoning && base.reasoning } : {}),
    };
    if (s.provider === 'openrouter' && base.api === 'openai-completions' && s.openRouterIgnoreProviders?.length) {
        const compat = base.compat as OpenAICompletionsCompat | undefined;
        resolved.compat = {
            ...compat,
            openRouterRouting: {
                ...compat?.openRouterRouting,
                ignore: [...new Set([...(compat?.openRouterRouting?.ignore ?? []), ...s.openRouterIgnoreProviders])],
            },
        };
    }
    return resolved;
}

/** The API key for these settings: explicit, then the provider's env var. */
export function resolveApiKey(s: LlmSettings): string | undefined {
    if (s.apiKey) return s.apiKey;
    if (s.provider === OPENAI_COMPATIBLE) return 'none';
    return getEnvApiKey(s.provider);
}

/** An LlmBinding for a fixed model from settings. */
export function bindingFromSettings(s: LlmSettings): LlmBinding {
    const model = resolveModel(s);
    const apiKey = resolveApiKey(s);
    if (!apiKey) {
        throw new Error(`No API key for ${s.provider}. Set LLM_API_KEY (or the provider's usual variable, e.g. ANTHROPIC_API_KEY).`);
    }
    return {
        getModel: () => model,
        getApiKey: () => apiKey,
        ...(s.provider === OPENAI_COMPATIBLE && s.thinkingFormat === 'qwen4' ? {
            // Qwen4 has distinct off/low/high/xhigh template efforts. Keep parsing on
            // even when generation of reasoning is off, so thoughts never become speech.
            streamFn: ((current, context, options) => streamSimple(current, context, {
                ...options,
                onPayload: async (payload, target) => {
                    const params = payload as Record<string, unknown>;
                    const effort = !s.reasoning ? 'off'
                        : options?.reasoning === 'high' || options?.reasoning === 'xhigh' ? options.reasoning : 'low';
                    const updated = {
                        ...params,
                        reasoning_format: 'deepseek',
                        chat_template_kwargs: {
                            ...(params.chat_template_kwargs as Record<string, unknown> | undefined),
                            enable_thinking: effort !== 'off', reasoning_effort: effort,
                        },
                    };
                    return await options?.onPayload?.(updated, target) ?? updated;
                },
            })) satisfies StreamFn,
        } : {}),
    };
}

/**
 * One-shot model call for side tasks (NPC decisions, summaries, appearance).
 * Goes through the binding's streamFn when it has one, so proxies and tests
 * cover every model call, not just the DM's.
 */
export async function completeWith(
    llm: LlmBinding,
    model: Model<Api>,
    context: Context,
    options: SimpleStreamOptions = {},
): Promise<AssistantMessage> {
    const apiKey = options.apiKey ?? (await llm.getApiKey?.(model.provider)) ?? 'none';
    if (!llm.streamFn) return completeSimple(model, context, { ...options, apiKey });
    const stream = await llm.streamFn(model, context, { ...options, apiKey });
    return stream.result();
}

/** Text of an assistant message, minus any leaked <think> blocks. */
export function assistantText(content: unknown): string {
    if (!Array.isArray(content)) return typeof content === 'string' ? splitThinking(content).text : '';
    const text = content
        .filter((c): c is { type: 'text'; text: string } => c?.type === 'text')
        .map(c => c.text)
        .join('\n');
    return splitThinking(text).text;
}

/** The model's reasoning in an assistant message: thinking blocks plus any <think> text leaked into the reply. */
export function assistantThinking(content: unknown): string {
    if (!Array.isArray(content)) return typeof content === 'string' ? splitThinking(content).thinking : '';
    const parts: string[] = [];
    for (const c of content as { type?: string; thinking?: string; text?: string }[]) {
        if (c?.type === 'thinking' && c.thinking) parts.push(c.thinking);
    }
    const text = content
        .filter((c): c is { type: 'text'; text: string } => c?.type === 'text')
        .map(c => c.text)
        .join('\n');
    parts.push(splitThinking(text).thinking);
    return parts.map(p => p.trim()).filter(Boolean).join('\n\n');
}
