/**
 * First-run provider setup wizard and in-app Settings "Providers" tab.
 * Configures LLM (DM model), TTS (Voice), and Image (Portraits & Art) providers
 * via `/api/config` and restarts the standalone server when supervised.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import {
    getProviderConfig,
    saveProviderConfig,
    testProviderConfig,
    type ImageConfigUpdate,
    type ImageProviderConfig,
    type LlmConfigUpdate,
    type LlmProviderConfig,
    type ProviderConfigResponse,
    type ProviderConfigUpdate,
    type ProviderTestResult,
    type TtsConfigUpdate,
    type TtsProviderConfig,
} from '../lib/provider-config';
import { restartServer } from '../lib/server-control';
import { socket } from '../lib/socket';
import { useApp } from '../store/app';
import {
    IconAlert,
    IconBot,
    IconCheck,
    IconChevronDown,
    IconChevronRight,
    IconImage,
    IconRefresh,
    IconSparkle,
    IconVolume,
} from './icons';
import { openServerRestartModal, useServerControlInfo } from './ServerControl';
import { Badge, Button, cx, Field, inputClass, Modal, SectionTitle, Spinner, Toggle } from './ui';

// ── Shared stores (wizard open state & local config availability) ─────

interface ProviderConfigStore {
    /** `null` = not probed yet, `true` = `/api/config` responded, `false` = unavailable (403/404). */
    available: boolean | null;
    cached: ProviderConfigResponse | null;
    probing: boolean;
}

const useProviderConfigStore = create<ProviderConfigStore>(() => ({
    available: null,
    cached: null,
    probing: false,
}));

const useProviderWizardStore = create<{ open: boolean }>(() => ({ open: false }));

/** Open the 4-step guided provider setup wizard. */
export function openProviderWizard(): void {
    useProviderWizardStore.setState({ open: true });
}

export function closeProviderWizard(): void {
    useProviderWizardStore.setState({ open: false });
}

/** Probe `/api/config` once to determine whether local provider configuration is enabled. */
export async function probeProviderConfig(): Promise<ProviderConfigResponse | null> {
    if (useProviderConfigStore.getState().probing) {
        return useProviderConfigStore.getState().cached;
    }
    useProviderConfigStore.setState({ probing: true });
    try {
        const config = await getProviderConfig();
        useProviderConfigStore.setState({
            available: config !== null,
            cached: config,
            probing: false,
        });
        return config;
    } catch {
        useProviderConfigStore.setState({ available: false, cached: null, probing: false });
        return null;
    }
}

/** Override availability in unit tests. */
export function setProviderConfigAvailability(available: boolean | null, cached: ProviderConfigResponse | null = null): void {
    useProviderConfigStore.setState({ available, cached, probing: false });
}

/** Read the provider config store consistently on both client and server-side renders. */
function useProviderConfigSelector<T>(selector: (state: ProviderConfigStore) => T): T {
    return useSyncExternalStore(
        useProviderConfigStore.subscribe,
        () => selector(useProviderConfigStore.getState()),
        () => selector(useProviderConfigStore.getState()),
    );
}

/** Returns `true` when the standalone server's local `/api/config` endpoint is available. */
export function useProviderConfigAvailable(): boolean {
    const available = useProviderConfigSelector(s => s.available);
    const serverInfo = useServerControlInfo();
    if (available !== null) return available;
    return Boolean(serverInfo);
}

// ── Draft state conversions ───────────────────────────────────────────

export interface LlmDraft {
    provider: string;
    model: string;
    baseUrl: string;
    apiKey: string;
    keepApiKey: boolean;
    clearApiKey: boolean;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    contextWindow: string;
    reasoning: boolean;
    thinkingFormat: string;
}

export interface TtsDraft {
    provider: TtsProviderConfig['provider'];
    voice: string;
    model: string;
    baseUrl: string;
    apiKey: string;
    keepApiKey: boolean;
    clearApiKey: boolean;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    gpuPort: string;
}

export interface ImagesDraft {
    provider: ImageProviderConfig['provider'];
    model: string;
    quant: string;
    offload: ImageProviderConfig['offload'];
    freeAfter: boolean;
    comfyUrl: string;
    comfyDir: string;
    gpuPort: string;
    combatPictures: boolean;
    arenaBackgrounds: boolean;
    scenePictures: boolean;
}

export interface ProviderDraft {
    llm: LlmDraft;
    tts: TtsDraft;
    images: ImagesDraft;
}

function llmDraftFromConfig(config: LlmProviderConfig): LlmDraft {
    return {
        provider: config.provider,
        model: config.model,
        baseUrl: config.baseUrl,
        apiKey: '',
        keepApiKey: config.hasApiKey,
        clearApiKey: false,
        hasApiKey: config.hasApiKey,
        apiKeyPreview: config.apiKeyPreview,
        contextWindow: config.contextWindow ? String(config.contextWindow) : '',
        reasoning: config.reasoning,
        thinkingFormat: config.thinkingFormat,
    };
}

/** Restore only the selected provider's settings; never carry credentials between providers. */
export function llmDraftForProvider(provider: string, presets: ProviderConfigResponse['presets'], profiles?: ProviderConfigResponse['llmProfiles']): LlmDraft {
    const saved = profiles?.[provider];
    const preset = presets.llmProviders.find(p => p.id === provider);
    return llmDraftFromConfig({
        provider, model: saved?.model || preset?.defaultModel || '',
        baseUrl: saved?.baseUrl || (provider === 'openai-compatible' ? presets.localServers[0]?.baseUrl ?? '' : ''),
        hasApiKey: saved?.hasApiKey ?? false, apiKeyPreview: saved?.apiKeyPreview ?? null,
        contextWindow: saved?.contextWindow ?? null, reasoning: saved?.reasoning ?? false,
        thinkingFormat: saved?.thinkingFormat ?? '',
    });
}

export function draftFromConfig(cfg: ProviderConfigResponse): ProviderDraft {
    return {
        llm: llmDraftFromConfig(cfg.llm),
        tts: {
            provider: cfg.tts.provider,
            voice: cfg.tts.voice,
            model: cfg.tts.model,
            baseUrl: cfg.tts.baseUrl,
            apiKey: '',
            keepApiKey: cfg.tts.hasApiKey,
            clearApiKey: false,
            hasApiKey: cfg.tts.hasApiKey,
            apiKeyPreview: cfg.tts.apiKeyPreview,
            gpuPort: cfg.tts.gpuPort ? String(cfg.tts.gpuPort) : '',
        },
        images: {
            provider: cfg.images.provider,
            model: cfg.images.model,
            quant: cfg.images.quant,
            offload: cfg.images.offload,
            freeAfter: cfg.images.freeAfter,
            comfyUrl: cfg.images.comfyUrl,
            comfyDir: cfg.images.comfyDir,
            gpuPort: cfg.images.gpuPort ? String(cfg.images.gpuPort) : '',
            combatPictures: cfg.images.combatPictures,
            arenaBackgrounds: cfg.images.arenaBackgrounds,
            scenePictures: cfg.images.scenePictures,
        },
    };
}

function parseOptionalInt(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n > 0 ? n : null;
}

