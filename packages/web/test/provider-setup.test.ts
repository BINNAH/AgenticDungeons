// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getProviderConfig,
    saveProviderConfig,
    testProviderConfig,
    type ProviderConfigResponse,
} from '../src/lib/provider-config';

const mockState = vi.hoisted(() => {
    const loc = { pathname: '/', search: '', origin: 'http://localhost:3500', protocol: 'http:', host: 'localhost:3500' };
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            location: loc,
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: loc,
                history: { pushState: () => {}, replaceState: () => {} },
                scrollTo: () => {},
            },
        });
    }
    return {
        status: null as { dm: { ready: boolean; hint?: string }; tts: { enabled: boolean } } | null,
        statusError: null as string | null,
        toast: vi.fn(),
        campaignId: null as string | null,
        campaignName: '',
    };
});

vi.mock('../src/store/app', () => ({
    attempt: vi.fn(),
    useApp: (selector: (s: typeof mockState) => unknown) => selector(mockState),
}));

vi.mock('../src/store/play', () => ({
    browserPlayer: { unlock: vi.fn(), play: vi.fn(), stop: vi.fn() },
    myCharacterIds: () => [],
    usePlay: Object.assign(
        (selector: (s: { campaignId: string | null; campaignName: string; sessionId: null; ttsEnabled: boolean; party: []; players: []; refreshParty: () => void }) => unknown) =>
            selector({
                campaignId: mockState.campaignId,
                campaignName: mockState.campaignName,
                sessionId: null,
                ttsEnabled: false,
                party: [],
                players: [],
                refreshParty: () => {},
            }),
        {
            getState: () => ({ campaignId: mockState.campaignId }),
            setState: () => {},
        },
    ),
}));

import {
    draftFromConfig,
    draftToUpdate,
    llmDraftForProvider,
    LlmConfigFields,
    ProviderConfigForm,
    ProviderSetupWizardContent,
    setProviderConfigAvailability,
} from '../src/components/ProviderSetup';
import { SettingsModalContent } from '../src/components/SettingsModal';
import { StatusBanner } from '../src/components/shell';

