import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
    createProviderConfigRouter,
    maskSecret,
    parseEnvFile,
    updateEnvContent,
    type ProviderConfigRouterOptions,
    type ProviderTestResult,
    type PublicProviderConfig,
} from '../src/config-env';

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
    while (servers.length) {
        const s = servers.pop()!;
        await new Promise<void>(resolve => s.close(() => resolve()));
    }
    while (tempDirs.length) {
        const dir = tempDirs.pop()!;
        rmSync(dir, { recursive: true, force: true });
    }
});

function makeTempEnv(initial?: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'ag-config-env-'));
    tempDirs.push(dir);
    const envPath = join(dir, '.env');
    if (initial !== undefined) writeFileSync(envPath, initial, 'utf8');
    return envPath;
}

async function startConfigServer(opts: ProviderConfigRouterOptions): Promise<string> {
    const app = express();
    app.use('/api/config', createProviderConfigRouter(opts));
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing server address');
    return `http://127.0.0.1:${addr.port}/api/config`;
}

async function startMockBackend(handler: express.RequestHandler): Promise<string> {
    const app = express();
    app.use(handler);
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing mock address');
    return `http://127.0.0.1:${addr.port}`;
}

describe('.env parsing and round-trip editing', () => {
    it('preserves comments, blank lines, and unrelated variables while updating, quoting, removing, and appending', () => {
        const initial = [
            '# Header comment',
            'PORT=3500',
            '',
            '# DM model section',
            'LLM_PROVIDER=anthropic',
            'LLM_MODEL=claude-sonnet-4-6',
            'ANTHROPIC_API_KEY=sk-ant-secret-1234',
            'UNRELATED_FLAG=keep-me # inline note',
            'OLD_REMOVED_KEY=drop-this',
            '',
        ].join('\n');

        const parsed = parseEnvFile(initial);
        expect(parsed).toEqual({
            PORT: '3500',
            LLM_PROVIDER: 'anthropic',
            LLM_MODEL: 'claude-sonnet-4-6',
            ANTHROPIC_API_KEY: 'sk-ant-secret-1234',
            UNRELATED_FLAG: 'keep-me',
            OLD_REMOVED_KEY: 'drop-this',
        });

        const updated = updateEnvContent(initial, {
            LLM_MODEL: 'claude-opus-4-6',
            OLD_REMOVED_KEY: null,
            COMFYUI_DIR: 'C:/My Apps/ComfyUI #local',
            TTS_PROVIDER: 'kokoro-gpu',
        });

        expect(updated).toContain('# Header comment');
        expect(updated).toContain('# DM model section');
        expect(updated).toContain('PORT=3500');
        expect(updated).toContain('UNRELATED_FLAG=keep-me # inline note');
        expect(updated).toContain('LLM_MODEL=claude-opus-4-6');
        expect(updated).not.toContain('OLD_REMOVED_KEY');
        expect(updated).toContain('COMFYUI_DIR="C:/My Apps/ComfyUI #local"');
        expect(updated).toContain('TTS_PROVIDER=kokoro-gpu');

        const reparsed = parseEnvFile(updated);
        expect(reparsed.PORT).toBe('3500');
        expect(reparsed.LLM_MODEL).toBe('claude-opus-4-6');
        expect(reparsed.UNRELATED_FLAG).toBe('keep-me');
        expect(reparsed.OLD_REMOVED_KEY).toBeUndefined();
        expect(reparsed.COMFYUI_DIR).toBe('C:/My Apps/ComfyUI #local');
        expect(reparsed.TTS_PROVIDER).toBe('kokoro-gpu');
    });

    it('masks secrets without exposing raw values', () => {
        expect(maskSecret(undefined)).toBeNull();
        expect(maskSecret('')).toBeNull();
        expect(maskSecret('tiny')).toBe('••••');
        expect(maskSecret('sk-ant-api03-abcdef1234')).toBe('sk-...1234');
        expect(maskSecret('AIzaSySuperSecretKey9876')).toBe('••••9876');
    });
});