export function llmDraftToUpdate(llm: LlmDraft): LlmConfigUpdate {
    return {
        provider: llm.provider.trim(),
        model: llm.model.trim(),
        baseUrl: llm.baseUrl.trim(),
        ...(llm.clearApiKey
            ? { apiKey: '', clearApiKey: true, keepApiKey: false }
            : llm.keepApiKey && !llm.apiKey.trim()
                ? { keepApiKey: true }
                : llm.apiKey.trim()
                    ? { apiKey: llm.apiKey.trim(), keepApiKey: false }
                    : { keepApiKey: true }),
        contextWindow: parseOptionalInt(llm.contextWindow),
        reasoning: llm.reasoning,
        thinkingFormat: llm.thinkingFormat.trim(),
    };
}

export function ttsDraftToUpdate(tts: TtsDraft): TtsConfigUpdate {
    return {
        provider: tts.provider,
        voice: tts.voice.trim(),
        model: tts.model.trim(),
        baseUrl: tts.baseUrl.trim(),
        ...(tts.clearApiKey
            ? { apiKey: '', clearApiKey: true, keepApiKey: false }
            : tts.keepApiKey && !tts.apiKey.trim()
                ? { keepApiKey: true }
                : tts.apiKey.trim()
                    ? { apiKey: tts.apiKey.trim(), keepApiKey: false }
                    : { keepApiKey: true }),
        gpuPort: parseOptionalInt(tts.gpuPort),
    };
}

export function imagesDraftToUpdate(images: ImagesDraft): ImageConfigUpdate {
    return {
        provider: images.provider,
        model: images.model.trim(),
        quant: images.quant.trim(),
        offload: images.offload,
        freeAfter: images.freeAfter,
        comfyUrl: images.comfyUrl.trim(),
        comfyDir: images.comfyDir.trim(),
        gpuPort: parseOptionalInt(images.gpuPort),
        combatPictures: images.combatPictures,
        arenaBackgrounds: images.arenaBackgrounds,
        scenePictures: images.scenePictures,
    };
}

export function draftToUpdate(draft: ProviderDraft): ProviderConfigUpdate {
    return {
        llm: llmDraftToUpdate(draft.llm),
        tts: ttsDraftToUpdate(draft.tts),
        images: imagesDraftToUpdate(draft.images),
    };
}

// ── Shared inline helpers & sub-components ────────────────────────────