const sampleConfig: ProviderConfigResponse = {
    llm: {
        provider: 'openai-compatible',
        model: 'qwen3:14b',
        baseUrl: 'http://localhost:11434/v1',
        hasApiKey: true,
        apiKeyPreview: 'sk-...1234',
        contextWindow: 32768,
        reasoning: false,
        thinkingFormat: 'qwen',
    },
    tts: {
        provider: 'kokoro',
        voice: 'af_heart',
        model: '',
        baseUrl: '',
        hasApiKey: false,
        apiKeyPreview: null,
        gpuPort: null,
    },
    images: {
        provider: 'local-gpu',
        model: 'z-image-turbo',
        quant: 'auto',
        offload: 'auto',
        freeAfter: true,
        comfyUrl: '',
        comfyDir: '',
        gpuPort: 3503,
        combatPictures: true,
        arenaBackgrounds: true,
        scenePictures: true,
    },
    presets: {
        llmProviders: [
            { id: 'anthropic', label: 'Anthropic (Claude)', description: 'Claude API', needsApiKey: true, defaultModel: 'claude-sonnet-4-6', exampleModels: ['claude-sonnet-4-6'] },
            { id: 'openai', label: 'OpenAI', description: 'OpenAI API', needsApiKey: true, defaultModel: 'gpt-4.1', exampleModels: ['gpt-4.1'] },
            { id: 'google', label: 'Google (Gemini)', description: 'Gemini API', needsApiKey: true, defaultModel: 'gemini-2.5-pro', exampleModels: ['gemini-2.5-pro'] },
            { id: 'openrouter', label: 'OpenRouter', description: 'OpenRouter API', needsApiKey: true, defaultModel: 'anthropic/claude-sonnet-4-6', exampleModels: ['anthropic/claude-sonnet-4-6'] },
            { id: 'openai-compatible', label: 'Local / OpenAI-compatible', description: 'Ollama, LM Studio, llama.cpp', needsApiKey: false, needsBaseUrl: true, defaultModel: '', exampleModels: [] },
        ],
        localServers: [
            { id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1', hint: 'Ollama' },
            { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', hint: 'LM Studio' },
            { id: 'llamacpp', label: 'llama.cpp', baseUrl: 'http://localhost:8080/v1', hint: 'llama.cpp' },
        ],
        ttsProviders: [
            { id: 'kokoro', label: 'Built-in Kokoro (CPU)', description: 'CPU voice', defaultVoice: 'af_heart' },
            { id: 'kokoro-gpu', label: 'Kokoro GPU (NVIDIA)', description: 'GPU Kokoro', defaultPort: 3501 },
            { id: 'qwen3-tts', label: 'Qwen3-TTS (NVIDIA GPU)', description: 'Expressive GPU voice', defaultPort: 3502 },
            { id: 'openai-compatible', label: 'OpenAI-compatible TTS', description: 'External TTS server' },
            { id: 'none', label: 'No voice', description: 'Voice off' },
        ],
        imageProviders: [
            { id: 'none', label: 'No pictures', description: 'Disable portraits' },
            { id: 'local-gpu', label: 'Local GPU (Built-in)', description: 'diffusers + SDNQ', defaultModel: 'z-image-turbo', defaultPort: 3503 },
            { id: 'comfyui', label: 'ComfyUI', description: 'External ComfyUI', defaultUrl: 'http://127.0.0.1:8188' },
        ],
        imageModels: [
            { id: 'z-image-turbo', label: 'Z-Image Turbo (4-bit)', description: '6 GB VRAM' },
            { id: 'flux2-klein-4b', label: 'FLUX.2 [klein] 4B', description: '5 GB VRAM' },
        ],
    },
};

const jsonResponse = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
    vi.unstubAllGlobals();
    setProviderConfigAvailability(null, null);
    mockState.status = null;
    mockState.statusError = null;
    mockState.campaignId = null;
});

describe('provider-config API client', () => {
    it('returns null on 403/404 and parsed config on 200', async () => {
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce(jsonResponse({ error: 'Local only' }, 403))
            .mockResolvedValueOnce(jsonResponse({ error: 'Not found' }, 404))
            .mockResolvedValueOnce(jsonResponse(sampleConfig, 200)));

        expect(await getProviderConfig()).toBeNull();
        expect(await getProviderConfig()).toBeNull();
        expect(await getProviderConfig()).toEqual(sampleConfig);
    });

    it('sends test requests and saves config updates with clear error surfacing', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(jsonResponse({ ok: true, message: 'Connected', models: ['qwen3:14b'] }))
            .mockResolvedValueOnce(jsonResponse({ ok: true, saved: true, config: sampleConfig }))
            .mockResolvedValueOnce(jsonResponse({ error: 'The DM is still taking a turn.' }, 409));
        vi.stubGlobal('fetch', fetchMock);

        const tested = await testProviderConfig({
            target: 'llm',
            config: { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'qwen3:14b' },
        });
        expect(tested).toEqual({ ok: true, message: 'Connected', models: ['qwen3:14b'] });
        expect(fetchMock.mock.calls[0]![0]).toBe('/api/config/test');

        const saved = await saveProviderConfig(draftToUpdate(draftFromConfig(sampleConfig)));
        expect(saved.ok).toBe(true);
        expect(fetchMock.mock.calls[1]![0]).toBe('/api/config');
        expect(fetchMock.mock.calls[1]![1].method).toBe('PUT');

        await expect(saveProviderConfig({ tts: { provider: 'none' } })).rejects.toThrow('The DM is still taking a turn.');
    });
});