describe('provider config HTTP router', () => {
    it('restores provider profiles and keeps credentials isolated across switches and restarts', async () => {
        const initial = [
            'LLM_PROVIDER=openrouter', 'LLM_MODEL=deepseek/deepseek-v4.1-flash',
            'LLM_API_KEY=sk-cloud-private-1234', 'LLM_CONTEXT_WINDOW=131072',
            'LLM_MAX_TOKENS=8192', 'TTS_PROVIDER=kokoro-gpu', 'CUSTOM_VAR=keep', '',
        ].join('\n');
        const envPath = makeTempEnv(initial);
        const staleProcessEnv = parseEnvFile(initial);
        let url = await startConfigServer({ envPath, getEnv: () => staleProcessEnv, busy: () => false });
        const save = async (llm: Record<string, unknown>) => {
            const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ llm }) });
            const raw = await response.text();
            expect(response.status, raw).toBe(200);
            expect(raw).not.toContain('sk-cloud-private-1234');
            expect(raw).not.toContain('local-private-key');
            return (JSON.parse(raw) as { config: PublicProviderConfig }).config;
        };
        const local = { provider: 'openai-compatible', model: 'qwen4-uncensored', baseUrl: 'http://localhost:8080/v1',
            contextWindow: 65536, reasoning: true, thinkingFormat: 'qwen4', keepApiKey: true };
        const first = await save(local);
        expect(first.llm.hasApiKey).toBe(false);
        expect(parseEnvFile(readFileSync(envPath, 'utf8')).LLM_API_KEY).toBeUndefined();
        expect(first.llmProfiles.openrouter).toMatchObject({ model: 'deepseek/deepseek-v4.1-flash', hasApiKey: true, contextWindow: 131072, reasoning: false, thinkingFormat: '', baseUrl: '' });

        // Reopen from disk, just like a restarted server; profiles must survive.
        url = await startConfigServer({ envPath, getEnv: () => ({}), busy: () => false });
        const cloud = await save({ provider: 'openrouter', model: first.llmProfiles.openrouter!.model, keepApiKey: true });
        expect(cloud.llm).toMatchObject({ hasApiKey: true, contextWindow: 131072, reasoning: false, thinkingFormat: '', baseUrl: '' });
        expect(parseEnvFile(readFileSync(envPath, 'utf8')).LLM_MAX_TOKENS).toBe('8192');
        expect(cloud.llmProfiles['openai-compatible']).toMatchObject({ model: 'qwen4-uncensored', baseUrl: local.baseUrl, contextWindow: 65536, reasoning: true, thinkingFormat: 'qwen4', hasApiKey: false });

        await save({ ...local, apiKey: 'local-private-key', keepApiKey: false });
        const cleared = await save({ ...local, clearApiKey: true });
        expect(cleared.llm.hasApiKey).toBe(false);
        expect(cleared.llmProfiles.openrouter!.hasApiKey).toBe(true);
        const restored = await save({ provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash', keepApiKey: true });
        expect(restored.llm.apiKeyPreview).toBe('sk-...1234');
        expect(readFileSync(envPath, 'utf8')).toContain('TTS_PROVIDER=kokoro-gpu');
        expect(readFileSync(envPath, 'utf8')).toContain('CUSTOM_VAR=keep');
    });

    it('shows an inactive provider key and discovers OpenRouter models using only its credential', async () => {
        const envPath = makeTempEnv('LLM_PROVIDER=openai-compatible\nLLM_MODEL=local-model\nLLM_BASE_URL=http://localhost:8080/v1\nLLM_API_KEY=local-secret\nOPENROUTER_API_KEY=cloud-secret\n');
        const requests: string[] = [];
        const modelIds = [...Array.from({ length: 70 }, (_, i) => `example/model-${i}`), 'deepseek/deepseek-v4.1-flash'];
        const url = await startConfigServer({ envPath, getEnv: () => ({}), busy: () => false,
            fetchFn: (async (input, init) => {
                requests.push(String(input));
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer cloud-secret');
                return Response.json(String(input).endsWith('/auth/key') ? { data: { label: 'test' } }
                    : { data: modelIds.map(id => ({ id })) });
            }) as typeof fetch,
        });
        const raw = await (await fetch(url)).text();
        expect(raw).not.toContain('cloud-secret');
        expect(raw).not.toContain('local-secret');
        expect((JSON.parse(raw) as PublicProviderConfig).llmProfiles.openrouter!.hasApiKey).toBe(true);
        const result = await (await fetch(`${url}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'llm', config: { provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash', keepApiKey: true } }),
        })).json() as ProviderTestResult;
        expect(result).toMatchObject({ ok: true, models: modelIds });
        expect(requests).toEqual(['https://openrouter.ai/api/v1/auth/key', 'https://openrouter.ai/api/v1/models']);

        // A different cloud provider must not borrow either saved key.
        const rejected = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ llm: { provider: 'anthropic', model: 'claude-sonnet-4-6', keepApiKey: true } }),
        });
        expect(rejected.status).toBe(400);
        expect(await rejected.text()).toContain('No API key for anthropic');
    });

    it('masks API keys on GET and keeps saved keys on PUT when masked or kept', async () => {
        const envPath = makeTempEnv([
            '# Keep this comment',
            'LLM_PROVIDER=anthropic',
            'LLM_MODEL=claude-sonnet-4-6',
            'ANTHROPIC_API_KEY=sk-ant-real-secret-9988',
            'TTS_PROVIDER=openai-compatible',
            'TTS_BASE_URL=http://localhost:8880/v1',
            'TTS_API_KEY=tts-secret-4321',
            'CUSTOM_VAR=stay',
            '',
        ].join('\n'));

        const url = await startConfigServer({
            envPath,
            getEnv: () => ({}),
            busy: () => false,
        });

        const getRes = await fetch(url);
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get('cache-control')).toBe('no-store');
        const rawText = await getRes.text();
        expect(rawText).not.toContain('sk-ant-real-secret-9988');
        expect(rawText).not.toContain('tts-secret-4321');

        const cfg = JSON.parse(rawText) as PublicProviderConfig;
        expect(cfg.llm.provider).toBe('anthropic');
        expect(cfg.llm.model).toBe('claude-sonnet-4-6');
        expect(cfg.llm.hasApiKey).toBe(true);
        expect(cfg.llm.apiKeyPreview).toBe('sk-...9988');
        expect(cfg.tts.hasApiKey).toBe(true);
        expect(cfg.tts.apiKeyPreview).toBe('tts...4321');
        expect(cfg.presets.llmProviders.some(p => p.id === 'openai-compatible')).toBe(true);
        expect(cfg.presets.imageModels.map(m => m.id)).toContain('z-image-turbo');

        // PUT sending back the masked placeholder and keepApiKey should keep existing secrets intact.
        const putRes = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                llm: {
                    provider: 'anthropic',
                    model: 'claude-opus-4-6',
                    apiKey: cfg.llm.apiKeyPreview,
                    keepApiKey: true,
                },
                tts: {
                    provider: 'openai-compatible',
                    baseUrl: 'http://localhost:8880/v1',
                    keepApiKey: true,
                },
            }),
        });
        expect(putRes.status).toBe(200);
        const savedDisk = readFileSync(envPath, 'utf8');
        expect(savedDisk).toContain('# Keep this comment');
        expect(savedDisk).toContain('CUSTOM_VAR=stay');
        expect(savedDisk).toContain('LLM_MODEL=claude-opus-4-6');
        expect(savedDisk).toContain('ANTHROPIC_API_KEY=sk-ant-real-secret-9988');
        expect(savedDisk).toContain('TTS_API_KEY=tts-secret-4321');

        // Explicit new key writes LLM_API_KEY; clearApiKey on TTS removes TTS_API_KEY.
        const replaceRes = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                llm: {
                    provider: 'anthropic',
                    model: 'claude-opus-4-6',
                    apiKey: 'sk-ant-brand-new-5566',
                },
                tts: {
                    provider: 'openai-compatible',
                    baseUrl: 'http://localhost:8880/v1',
                    apiKey: '',
                    clearApiKey: true,
                },
            }),
        });
        expect(replaceRes.status).toBe(200);
        const replacedBody = await replaceRes.json() as { ok: boolean; saved: boolean; config: PublicProviderConfig };
        expect(replacedBody.config.llm.apiKeyPreview).toBe('sk-...5566');
        expect(replacedBody.config.tts.hasApiKey).toBe(false);
        const updatedDisk = readFileSync(envPath, 'utf8');
        expect(updatedDisk).toContain('LLM_API_KEY=sk-ant-brand-new-5566');
        expect(updatedDisk).not.toContain('TTS_API_KEY');
    });

    it('rejects invalid configuration before writing to disk', async () => {
        const original = 'LLM_PROVIDER=openai-compatible\nLLM_BASE_URL=http://localhost:11434/v1\nLLM_MODEL=llama3.1\n';
        const envPath = makeTempEnv(original);
        const url = await startConfigServer({
            envPath,
            getEnv: () => ({}),
            busy: () => false,
        });

        // Missing API key for Anthropic
        const noKeyRes = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                llm: { provider: 'anthropic', model: 'claude-sonnet-4-6', clearApiKey: true },
            }),
        });
        expect(noKeyRes.status).toBe(400);
        expect(readFileSync(envPath, 'utf8')).toBe(original);

        // ComfyUI without URL
        const badComfy = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                images: { provider: 'comfyui', comfyUrl: '' },
            }),
        });
        expect(badComfy.status).toBe(400);
        expect(readFileSync(envPath, 'utf8')).toBe(original);

        // openai-compatible LLM without baseUrl
        const badLocal = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                llm: { provider: 'openai-compatible', model: 'qwen3', baseUrl: '' },
            }),
        });
        expect(badLocal.status).toBe(400);
        expect(readFileSync(envPath, 'utf8')).toBe(original);
    });

    it('rejects non-local/cross-origin requests with 403 and busy saves with 409', async () => {
        const envPath = makeTempEnv('TTS_PROVIDER=none\n');
        let busy = true;
        const url = await startConfigServer({
            envPath,
            getEnv: () => ({}),
            busy: () => busy,
        });

        const forbiddenGet = await fetch(url, { headers: { Origin: 'https://attacker.example' } });
        expect(forbiddenGet.status).toBe(403);
        expect(forbiddenGet.headers.get('cache-control')).toBe('no-store');

        const forbiddenPut = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' },
            body: JSON.stringify({ tts: { provider: 'kokoro' } }),
        });
        expect(forbiddenPut.status).toBe(403);

        const busyPut = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tts: { provider: 'kokoro' } }),
        });
        expect(busyPut.status).toBe(409);
        expect(readFileSync(envPath, 'utf8')).toBe('TTS_PROVIDER=none\n');

        busy = false;
        const okPut = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tts: { provider: 'kokoro' } }),
        });
        expect(okPut.status).toBe(200);
        expect(existsSync(envPath)).toBe(true);
        expect(readFileSync(envPath, 'utf8')).toContain('TTS_PROVIDER=kokoro');
    });

    it('runs connectivity tests against local mock HTTP servers', async () => {
        const mockBase = await startMockBackend((req, res) => {
            if (req.path === '/v1/models') {
                res.json({ data: [{ id: 'qwen3:14b' }, { id: 'llama3.3:70b' }] });
                return;
            }
            if (req.path === '/tts/v1/models') {
                if (req.header('authorization') !== 'Bearer secret-tts-key') {
                    res.status(401).json({ error: 'Unauthorized' });
                    return;
                }
                res.json({ data: [{ id: 'kokoro' }] });
                return;
            }
            if (req.path === '/system_stats') {
                res.json({ devices: [{ name: 'NVIDIA RTX 4090' }] });
                return;
            }
            res.status(404).end();
        });

        const envPath = makeTempEnv('TTS_API_KEY=secret-tts-key\n');
        const url = await startConfigServer({
            envPath,
            getEnv: () => ({}),
            busy: () => false,
            checkKokoro: async () => true,
            checkUv: async () => 'uv 0.7.0',
        });

        // 1. Local OpenAI-compatible LLM test discovers models
        const llmTest = await fetch(`${url}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                target: 'llm',
                config: {
                    provider: 'openai-compatible',
                    baseUrl: `${mockBase}/v1`,
                    model: 'qwen3:14b',
                },
            }),
        });
        expect(llmTest.status).toBe(200);
        const llmData = await llmTest.json() as ProviderTestResult;
        expect(llmData.ok).toBe(true);
        expect(llmData.models).toEqual(['qwen3:14b', 'llama3.3:70b']);

        // 2. OpenAI-compatible TTS test uses stored TTS_API_KEY from .env
        const ttsTest = await fetch(`${url}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                target: 'tts',
                config: {
                    provider: 'openai-compatible',
                    baseUrl: `${mockBase}/tts/v1`,
                    keepApiKey: true,
                },
            }),
        });
        const ttsData = await ttsTest.json() as ProviderTestResult;
        expect(ttsData.ok).toBe(true);

        // 3. Built-in Kokoro test
        const kokoroTest = await fetch(`${url}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'tts', config: { provider: 'kokoro' } }),
        });
        expect((await kokoroTest.json() as ProviderTestResult).ok).toBe(true);

        // 4. ComfyUI test checks /system_stats
        const comfyTest = await fetch(`${url}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                target: 'images',
                config: { provider: 'comfyui', comfyUrl: mockBase },
            }),
        });
        const comfyData = await comfyTest.json() as ProviderTestResult;
        expect(comfyData.ok).toBe(true);
        expect(comfyData.message).toContain('NVIDIA RTX 4090');

        // 5. Disabled images returns ok
        const noneImg = await fetch(`${url}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'images', config: { provider: 'none' } }),
        });
        const noneData = await noneImg.json() as ProviderTestResult;
        expect(noneData).toEqual({ ok: true, message: 'Portraits disabled.' });
    });
});