function TestResultBanner({ result, onPickModel, selectedModel }: {
    result: ProviderTestResult | null;
    onPickModel?: (modelId: string) => void;
    selectedModel?: string;
}) {
    const [filter, setFilter] = useState('');
    useEffect(() => setFilter(''), [result]);
    if (!result) return null;
    return (
        <div
            role={result.ok ? 'status' : 'alert'}
            className={cx(
                'rounded-xl border px-3.5 py-2.5 text-xs space-y-2',
                result.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
                    : 'border-red-500/30 bg-red-500/10 text-red-200',
            )}
        >
            <div className="flex items-start gap-2">
                {result.ok
                    ? <IconCheck size={15} className="shrink-0 mt-0.5 text-emerald-300" />
                    : <IconAlert size={15} className="shrink-0 mt-0.5 text-red-300" />}
                <span className="leading-relaxed">{result.message}</span>
            </div>
            {onPickModel && result.models && result.models.length > 0 && (
                <div className="pt-1 space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-200/80">
                        Available models (click to select)
                    </div>
                    {result.models.length > 12 && <input aria-label="Filter available models" placeholder="Search models…" value={filter} onChange={e => setFilter(e.target.value)} className={inputClass} />}
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                        {result.models.filter(id => id.toLowerCase().includes(filter.toLowerCase())).map(id => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => onPickModel(id)}
                                className={cx(
                                    'px-2 py-1 rounded-lg border text-[11px] font-mono transition-colors',
                                    selectedModel === id
                                        ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-100'
                                        : 'bg-bg/70 border-line text-ink hover:border-emerald-400/40',
                                )}
                            >
                                {id}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function SecretKeyField({
    label,
    hint,
    placeholder,
    value,
    hasApiKey,
    apiKeyPreview,
    keepApiKey,
    clearApiKey,
    onChange,
}: {
    label: string;
    hint?: string;
    placeholder: string;
    value: string;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    keepApiKey: boolean;
    clearApiKey: boolean;
    onChange: (patch: { apiKey?: string; keepApiKey?: boolean; clearApiKey?: boolean }) => void;
}) {
    const [replacing, setReplacing] = useState(false);
    const showingSaved = hasApiKey && keepApiKey && !clearApiKey && !replacing && !value;

    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-dim uppercase tracking-wider">{label}</span>
                {showingSaved && (
                    <Badge tone="green">Keep saved key</Badge>
                )}
                {clearApiKey && (
                    <Badge tone="amber">Will clear on save</Badge>
                )}
            </div>

            {showingSaved ? (
                <div className="flex items-center gap-2 rounded-xl bg-bg border border-line px-3 py-2">
                    <code className="flex-1 text-xs text-dim truncate font-mono">
                        {apiKeyPreview ?? '••••••••'}
                    </code>
                    <button
                        type="button"
                        onClick={() => { setReplacing(true); onChange({ keepApiKey: false, clearApiKey: false, apiKey: '' }); }}
                        className="text-xs text-sky-300 hover:underline px-1.5 py-0.5"
                    >
                        Replace
                    </button>
                    <button
                        type="button"
                        onClick={() => { setReplacing(false); onChange({ apiKey: '', keepApiKey: false, clearApiKey: true }); }}
                        className="text-xs text-red-300/80 hover:text-red-300 hover:underline px-1.5 py-0.5"
                    >
                        Clear
                    </button>
                </div>
            ) : clearApiKey ? (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-xs text-amber-200">
                    <span>The saved API key will be removed when you save.</span>
                    <button
                        type="button"
                        onClick={() => { setReplacing(false); onChange({ clearApiKey: false, keepApiKey: true, apiKey: '' }); }}
                        className="text-xs text-amber-100 underline shrink-0"
                    >
                        Keep saved key
                    </button>
                </div>
            ) : (
                <div className="space-y-1.5">
                    <input
                        type="password"
                        autoComplete="off"
                        value={value}
                        placeholder={placeholder}
                        onChange={e => onChange({ apiKey: e.target.value, keepApiKey: false, clearApiKey: false })}
                        className={inputClass}
                    />
                    {hasApiKey && (
                        <button
                            type="button"
                            onClick={() => { setReplacing(false); onChange({ apiKey: '', keepApiKey: true, clearApiKey: false }); }}
                            className="text-[11px] text-dim hover:text-ink underline"
                        >
                            Keep existing saved key ({apiKeyPreview ?? 'saved'})
                        </button>
                    )}
                </div>
            )}
            {hint && <p className="text-[11px] text-dim">{hint}</p>}
        </div>
    );
}

// ── LLM Section Form ──────────────────────────────────────────────────

export function LlmConfigFields({
    draft,
    presets,
    profiles,
    onChange,
    testResult,
    testing,
    onTest,
}: {
    draft: LlmDraft;
    presets: ProviderConfigResponse['presets'];
    profiles?: ProviderConfigResponse['llmProfiles'];
    onChange: (next: LlmDraft) => void;
    testResult: ProviderTestResult | null;
    testing: boolean;
    onTest: () => void;
}) {
    const drafts = useRef<Record<string, LlmDraft>>({});
    useEffect(() => { drafts.current = {}; }, [profiles]);
    const [showAdvanced, setShowAdvanced] = useState(
        Boolean(draft.contextWindow || draft.reasoning || draft.thinkingFormat || (draft.provider && draft.provider !== 'openai-compatible' && draft.baseUrl)),
    );

    const activePreset = presets.llmProviders.find(p => p.id === draft.provider);
    const isLocal = draft.provider === 'openai-compatible';
    const isCustomProvider = Boolean(draft.provider && !activePreset);
    const modelChoices = [...new Set([profiles?.[draft.provider]?.model, ...(activePreset?.exampleModels ?? [])].filter((m): m is string => Boolean(m)))];

    const handleSelectProvider = (providerId: string) => {
        if (providerId === draft.provider) return;
        drafts.current[draft.provider] = draft;
        onChange(drafts.current[providerId] ?? llmDraftForProvider(providerId, presets, profiles));
    };

    return (
        <div className="space-y-4">
            <div>
                <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-2">Provider</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {presets.llmProviders.map(p => {
                        const selected = draft.provider === p.id;
                        return (
                            <button
                                key={p.id}
                                type="button"
                                aria-pressed={selected}
                                disabled={testing}
                                onClick={() => handleSelectProvider(p.id)}
                                className={cx(
                                    'text-left rounded-xl border px-3 py-2.5 transition-colors',
                                    selected
                                        ? 'border-sky-400/55 bg-sky-500/12 text-ink'
                                        : 'border-line bg-bg/60 text-dim hover:text-ink hover:bg-surface2/60',
                                )}
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-ink">{p.label}</span>
                                    {p.id === 'openai-compatible' && <Badge tone="violet">Local</Badge>}
                                </div>
                                <div className="text-[11px] text-dim mt-0.5 leading-snug">{p.description}</div>
                            </button>
                        );
                    })}
                </div>
                {isCustomProvider && (
                    <div className="mt-2 text-[11px] text-amber-200">
                        Currently using custom provider <code className="font-mono">{draft.provider}</code>.
                    </div>
                )}
            </div>

            {isLocal && (
                <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-dim mr-1">Quick local server:</span>
                        {presets.localServers.map(srv => {
                            const active = draft.baseUrl.replace(/\/+$/, '') === srv.baseUrl;
                            return (
                                <button
                                    key={srv.id}
                                    type="button"
                                    title={srv.hint}
                                    onClick={() => onChange({ ...draft, baseUrl: srv.baseUrl })}
                                    className={cx(
                                        'px-2.5 py-1 rounded-full border text-xs font-medium transition-colors',
                                        active
                                            ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                                            : 'bg-bg border-line text-dim hover:text-ink',
                                    )}
                                >
                                    {srv.label}
                                </button>
                            );
                        })}
                    </div>
                    <Field label="Server Base URL" hint="OpenAI-compatible /v1 endpoint of your local model server.">
                        <input
                            type="url"
                            value={draft.baseUrl}
                            placeholder="http://localhost:11434/v1"
                            onChange={e => onChange({ ...draft, baseUrl: e.target.value })}
                            className={inputClass}
                        />
                    </Field>
                </div>
            )}

            <Field
                label="Model ID"
                hint={
                    isLocal
                        ? 'Run Test connection to list models exposed by your local server, or type the model ID.'
                        : 'Choose an example model or enter any model ID supported by this provider.'
                }
            >
                <input
                    type="text"
                    value={draft.model}
                    placeholder={activePreset?.defaultModel || 'e.g. llama3.1:8b or claude-sonnet-4-6'}
                    onChange={e => onChange({ ...draft, model: e.target.value })}
                    className={inputClass}
                />
                {modelChoices.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                        {modelChoices.map(m => (
                            <button
                                key={m}
                                type="button"
                                onClick={() => onChange({ ...draft, model: m })}
                                className={cx(
                                    'px-2 py-0.5 rounded-lg border text-[11px] font-mono transition-colors',
                                    draft.model === m
                                        ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                                        : 'bg-bg border-line text-dim hover:text-ink',
                                )}
                            >
                                {m}
                            </button>
                        ))}
                    </div>
                )}
            </Field>

            <SecretKeyField
                key={draft.provider}
                label={isLocal ? 'API Key (optional)' : 'API Key'}
                placeholder={isLocal ? 'Optional bearer token if your server requires one' : `Paste your ${activePreset?.label ?? 'provider'} API key`}
                hint={
                    isLocal
                        ? 'Most local servers do not require an API key.'
                        : activePreset?.apiKeyEnv
                            ? `Saved for this provider. You can also set ${activePreset.apiKeyEnv} in .env. Never sent back in full.`
                            : 'Saved for this provider in .env. Never returned in full.'
                }
                value={draft.apiKey}
                hasApiKey={draft.hasApiKey}
                apiKeyPreview={draft.apiKeyPreview}
                keepApiKey={draft.keepApiKey}
                clearApiKey={draft.clearApiKey}
                onChange={patch => onChange({ ...draft, ...patch })}
            />

            <div>
                <button
                    type="button"
                    onClick={() => setShowAdvanced(v => !v)}
                    className="inline-flex items-center gap-1 text-xs text-dim hover:text-ink transition-colors"
                >
                    {showAdvanced ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                    <span>Advanced model options</span>
                </button>
                {showAdvanced && (
                    <div className="mt-3 rounded-xl border border-line bg-bg/40 p-3.5 space-y-3">
                        {!isLocal && (
                            <Field label="Base URL override (optional)" hint="Leave blank to use the provider's default API endpoint.">
                                <input
                                    type="url"
                                    value={draft.baseUrl}
                                    placeholder="https://..."
                                    onChange={e => onChange({ ...draft, baseUrl: e.target.value })}
                                    className={inputClass}
                                />
                            </Field>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <Field label="Context window (optional)" hint="Tokens, e.g. 32768.">
                                <input
                                    type="number"
                                    min={1024}
                                    step={1024}
                                    value={draft.contextWindow}
                                    placeholder="32768"
                                    onChange={e => onChange({ ...draft, contextWindow: e.target.value })}
                                    className={inputClass}
                                />
                            </Field>
                            {isLocal && (
                                <Field label="Thinking format (optional)" hint="For local reasoning models like Qwen.">
                                    <select
                                        value={draft.thinkingFormat}
                                        onChange={e => onChange({ ...draft, thinkingFormat: e.target.value })}
                                        className={inputClass}
                                    >
                                        <option value="">Default</option>
                                        <option value="qwen">qwen</option>
                                        <option value="qwen-chat-template">qwen-chat-template</option>
                                        <option value="qwen4">Qwen4 (llama.cpp)</option>
                                        <option value="openai">openai</option>
                                        <option value="openrouter">openrouter</option>
                                        <option value="deepseek">deepseek</option>
                                        <option value="zai">zai</option>
                                    </select>
                                </Field>
                            )}
                        </div>
                        <div className="flex items-center justify-between gap-3 pt-1">
                            <div>
                                <div className="text-xs font-medium text-ink">Reasoning / thinking mode</div>
                                <div className="text-[11px] text-dim">Let reasoning models think before replying (slower, sometimes smarter).</div>
                            </div>
                            <Toggle
                                label="Reasoning mode"
                                checked={draft.reasoning}
                                onChange={v => onChange({ ...draft, reasoning: v })}
                            />
                        </div>
                    </div>
                )}
            </div>

            <div className="flex items-center gap-2 pt-1">
                <Button
                    tone="blue"
                    size="sm"
                    busy={testing}
                    disabled={!draft.provider}
                    onClick={onTest}
                >
                    {testing ? 'Testing…' : 'Test connection'}
                </Button>
                <span className="text-[11px] text-dim">
                    Checks credentials &amp; reachability without burning generation tokens.
                </span>
            </div>

            <TestResultBanner
                result={testResult}
                selectedModel={draft.model}
                onPickModel={id => onChange({ ...draft, model: id })}
            />
        </div>
    );
}

// ── TTS Section Form ──────────────────────────────────────────────────

export function TtsConfigFields({
    draft,
    presets,
    onChange,
    testResult,
    testing,
    onTest,
}: {
    draft: TtsDraft;
    presets: ProviderConfigResponse['presets'];
    onChange: (next: TtsDraft) => void;
    testResult: ProviderTestResult | null;
    testing: boolean;
    onTest: () => void;
}) {
    const activePreset = presets.ttsProviders.find(p => p.id === draft.provider);

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {presets.ttsProviders.map(p => {
                    const selected = draft.provider === p.id;
                    return (
                        <button
                            key={p.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onChange({
                                ...draft,
                                provider: p.id,
                                baseUrl: p.id === 'openai-compatible' && !draft.baseUrl ? (p.defaultBaseUrl ?? '') : draft.baseUrl,
                            })}
                            className={cx(
                                'text-left rounded-xl border px-3 py-2.5 transition-colors',
                                selected
                                    ? 'border-sky-400/55 bg-sky-500/12 text-ink'
                                    : 'border-line bg-bg/60 text-dim hover:text-ink hover:bg-surface2/60',
                            )}
                        >
                            <div className="text-xs font-semibold text-ink">{p.label}</div>
                            <div className="text-[11px] text-dim mt-0.5 leading-snug">{p.description}</div>
                        </button>
                    );
                })}
            </div>

            {draft.provider === 'kokoro' && (
                <Field label="Default narrator voice (optional)" hint="Leave blank for af_heart.">
                    <input
                        type="text"
                        value={draft.voice}
                        placeholder={activePreset?.defaultVoice ?? 'af_heart'}
                        onChange={e => onChange({ ...draft, voice: e.target.value })}
                        className={inputClass}
                    />
                </Field>
            )}

            {(draft.provider === 'kokoro-gpu' || draft.provider === 'qwen3-tts') && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field
                        label="Default narrator voice (optional)"
                        hint={draft.provider === 'qwen3-tts' ? 'Default: Ryan (CustomVoice).' : 'Default: af_heart.'}
                    >
                        <input
                            type="text"
                            value={draft.voice}
                            placeholder={activePreset?.defaultVoice ?? 'af_heart'}
                            onChange={e => onChange({ ...draft, voice: e.target.value })}
                            className={inputClass}
                        />
                    </Field>
                    <Field label="Local GPU port (optional)" hint={`Default: ${activePreset?.defaultPort ?? 3501}.`}>
                        <input
                            type="number"
                            min={1}
                            max={65535}
                            value={draft.gpuPort}
                            placeholder={String(activePreset?.defaultPort ?? 3501)}
                            onChange={e => onChange({ ...draft, gpuPort: e.target.value })}
                            className={inputClass}
                        />
                    </Field>
                    {draft.provider === 'qwen3-tts' && (
                        <div className="sm:col-span-2">
                            <Field label="Model repo (optional)" hint="Supports CustomVoice and VoiceDesign checkpoints.">
                                <input
                                    type="text"
                                    value={draft.model}
                                    placeholder={activePreset?.defaultModel ?? 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice'}
                                    onChange={e => onChange({ ...draft, model: e.target.value })}
                                    className={inputClass}
                                />
                            </Field>
                        </div>
                    )}
                </div>
            )}

            {draft.provider === 'openai-compatible' && (
                <div className="space-y-3">
                    <Field label="TTS Base URL" hint="OpenAI-style /v1 endpoint, e.g. http://localhost:8880/v1.">
                        <input
                            type="url"
                            value={draft.baseUrl}
                            placeholder="http://localhost:8880/v1"
                            onChange={e => onChange({ ...draft, baseUrl: e.target.value })}
                            className={inputClass}
                        />
                    </Field>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Field label="TTS Model (optional)">
                            <input
                                type="text"
                                value={draft.model}
                                placeholder="kokoro"
                                onChange={e => onChange({ ...draft, model: e.target.value })}
                                className={inputClass}
                            />
                        </Field>
                        <Field label="Default voice (optional)">
                            <input
                                type="text"
                                value={draft.voice}
                                placeholder="af_heart"
                                onChange={e => onChange({ ...draft, voice: e.target.value })}
                                className={inputClass}
                            />
                        </Field>
                    </div>
                    <SecretKeyField
                        label="TTS API Key (optional)"
                        placeholder="Optional API key for the TTS endpoint"
                        value={draft.apiKey}
                        hasApiKey={draft.hasApiKey}
                        apiKeyPreview={draft.apiKeyPreview}
                        keepApiKey={draft.keepApiKey}
                        clearApiKey={draft.clearApiKey}
                        onChange={patch => onChange({ ...draft, ...patch })}
                    />
                </div>
            )}

            <div className="flex items-center gap-2 pt-1">
                <Button tone="blue" size="sm" busy={testing} onClick={onTest}>
                    {testing ? 'Testing…' : 'Test voice'}
                </Button>
            </div>

            <TestResultBanner result={testResult} />
        </div>
    );
}

// ── Images Section Form ───────────────────────────────────────────────

export function ImagesConfigFields({
    draft,
    presets,
    onChange,
    testResult,
    testing,
    onTest,
}: {
    draft: ImagesDraft;
    presets: ProviderConfigResponse['presets'];
    onChange: (next: ImagesDraft) => void;
    testResult: ProviderTestResult | null;
    testing: boolean;
    onTest: () => void;
}) {
    const [showAdvanced, setShowAdvanced] = useState(
        Boolean(draft.quant || draft.offload !== 'auto' || draft.gpuPort),
    );

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {presets.imageProviders.map(p => {
                    const selected = draft.provider === p.id;
                    return (
                        <button
                            key={p.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onChange({
                                ...draft,
                                provider: p.id,
                                model: p.id === 'local-gpu' && !draft.model ? (p.defaultModel ?? 'z-image-turbo') : draft.model,
                                comfyUrl: p.id === 'comfyui' && !draft.comfyUrl ? (p.defaultUrl ?? 'http://127.0.0.1:8188') : draft.comfyUrl,
                            })}
                            className={cx(
                                'text-left rounded-xl border px-3 py-2.5 transition-colors',
                                selected
                                    ? 'border-sky-400/55 bg-sky-500/12 text-ink'
                                    : 'border-line bg-bg/60 text-dim hover:text-ink hover:bg-surface2/60',
                            )}
                        >
                            <div className="text-xs font-semibold text-ink">{p.label}</div>
                            <div className="text-[11px] text-dim mt-0.5 leading-snug">{p.description}</div>
                        </button>
                    );
                })}
            </div>

            {draft.provider === 'local-gpu' && (
                <div className="space-y-3">
                    <div>
                        <div className="text-[11px] font-semibold text-dim uppercase tracking-wider mb-1.5">Model preset</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {presets.imageModels.map(m => {
                                const selected = (draft.model || 'z-image-turbo') === m.id;
                                return (
                                    <button
                                        key={m.id}
                                        type="button"
                                        aria-pressed={selected}
                                        onClick={() => onChange({ ...draft, model: m.id })}
                                        className={cx(
                                            'text-left rounded-xl border px-3 py-2 transition-colors',
                                            selected
                                                ? 'border-violet-400/60 bg-violet-500/15 text-ink'
                                                : 'border-line bg-bg/60 text-dim hover:text-ink',
                                        )}
                                    >
                                        <div className="text-xs font-semibold text-ink">{m.label}</div>
                                        <div className="text-[11px] text-dim mt-0.5">{m.description}</div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <Field label="Model ID or Hugging Face repo" hint="Pick a preset above or type any diffusers repo ID.">
                        <input
                            type="text"
                            value={draft.model}
                            placeholder="z-image-turbo"
                            onChange={e => onChange({ ...draft, model: e.target.value })}
                            className={inputClass}
                        />
                    </Field>

                    <div className="flex items-center justify-between gap-3 py-1">
                        <div>
                            <div className="text-xs font-medium text-ink">Free GPU VRAM after each batch</div>
                            <div className="text-[11px] text-dim">Recommended if a local DM model shares the same GPU.</div>
                        </div>
                        <Toggle
                            label="Free GPU VRAM after batch"
                            checked={draft.freeAfter}
                            onChange={v => onChange({ ...draft, freeAfter: v })}
                        />
                    </div>

                    <div>
                        <button
                            type="button"
                            onClick={() => setShowAdvanced(v => !v)}
                            className="inline-flex items-center gap-1 text-xs text-dim hover:text-ink transition-colors"
                        >
                            {showAdvanced ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                            <span>Advanced GPU options</span>
                        </button>
                        {showAdvanced && (
                            <div className="mt-2.5 rounded-xl border border-line bg-bg/40 p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <Field label="Quantization">
                                    <select
                                        value={draft.quant}
                                        onChange={e => onChange({ ...draft, quant: e.target.value })}
                                        className={inputClass}
                                    >
                                        <option value="">auto</option>
                                        <option value="4bit">4bit</option>
                                        <option value="uint4">uint4</option>
                                        <option value="int8">int8</option>
                                        <option value="fp8">fp8</option>
                                        <option value="none">none</option>
                                    </select>
                                </Field>
                                <Field label="VRAM offload">
                                    <select
                                        value={draft.offload}
                                        onChange={e => onChange({ ...draft, offload: e.target.value as ImagesDraft['offload'] })}
                                        className={inputClass}
                                    >
                                        <option value="auto">auto</option>
                                        <option value="none">none</option>
                                        <option value="model">model</option>
                                    </select>
                                </Field>
                                <Field label="GPU port">
                                    <input
                                        type="number"
                                        min={1}
                                        max={65535}
                                        value={draft.gpuPort}
                                        placeholder="3503"
                                        onChange={e => onChange({ ...draft, gpuPort: e.target.value })}
                                        className={inputClass}
                                    />
                                </Field>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {draft.provider === 'comfyui' && (
                <div className="space-y-3">
                    <Field label="ComfyUI URL" hint="Address of your ComfyUI server.">
                        <input
                            type="url"
                            value={draft.comfyUrl}
                            placeholder="http://127.0.0.1:8188"
                            onChange={e => onChange({ ...draft, comfyUrl: e.target.value })}
                            className={inputClass}
                        />
                    </Field>
                    <Field label="ComfyUI folder (optional)" hint="Optional install folder for auto-starting ComfyUI if not already running.">
                        <input
                            type="text"
                            value={draft.comfyDir}
                            placeholder="/path/to/ComfyUI"
                            onChange={e => onChange({ ...draft, comfyDir: e.target.value })}
                            className={inputClass}
                        />
                    </Field>
                    <div className="flex items-center justify-between gap-3 py-1">
                        <div>
                            <div className="text-xs font-medium text-ink">Free GPU VRAM after each batch</div>
                            <div className="text-[11px] text-dim">Ask ComfyUI to unload models between batches.</div>
                        </div>
                        <Toggle
                            label="Free ComfyUI VRAM"
                            checked={draft.freeAfter}
                            onChange={v => onChange({ ...draft, freeAfter: v })}
                        />
                    </div>
                </div>
            )}

            {draft.provider !== 'none' && (
                <div className="rounded-xl border border-line bg-bg/40 p-3.5 space-y-2.5">
                    <div className="text-[11px] font-semibold text-dim uppercase tracking-wider">Picture features</div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-ink">Combat pictures (openings, crits, finishing blows)</span>
                        <Toggle
                            label="Combat pictures"
                            checked={draft.combatPictures}
                            onChange={v => onChange({ ...draft, combatPictures: v })}
                        />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-ink">Arena backgrounds behind battle formations</span>
                        <Toggle
                            label="Arena backgrounds"
                            checked={draft.arenaBackgrounds}
                            onChange={v => onChange({ ...draft, arenaBackgrounds: v })}
                        />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-ink">DM-painted custom scene illustrations</span>
                        <Toggle
                            label="Scene pictures"
                            checked={draft.scenePictures}
                            onChange={v => onChange({ ...draft, scenePictures: v })}
                        />
                    </div>
                </div>
            )}

            <div className="flex items-center gap-2 pt-1">
                <Button tone="blue" size="sm" busy={testing} onClick={onTest}>
                    {testing ? 'Testing…' : 'Test image provider'}
                </Button>
            </div>

            <TestResultBanner result={testResult} />
        </div>
    );
}

// ── Settings Tab: ProviderConfigSection ───────────────────────────────

export function ProviderConfigForm({
    initialConfig,
    onSavedConfig,
    onLaunchWizard,
}: {
    initialConfig: ProviderConfigResponse;
    onSavedConfig?: (config: ProviderConfigResponse) => void;
    onLaunchWizard?: () => void;
}) {
    const serverInfo = useServerControlInfo();
    const toast = useApp(s => s.toast);

    const [config, setConfig] = useState<ProviderConfigResponse>(initialConfig);
    const [draft, setDraft] = useState<ProviderDraft>(() => draftFromConfig(initialConfig));
    const [dirty, setDirty] = useState(false);

    const [testingTarget, setTestingTarget] = useState<'llm' | 'tts' | 'images' | null>(null);
    const [testResults, setTestResults] = useState<Partial<Record<'llm' | 'tts' | 'images', ProviderTestResult>>>({});

    const [saving, setSaving] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

    const updateDraft = (patch: Partial<ProviderDraft>) => {
        setDraft(prev => ({ ...prev, ...patch }));
        setDirty(true);
        setSaveError(null);
        setSaveSuccess(null);
    };

    const runTest = async (target: 'llm' | 'tts' | 'images') => {
        setTestingTarget(target);
        try {
            const payload = target === 'llm'
                ? { target: 'llm' as const, config: llmDraftToUpdate(draft.llm) }
                : target === 'tts'
                    ? { target: 'tts' as const, config: ttsDraftToUpdate(draft.tts) }
                    : { target: 'images' as const, config: imagesDraftToUpdate(draft.images) };
            const res = await testProviderConfig(payload);
            setTestResults(prev => ({ ...prev, [target]: res }));
        } catch (err) {
            setTestResults(prev => ({ ...prev, [target]: { ok: false, message: (err as Error).message } }));
        } finally {
            setTestingTarget(null);
        }
    };

    const handleSave = async (shouldRestart: boolean) => {
        setSaving(true);
        setSaveError(null);
        setSaveSuccess(null);
        try {
            const saved = await saveProviderConfig(draftToUpdate(draft));
            setConfig(saved.config);
            setDraft(draftFromConfig(saved.config));
            setDirty(false);
            useProviderConfigStore.setState({ available: true, cached: saved.config });
            onSavedConfig?.(saved.config);

            if (shouldRestart && serverInfo?.restartToken) {
                setSaving(false);
                setRestarting(true);
                try {
                    await restartServer(serverInfo.restartToken);
                    window.location.reload();
                } catch (err) {
                    setRestarting(false);
                    setSaveSuccess('Settings were saved to .env.');
                    setSaveError(`Restart did not finish automatically: ${(err as Error).message}`);
                }
                return;
            }

            setSaving(false);
            setSaveSuccess(
                serverInfo?.restartToken
                    ? 'Saved to .env. Restart the server to apply changes.'
                    : 'Saved to .env. Restart the server from your terminal to apply changes.',
            );
            toast('Provider settings saved to .env', 'success');
        } catch (err) {
            setSaving(false);
            setSaveError((err as Error).message);
        }
    };

    const canRestart = Boolean(serverInfo?.restartToken);

    return (
        <div className="settings-section space-y-6">
            <div className="settings-section-header flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <h3>Providers</h3>
                    <p>Configure your DM model, narrator voice, and portrait generator in <code className="text-ink/80">.env</code>.</p>
                </div>
                {onLaunchWizard && (
                    <Button size="sm" tone="violet" className="shrink-0" onClick={onLaunchWizard}>
                        <IconSparkle size={13} /> Setup wizard
                    </Button>
                )}
            </div>

            <section className="rounded-xl border border-line bg-bg/35 p-4 space-y-3">
                <SectionTitle action={<Badge tone="blue"><IconBot size={11} /> Required to play</Badge>}>
                    DM Model (LLM)
                </SectionTitle>
                <LlmConfigFields
                    draft={draft.llm}
                    presets={config.presets}
                    profiles={config.llmProfiles}
                    onChange={llm => { updateDraft({ llm }); setTestResults(prev => ({ ...prev, llm: undefined })); }}
                    testResult={testResults.llm ?? null}
                    testing={testingTarget === 'llm'}
                    onTest={() => void runTest('llm')}
                />
            </section>

            <section className="rounded-xl border border-line bg-bg/35 p-4 space-y-3">
                <SectionTitle action={<Badge tone="neutral"><IconVolume size={11} /> Optional</Badge>}>
                    Voice (TTS)
                </SectionTitle>
                <TtsConfigFields
                    draft={draft.tts}
                    presets={config.presets}
                    onChange={tts => updateDraft({ tts })}
                    testResult={testResults.tts ?? null}
                    testing={testingTarget === 'tts'}
                    onTest={() => void runTest('tts')}
                />
            </section>

            <section className="rounded-xl border border-line bg-bg/35 p-4 space-y-3">
                <SectionTitle action={<Badge tone="neutral"><IconImage size={11} /> Optional</Badge>}>
                    Portraits &amp; Art (Images)
                </SectionTitle>
                <ImagesConfigFields
                    draft={draft.images}
                    presets={config.presets}
                    onChange={images => updateDraft({ images })}
                    testResult={testResults.images ?? null}
                    testing={testingTarget === 'images'}
                    onTest={() => void runTest('images')}
                />
            </section>

            {saveError && (
                <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200 flex items-start gap-2">
                    <IconAlert size={15} className="shrink-0 mt-0.5 text-red-300" />
                    <span>{saveError}</span>
                </div>
            )}

            {saveSuccess && (
                <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-100 flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2">
                        <IconCheck size={15} className="shrink-0 text-emerald-300" />
                        {saveSuccess}
                    </span>
                    {canRestart && (
                        <Button size="sm" tone="green" onClick={() => openServerRestartModal()}>
                            <IconRefresh size={13} /> Restart now
                        </Button>
                    )}
                </div>
            )}

            {restarting && (
                <div role="status" className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200 flex items-center gap-2">
                    <Spinner size={15} />
                    <span>Restarting server with your new settings and waiting to reconnect…</span>
                </div>
            )}

            <div className="pt-2 border-t border-line flex flex-wrap items-center justify-between gap-3">
                <div className="text-[11px] text-dim">
                    {dirty ? 'Unsaved changes' : 'Changes are validated before writing to .env.'}
                </div>
                <div className="flex items-center gap-2">
                    {canRestart && (
                        <Button
                            tone="neutral"
                            size="sm"
                            disabled={saving || restarting}
                            onClick={() => void handleSave(false)}
                        >
                            Save only
                        </Button>
                    )}
                    <Button
                        tone="green"
                        size="sm"
                        busy={saving || restarting}
                        onClick={() => void handleSave(canRestart)}
                    >
                        {restarting
                            ? 'Restarting…'
                            : saving
                                ? 'Saving…'
                                : canRestart
                                    ? 'Save & Restart'
                                    : 'Save settings'}
                    </Button>
                </div>
            </div>
        </div>
    );
}

export function ProviderConfigSection({ onClose }: { onClose?: () => void }) {
    const cached = useProviderConfigSelector(s => s.cached);
    const [config, setConfig] = useState<ProviderConfigResponse | null>(cached);
    const [loading, setLoading] = useState(!cached);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const cfg = await getProviderConfig();
            if (!cfg) {
                setError('Provider configuration is only available from localhost or your local network.');
                setConfig(null);
            } else {
                setConfig(cfg);
                useProviderConfigStore.setState({ available: true, cached: cfg });
            }
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    if (loading && !config) {
        return (
            <div role="status" className="py-12 flex items-center justify-center gap-2 text-xs text-dim">
                <Spinner size={18} /> Loading provider settings…
            </div>
        );
    }

    if (error || !config) {
        return (
            <div className="settings-section">
                <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200 flex items-center gap-3">
                    <span className="flex-1">{error ?? 'Provider configuration is not available on this server.'}</span>
                    <Button size="sm" onClick={() => void load()}>Retry</Button>
                </div>
            </div>
        );
    }

    return (
        <ProviderConfigForm
            initialConfig={config}
            onSavedConfig={setConfig}
            onLaunchWizard={() => {
                onClose?.();
                openProviderWizard();
            }}
        />
    );
}

// ── 4-Step Guided Setup Wizard ────────────────────────────────────────

const WIZARD_STEPS = [
    { id: 0, label: 'DM Model', short: '1. DM Model' },
    { id: 1, label: 'Voice', short: '2. Voice' },
    { id: 2, label: 'Portraits', short: '3. Portraits' },
    { id: 3, label: 'Save & Restart', short: '4. Save' },
] as const;

export function ProviderSetupWizardContent({
    initialConfig,
    initialStep = 0,
    onClose,
}: {
    initialConfig: ProviderConfigResponse;
    initialStep?: number;
    onClose: () => void;
}) {
    const serverInfo = useServerControlInfo();
    const toast = useApp(s => s.toast);

    const [step, setStep] = useState(initialStep);
    const [draft, setDraft] = useState<ProviderDraft>(() => draftFromConfig(initialConfig));
    const [stepError, setStepError] = useState<string | null>(null);

    const [testingTarget, setTestingTarget] = useState<'llm' | 'tts' | 'images' | null>(null);
    const [testResults, setTestResults] = useState<Partial<Record<'llm' | 'tts' | 'images', ProviderTestResult>>>({});

    const [saving, setSaving] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saveDoneMessage, setSaveDoneMessage] = useState<string | null>(null);

    const canRestart = Boolean(serverInfo?.restartToken);

    const validateStepOne = (): string | null => {
        if (!draft.llm.provider.trim()) return 'Choose an LLM provider to power your Dungeon Master.';
        if (draft.llm.provider === 'openai-compatible' && !draft.llm.baseUrl.trim()) {
            return 'Enter the Base URL of your local OpenAI-compatible server (or click Ollama / LM Studio / llama.cpp).';
        }
        if (!draft.llm.model.trim()) return 'Enter or select a model ID before continuing.';
        if (draft.llm.provider !== 'openai-compatible') {
            const hasKey = Boolean(draft.llm.apiKey.trim()) || (draft.llm.hasApiKey && draft.llm.keepApiKey && !draft.llm.clearApiKey);
            if (!hasKey) return 'Enter an API key for this cloud provider before continuing.';
        }
        return null;
    };

    const runTest = async (target: 'llm' | 'tts' | 'images') => {
        setTestingTarget(target);
        setStepError(null);
        try {
            const payload = target === 'llm'
                ? { target: 'llm' as const, config: llmDraftToUpdate(draft.llm) }
                : target === 'tts'
                    ? { target: 'tts' as const, config: ttsDraftToUpdate(draft.tts) }
                    : { target: 'images' as const, config: imagesDraftToUpdate(draft.images) };
            const res = await testProviderConfig(payload);
            setTestResults(prev => ({ ...prev, [target]: res }));
        } catch (err) {
            setTestResults(prev => ({ ...prev, [target]: { ok: false, message: (err as Error).message } }));
        } finally {
            setTestingTarget(null);
        }
    };

    const goNext = () => {
        if (step === 0) {
            const err = validateStepOne();
            if (err) {
                setStepError(err);
                return;
            }
        }
        setStepError(null);
        setStep(s => Math.min(3, s + 1));
    };

    const goBack = () => {
        setStepError(null);
        setStep(s => Math.max(0, s - 1));
    };

    const handleSaveAndRestart = async () => {
        setSaving(true);
        setSaveError(null);
        setSaveDoneMessage(null);
        try {
            const saved = await saveProviderConfig(draftToUpdate(draft));
            useProviderConfigStore.setState({ available: true, cached: saved.config });
            if (canRestart && serverInfo?.restartToken) {
                setSaving(false);
                setRestarting(true);
                try {
                    await restartServer(serverInfo.restartToken);
                    window.location.reload();
                } catch (err) {
                    setRestarting(false);
                    setSaveDoneMessage('Settings were saved to .env.');
                    setSaveError(`Automatic restart did not finish: ${(err as Error).message}`);
                }
                return;
            }
            setSaving(false);
            setSaveDoneMessage('Saved to .env! Restart the server from your terminal (npm start) to start playing.');
            toast('Provider setup saved to .env', 'success');
        } catch (err) {
            setSaving(false);
            setSaveError((err as Error).message);
        }
    };

    const llmLabel = initialConfig.presets.llmProviders.find(p => p.id === draft.llm.provider)?.label ?? (draft.llm.provider || 'Not set');
    const ttsLabel = initialConfig.presets.ttsProviders.find(p => p.id === draft.tts.provider)?.label ?? draft.tts.provider;
    const imgLabel = initialConfig.presets.imageProviders.find(p => p.id === draft.images.provider)?.label ?? draft.images.provider;

    return (
        <div className="space-y-5 pt-1">
            {/* Step progress bar */}
            <ol className="grid grid-cols-4 gap-1.5" aria-label="Setup steps">
                {WIZARD_STEPS.map(s => {
                    const active = step === s.id;
                    const done = step > s.id;
                    return (
                        <li key={s.id}>
                            <button
                                type="button"
                                disabled={restarting || (s.id > step && step === 0 && Boolean(validateStepOne()))}
                                onClick={() => { setStepError(null); setStep(s.id); }}
                                className={cx(
                                    'w-full rounded-xl border px-2 py-2 text-left transition-colors disabled:opacity-50',
                                    active
                                        ? 'border-sky-400/60 bg-sky-500/15 text-ink'
                                        : done
                                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/15'
                                            : 'border-line bg-bg/50 text-dim hover:text-ink',
                                )}
                            >
                                <div className="text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1">
                                    {done && <IconCheck size={11} className="text-emerald-300 shrink-0" />}
                                    <span className="truncate">{s.short}</span>
                                </div>
                            </button>
                        </li>
                    );
                })}
            </ol>

            {/* Step 1: DM Model */}
            {step === 0 && (
                <div className="space-y-3">
                    <div>
                        <h3 className="text-sm font-semibold text-ink">1. Choose your Dungeon Master model</h3>
                        <p className="text-xs text-dim mt-0.5">
                            Connect a cloud AI provider or a local OpenAI-compatible server like Ollama, LM Studio, or llama.cpp.
                        </p>
                    </div>
                    <LlmConfigFields
                        draft={draft.llm}
                        presets={initialConfig.presets}
                        profiles={initialConfig.llmProfiles}
                        onChange={llm => { setDraft(prev => ({ ...prev, llm })); setStepError(null); setTestResults(prev => ({ ...prev, llm: undefined })); }}
                        testResult={testResults.llm ?? null}
                        testing={testingTarget === 'llm'}
                        onTest={() => void runTest('llm')}
                    />
                </div>
            )}

            {/* Step 2: Voice */}
            {step === 1 && (
                <div className="space-y-3">
                    <div>
                        <h3 className="text-sm font-semibold text-ink">2. Narrator &amp; NPC Voice (optional)</h3>
                        <p className="text-xs text-dim mt-0.5">
                            Pick how spoken narration is generated, or skip this step to keep the default.
                        </p>
                    </div>
                    <TtsConfigFields
                        draft={draft.tts}
                        presets={initialConfig.presets}
                        onChange={tts => setDraft(prev => ({ ...prev, tts }))}
                        testResult={testResults.tts ?? null}
                        testing={testingTarget === 'tts'}
                        onTest={() => void runTest('tts')}
                    />
                </div>
            )}

            {/* Step 3: Portraits */}
            {step === 2 && (
                <div className="space-y-3">
                    <div>
                        <h3 className="text-sm font-semibold text-ink">3. Portraits &amp; Scene Art (optional)</h3>
                        <p className="text-xs text-dim mt-0.5">
                            Generate character portraits, locations, and battle illustrations with a local GPU or ComfyUI.
                        </p>
                    </div>
                    <ImagesConfigFields
                        draft={draft.images}
                        presets={initialConfig.presets}
                        onChange={images => setDraft(prev => ({ ...prev, images }))}
                        testResult={testResults.images ?? null}
                        testing={testingTarget === 'images'}
                        onTest={() => void runTest('images')}
                    />
                </div>
            )}

            {/* Step 4: Review & Save */}
            {step === 3 && (
                <div className="space-y-4">
                    <div>
                        <h3 className="text-sm font-semibold text-ink">4. Review &amp; Save</h3>
                        <p className="text-xs text-dim mt-0.5">
                            Your settings will be validated and saved to <code className="text-ink/80">.env</code>.
                            {canRestart ? ' The server will restart automatically and reload this page.' : ' Restart the server afterwards to activate them.'}
                        </p>
                    </div>

                    <div className="rounded-xl border border-line bg-bg/50 divide-y divide-line text-xs">
                        <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                            <span className="text-dim font-medium">DM Model</span>
                            <span className="text-ink text-right font-mono">
                                {llmLabel}{draft.llm.model ? ` · ${draft.llm.model}` : ''}
                            </span>
                        </div>
                        {draft.llm.baseUrl && (
                            <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                                <span className="text-dim font-medium">LLM Endpoint</span>
                                <span className="text-ink text-right font-mono truncate max-w-[65%]">{draft.llm.baseUrl}</span>
                            </div>
                        )}
                        <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                            <span className="text-dim font-medium">Voice (TTS)</span>
                            <span className="text-ink text-right">
                                {ttsLabel}{draft.tts.voice ? ` (${draft.tts.voice})` : ''}
                            </span>
                        </div>
                        <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                            <span className="text-dim font-medium">Portraits &amp; Art</span>
                            <span className="text-ink text-right">
                                {imgLabel}
                                {draft.images.provider === 'local-gpu' && ` (${draft.images.model || 'z-image-turbo'})`}
                                {draft.images.provider === 'comfyui' && draft.images.comfyUrl && ` (${draft.images.comfyUrl})`}
                            </span>
                        </div>
                    </div>

                    {!canRestart && serverInfo?.unavailableReason && (
                        <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                            {serverInfo.unavailableReason}
                        </div>
                    )}

                    {restarting && (
                        <div role="status" className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200 flex items-center gap-2">
                            <Spinner size={15} />
                            <span>Restarting server and waiting for it to reconnect…</span>
                        </div>
                    )}

                    {saveDoneMessage && (
                        <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-100 flex items-center gap-2">
                            <IconCheck size={15} className="shrink-0 text-emerald-300" />
                            <span>{saveDoneMessage}</span>
                        </div>
                    )}

                    {saveError && (
                        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200 flex items-start gap-2">
                            <IconAlert size={15} className="shrink-0 mt-0.5 text-red-300" />
                            <span>{saveError}</span>
                        </div>
                    )}
                </div>
            )}

            {stepError && (
                <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200 flex items-start gap-2">
                    <IconAlert size={15} className="shrink-0 mt-0.5 text-red-300" />
                    <span>{stepError}</span>
                </div>
            )}

            {/* Wizard navigation footer */}
            <div className="pt-3 border-t border-line flex items-center justify-between gap-2">
                <div>
                    {step > 0 ? (
                        <Button tone="ghost" size="sm" disabled={saving || restarting} onClick={goBack}>
                            Back
                        </Button>
                    ) : (
                        <Button tone="ghost" size="sm" disabled={saving || restarting} onClick={onClose}>
                            Cancel
                        </Button>
                    )}
                </div>
                <div className="flex items-center gap-2">
                    {(step === 1 || step === 2) && (
                        <Button tone="ghost" size="sm" onClick={goNext}>
                            Skip
                        </Button>
                    )}
                    {step < 3 ? (
                        <Button tone="blue" size="sm" onClick={goNext}>
                            Next
                        </Button>
                    ) : saveDoneMessage && !canRestart ? (
                        <Button tone="neutral" size="sm" onClick={onClose}>
                            Done
                        </Button>
                    ) : (
                        <Button
                            tone="green"
                            size="sm"
                            busy={saving || restarting}
                            onClick={() => void handleSaveAndRestart()}
                        >
                            {restarting
                                ? 'Restarting…'
                                : saving
                                    ? 'Saving…'
                                    : canRestart
                                        ? 'Save & Restart'
                                        : 'Save settings'}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}

/**
 * App-wide setup wizard modal host (also probes `/api/config` on startup so
 * the Providers tab and StatusBanner know whether local setup is available).
 */
export function ProviderSetupWizardModal() {
    const open = useProviderWizardStore(s => s.open);
    const cached = useProviderConfigStore(s => s.cached);
    const [config, setConfig] = useState<ProviderConfigResponse | null>(cached);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        void probeProviderConfig();
        const unsubscribe = socket.onStateChange(() => {
            if (socket.state === 'open') void probeProviderConfig();
        });
        return unsubscribe;
    }, []);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        getProviderConfig()
            .then(cfg => {
                if (cancelled) return;
                if (!cfg) {
                    setError('Provider setup is only available from localhost or your local network.');
                    setConfig(null);
                } else {
                    setConfig(cfg);
                    useProviderConfigStore.setState({ available: true, cached: cfg });
                }
            })
            .catch(err => {
                if (!cancelled) setError((err as Error).message);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => { cancelled = true; };
    }, [open]);

    if (!open) return null;

    return (
        <Modal title="Set up AgenticDungeons" wide onClose={closeProviderWizard}>
            {loading && !config ? (
                <div role="status" className="py-12 flex items-center justify-center gap-2 text-xs text-dim">
                    <Spinner size={18} /> Loading current configuration…
                </div>
            ) : error || !config ? (
                <div className="space-y-3 py-3">
                    <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
                        {error ?? 'Provider configuration is unavailable on this server.'}
                    </div>
                    <div className="flex justify-end">
                        <Button tone="ghost" size="sm" onClick={closeProviderWizard}>Close</Button>
                    </div>
                </div>
            ) : (
                <ProviderSetupWizardContent initialConfig={config} onClose={closeProviderWizard} />
            )}
        </Modal>
    );
}