describe('ProviderSetup draft serialization & UI rendering', () => {
    it('switches provider buttons both ways and remembers unsaved model choices', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const profiles = { 'openai-compatible': sampleConfig.llm,
            openrouter: { ...sampleConfig.llm, provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash',
                baseUrl: '', reasoning: false, thinkingFormat: '', apiKeyPreview: 'sk-...5678' } };
        function Form() {
            const [draft, setDraft] = useState(draftFromConfig(sampleConfig).llm);
            return createElement(LlmConfigFields, { draft, profiles, presets: sampleConfig.presets,
                onChange: setDraft, onTest: () => {}, testing: false, testResult: null });
        }
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const click = async (text: string) => {
            const button = [...container.querySelectorAll('button')].find(b => b.textContent?.startsWith(text));
            expect(button, text).toBeTruthy();
            await act(async () => button!.click());
        };
        const model = () => container.querySelector<HTMLInputElement>('input[type="text"]')!.value;
        try {
            await act(async () => root.render(createElement(Form)));
            await click('OpenRouter');
            expect(model()).toBe('deepseek/deepseek-v4.1-flash');
            expect(container.textContent).toContain('sk-...5678');
            await click('anthropic/claude-sonnet-4-6');
            await click('Local / OpenAI-compatible');
            expect(model()).toBe('qwen3:14b');
            expect(container.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe(sampleConfig.llm.baseUrl);
            expect(container.textContent).toContain('sk-...1234');
            await click('OpenRouter');
            expect(model()).toBe('anthropic/claude-sonnet-4-6');
            expect(container.textContent).toContain('sk-...5678');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('restores separate saved models and key status without copying local thinking settings', () => {
        const profiles = {
            'openai-compatible': { ...sampleConfig.llm, model: 'qwen4-uncensored', thinkingFormat: 'qwen4', reasoning: true },
            openrouter: { ...sampleConfig.llm, provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash',
                baseUrl: '', contextWindow: 131072, reasoning: false, thinkingFormat: '', apiKeyPreview: 'sk-...5678' },
        };
        const cloud = llmDraftForProvider('openrouter', sampleConfig.presets, profiles);
        expect(cloud).toMatchObject({ model: 'deepseek/deepseek-v4.1-flash', apiKey: '', keepApiKey: true,
            hasApiKey: true, apiKeyPreview: 'sk-...5678', contextWindow: '131072', reasoning: false, thinkingFormat: '', baseUrl: '' });
        expect(llmDraftForProvider('openai-compatible', sampleConfig.presets, profiles)).toMatchObject({
            model: 'qwen4-uncensored', baseUrl: sampleConfig.llm.baseUrl, thinkingFormat: 'qwen4', reasoning: true,
        });
        expect(llmDraftForProvider('anthropic', sampleConfig.presets, profiles)).toMatchObject({ apiKey: '', hasApiKey: false, model: 'claude-sonnet-4-6', baseUrl: '', thinkingFormat: '' });
        const html = renderToStaticMarkup(createElement(LlmConfigFields, { draft: cloud, presets: sampleConfig.presets,
            profiles, onChange: () => {}, onTest: () => {}, testing: false, testResult: null }));
        expect(html).toContain('deepseek/deepseek-v4.1-flash</button>');
        expect(html).toContain('sk-...5678');
    });

    it('preserves saved API keys by default and supports explicit replacement or clearing', () => {
        const draft = draftFromConfig(sampleConfig);
        const kept = draftToUpdate(draft);
        expect(kept.llm?.keepApiKey).toBe(true);
        expect(kept.llm?.apiKey).toBeUndefined();

        const replaced = draftToUpdate({
            ...draft,
            llm: { ...draft.llm, apiKey: 'sk-new-key', keepApiKey: false, clearApiKey: false },
        });
        expect(replaced.llm?.apiKey).toBe('sk-new-key');
        expect(replaced.llm?.keepApiKey).toBe(false);

        const cleared = draftToUpdate({
            ...draft,
            llm: { ...draft.llm, apiKey: '', keepApiKey: false, clearApiKey: true },
        });
        expect(cleared.llm?.clearApiKey).toBe(true);
    });

    it('renders the Providers settings form with LLM, local chips, masked key, TTS, and Images', () => {
        const html = renderToStaticMarkup(createElement(ProviderConfigForm, {
            initialConfig: sampleConfig,
            onLaunchWizard: () => {},
        }));
        expect(html).toContain('DM Model (LLM)');
        expect(html).toContain('Voice (TTS)');
        expect(html).toContain('Portraits &amp; Art (Images)');
        expect(html).toContain('Ollama');
        expect(html).toContain('LM Studio');
        expect(html).toContain('llama.cpp');
        expect(html).toContain('Keep saved key');
        expect(html).toContain('sk-...1234');
        expect(html).toContain('Test connection');
        expect(html).toContain('Setup wizard');
        expect(html).toContain('Save settings');
    });

    it('renders all 4 steps of the guided setup wizard cleanly', () => {
        const step1 = renderToStaticMarkup(createElement(ProviderSetupWizardContent, {
            initialConfig: sampleConfig,
            initialStep: 0,
            onClose: () => {},
        }));
        expect(step1).toContain('1. Choose your Dungeon Master model');
        expect(step1).toContain('Test connection');

        const step2 = renderToStaticMarkup(createElement(ProviderSetupWizardContent, {
            initialConfig: sampleConfig,
            initialStep: 1,
            onClose: () => {},
        }));
        expect(step2).toContain('2. Narrator &amp; NPC Voice');
        expect(step2).toContain('Skip');

        const step3 = renderToStaticMarkup(createElement(ProviderSetupWizardContent, {
            initialConfig: sampleConfig,
            initialStep: 2,
            onClose: () => {},
        }));
        expect(step3).toContain('3. Portraits &amp; Scene Art');
        expect(step3).toContain('Z-Image Turbo (4-bit)');

        const step4 = renderToStaticMarkup(createElement(ProviderSetupWizardContent, {
            initialConfig: sampleConfig,
            initialStep: 3,
            onClose: () => {},
        }));
        expect(step4).toContain('4. Review &amp; Save');
        expect(step4).toContain('qwen3:14b');
        expect(step4).toContain('Built-in Kokoro (CPU)');
        expect(step4).toContain('Local GPU (Built-in)');
    });

    it('shows the Providers tab in SettingsModal only when local config is available', () => {
        setProviderConfigAvailability(false, null);
        const hiddenHtml = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'providers',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(hiddenHtml).not.toContain('>Providers<');
        expect(hiddenHtml).toContain('DM and NPC voices');

        setProviderConfigAvailability(true, sampleConfig);
        const visibleHtml = renderToStaticMarkup(createElement(SettingsModalContent, {
            section: 'providers',
            onSection: () => {},
            onClose: () => {},
        }));
        expect(visibleHtml).toContain('Providers');
        expect(visibleHtml).toContain('DM Model (LLM)');
    });

    it('shows the Set up DM model CTA in StatusBanner when local config is available and falls back to .env otherwise', () => {
        mockState.status = {
            dm: { ready: false, hint: 'Set LLM_PROVIDER and LLM_MODEL.' },
            tts: { enabled: false },
        };

        setProviderConfigAvailability(false, null);
        const remoteHtml = renderToStaticMarkup(createElement(StatusBanner));
        expect(remoteHtml).toContain('Set LLM_PROVIDER and LLM_MODEL.');
        expect(remoteHtml).toContain('.env.example');
        expect(remoteHtml).not.toContain('Set up DM model');

        setProviderConfigAvailability(true, sampleConfig);
        const localHtml = renderToStaticMarkup(createElement(StatusBanner));
        expect(localHtml).toContain('Set up DM model');
        expect(localHtml).toContain('The Dungeon Master isn&#x27;t set up yet');
    });
});
