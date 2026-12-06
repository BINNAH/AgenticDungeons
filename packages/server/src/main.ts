/**
 * Standalone server: `npm start` (Vite HMR + manual backend restarts) or
 * `npm run start:prod` (production build serving packages/web/dist).
 * Reads settings from the environment / .env, serves the API under /api,
 * the WebSocket on /ws, and the web UI.
 */
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createGameServer } from './app';
import { createProviderConfigRouter } from './config-env';
import { createComfyUi, type ImageProvider } from './images/comfyui';
import { createLocalGpuImages, DEFAULT_IMAGE_GPU_MODEL } from './images/local-gpu';
import {
    clearInstance, createShutdownToken, isLoopback, loopbackHostFor, SHUTDOWN_HEADER, SHUTDOWN_PATH,
    stopPreviousInstance, verifyShutdownToken, writeInstance,
} from './instance';
import { bindingFromSettings, type LlmBinding } from './llm';
import { createManagedLlama, type ManagedLlama } from './llama';
import { createHttpsSetupRouter, loadHttpsMaterial } from './local-https';
import { loadSettings } from './settings';
import { createServerControl } from './server-control';
import { llmStartupFailureHint, ModelStartup, probeLlmStartup } from './startup';
import type { TtsProvider } from './tts';
import { createKokoroTts, isKokoroAvailable } from './tts/kokoro';
import { createKokoroGpuTts } from './tts/kokoro-gpu';
import { createOpenAiTts } from './tts/openai';
import { createQwenTtsGpu, DEFAULT_QWEN_TTS_MODEL } from './tts/qwen-gpu';
import { createOpenAiStt, type SttProvider } from './stt';
import { createWhisperGpuStt, type WhisperGpuStt } from './stt/whisper-gpu';
import { attachViteDev, type ViteDevHandle } from './vite-dev';

try { process.loadEnvFile(); } catch { /* no .env file: use the environment as is */ }

const settings = loadSettings();
const httpsMaterial = settings.https ? loadHttpsMaterial(settings.https) : null;
await stopPreviousInstance(settings.dataDir);

let llm: LlmBinding | null = null;
let localLlama: ManagedLlama | null = null;
if (settings.llm) {
    try {
        llm = bindingFromSettings(settings.llm);
        localLlama = createManagedLlama(settings.llm, llm, settings.dataDir);
        if (localLlama) llm = localLlama.binding;
    } catch (err) {
        console.error(`✖ DM model: ${(err as Error).message}`);
        process.exit(1);
    }
}

const startup = new ModelStartup();
let llmProbeController: AbortController | null = null;
if (localLlama) {
    const local = localLlama;
    void startup.track({ id: 'llm', label: 'Dungeon Master', model: settings.llm!.model }, () => local.ready(),
        'The local DM model could not load. Check the llama.cpp log and local model settings, then restart the server.');
} else if (llm && settings.llm) {
    const dm = llm;
    const modelLabel = `${settings.llm.provider} / ${settings.llm.model}`;
    llmProbeController = new AbortController();
    const probeSignal = llmProbeController.signal;
    void startup.track(
        { id: 'llm', label: 'Dungeon Master', model: modelLabel },
        async update => {
            update('Sending test message…');
            return await probeLlmStartup(dm, { signal: probeSignal });
        },
        llmStartupFailureHint,
    );
}
const voiceFailure = 'Voice could not load. Check the server log, then update the voice provider in Settings and restart the server.';
let tts: TtsProvider | null = null;
let gpuTts: { ready(): Promise<'gpu' | 'fallback'>; close(): void } | null = null;
if (settings.tts.provider === 'kokoro') {
    const kokoro = await isKokoroAvailable() ? createKokoroTts({ voice: settings.tts.voice }) : null;
    tts = kokoro;
    void startup.track({ id: 'tts', label: 'Narration', model: 'Kokoro (CPU)' }, async () => {
        if (!kokoro) throw new Error('kokoro-js is not installed. Install kokoro-js or change TTS_PROVIDER.');
        await kokoro.ready();
    }, voiceFailure);
} else if (settings.tts.provider === 'kokoro-gpu') {
    const fallback = (await isKokoroAvailable()) ? createKokoroTts({ voice: settings.tts.voice }) : null;
    const gpu = createKokoroGpuTts({ port: settings.tts.port, voice: settings.tts.voice, fallback });
    tts = gpu;
    gpuTts = gpu;
    void startup.track({ id: 'tts', label: 'Narration', model: 'Kokoro (GPU)' }, async update => {
        if (await gpu.ready() === 'fallback') {
            update('Loading the fallback voice…');
            await fallback!.ready();
            return 'Ready · using Kokoro on CPU';
        }
    }, voiceFailure);
} else if (settings.tts.provider === 'qwen3-tts') {
    const fallback = (await isKokoroAvailable()) ? createKokoroTts() : null;
    const gpu = createQwenTtsGpu({
        port: settings.tts.port,
        voice: settings.tts.voice,
        model: settings.tts.model,
        fallback,
    });
    tts = gpu;
    gpuTts = gpu;
    void startup.track({ id: 'tts', label: 'Narration', model: settings.tts.model ?? DEFAULT_QWEN_TTS_MODEL }, async update => {
        if (await gpu.ready() === 'fallback') {
            update('Loading the fallback voice…');
            await fallback!.ready();
            return 'Ready · using Kokoro on CPU';
        }
    }, voiceFailure);
} else if (settings.tts.provider === 'openai-compatible') {
    tts = createOpenAiTts(settings.tts);
}

let stt: SttProvider | null = null;
let gpuStt: WhisperGpuStt | null = null;
if (settings.stt.provider === 'whisper-gpu') {
    gpuStt = createWhisperGpuStt(settings.stt);
    stt = gpuStt;
    const whisper = gpuStt;
    void startup.track({ id: 'stt', label: 'Speech recognition', model: settings.stt.model }, () => whisper.ready(),
        'Speech recognition could not load. Check the server log, then update the speech provider in Settings and restart the server.');
} else if (settings.stt.provider === 'openai-compatible') stt = createOpenAiStt(settings.stt);

let images: ImageProvider | null = null;
let closeImages: (() => void) | null = null;
let imageSummary: string | null = null;
let imageDescribe: string | undefined;

if (settings.images.provider === 'local-gpu') {
    const localGpu = createLocalGpuImages(settings.images);
    images = localGpu;
    closeImages = () => localGpu.close();
    imageSummary = `${localGpu.name} (${settings.images.freeAfter ? 'freed after each batch' : 'kept loaded'})`;
    imageDescribe = `Local GPU (${settings.images.model ?? 'z-image-turbo'})`;
    void startup.track({ id: 'images', label: 'Illustrations', model: settings.images.model ?? DEFAULT_IMAGE_GPU_MODEL }, async update => {
        await localGpu.ready(progress => update(progress.status));
    }, 'The image model could not load. Check the server log, then update the image provider in Settings and restart the server.');
} else if (settings.images.provider === 'comfyui') {
    const comfy = createComfyUi({ ...settings.images, logFile: join(settings.dataDir, 'comfyui.log') });
    images = comfy;
    closeImages = () => comfy.close();
    imageSummary = `${comfy.name} (${settings.images.freeAfter ? 'freed after each batch' : 'kept loaded'}${comfy.autoStart ? ', auto-start' : ''})`;
    imageDescribe = `ComfyUI at ${settings.images.url}`;
    const warmUp = !settings.images.freeAfter;
    void startup.track({ id: 'images', label: 'Illustrations', model: settings.images.checkpoint ?? 'ComfyUI workflow' }, async update => {
        update('Starting ComfyUI…');
        await comfy.ready();
        if (!warmUp) return;
        // The GPU is ours (the DM model runs elsewhere): load the image model now and
        // keep it loaded, so the first portrait or location picture comes quickly.
        const started = Date.now();
        update('Loading and warming up the image model…');
        await comfy.generate({
            prompt: 'a brass lantern on a wooden tavern table, fantasy painting', width: 512, height: 512,
            onProgress: progress => update(progress.totalSteps
                ? `Warming up the image model · ${progress.step ?? 0} / ${progress.totalSteps} steps`
                : progress.status),
        });
        console.log(`[images] image model loaded and warm (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    }, 'ComfyUI could not get ready. Check the server log and image provider settings, then restart the server.');
}

let boundHttpPort = settings.port;
let boundHttpsPort = settings.https?.port;

const game = createGameServer({
    dataDir: settings.dataDir,
    startup: startup.snapshot,
    llm,
    tts,
    stt,
    images,
    combatPictures: settings.combatPictures,
    arenaBackgrounds: settings.arenaBackgrounds,
    scenePictures: settings.scenePictures,
    campaignDirs: settings.campaignDirs,
    describe: {
        llm: settings.llm ? `${settings.llm.provider} / ${settings.llm.model}` : undefined,
        tts: settings.tts.provider,
        images: imageDescribe,
    },
    lan: {
        host: settings.host,
        httpPort: () => boundHttpPort,
        httpsPort: httpsMaterial && settings.https ? () => boundHttpsPort : undefined,
        isHttpsCovered: httpsMaterial ? ip => Boolean(httpsMaterial.certificate.checkIP(ip)) : undefined,
    },
});

const shutdownToken = createShutdownToken();
const app = express();
const supervised = process.env.AGENTIC_DUNGEONS_SUPERVISED === '1' && process.connected;
app.use('/api/server-control', createServerControl({
    restart: supervised ? () => process.send?.({ type: 'restart' }) : undefined,
    busy: () => game.busy,
}));
app.use('/api/config', createProviderConfigRouter({
    envPath: resolve('.env'),
    busy: () => game.busy,
}));
app.use('/api', game.router);
if (httpsMaterial && settings.https) app.use('/local-https', createHttpsSetupRouter(httpsMaterial, settings.https.port));

app.post(SHUTDOWN_PATH, (req, res) => {
    if (!isLoopback(req.socket.remoteAddress) || !verifyShutdownToken(shutdownToken, req.header(SHUTDOWN_HEADER))) {
        res.status(403).end();
        return;
    }
    res.setHeader('Connection', 'close');
    res.status(202).json({ ok: true });
    res.on('finish', () => shutdown('replaced by a new instance'));
});

const devMode = /^(1|true|yes|on)$/i.test(process.env.AGENTIC_DUNGEONS_DEV ?? '');
const backendAutoReload = process.env.AGENTIC_DUNGEONS_WATCH_BACKEND === '1';
const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));

const server = createServer(app);
game.attachWebSocket(server, '/ws');
const secureServer = httpsMaterial ? createHttpsServer({ key: httpsMaterial.key, cert: httpsMaterial.cert }, app) : null;
if (secureServer) game.attachWebSocket(secureServer, '/ws');
const listeners = secureServer ? [server, secureServer] : [server];

let viteDev: ViteDevHandle | null = null;
if (devMode) {
    try {
        viteDev = await attachViteDev({ app, server, secureServer });
    } catch (error) {
        console.error(`✖ Vite dev server failed to start: ${(error as Error).message}`);
        gpuTts?.close();
        gpuStt?.close();
        closeImages?.();
        game.close();
        process.exit(1);
    }
} else if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile('index.html', { root: webDist }));
}

function reportReady() {
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : settings.port;
    writeInstance(settings.dataDir, {
        pid: process.pid,
        port: boundPort,
        host: loopbackHostFor(settings.host),
        token: shutdownToken,
    });
    const lines = [
        `AgenticDungeons running at http://localhost:${boundPort}${devMode ? ` (dev mode: Vite HMR + ${backendAutoReload ? 'backend auto-reload' : 'manual backend restarts'})` : ''}`,
        devMode && !backendAutoReload ? '  Reload   : frontend edits are live; use Restart server to apply backend or .env changes.' : '',
        settings.https ? `  HTTPS    : https://localhost:${settings.https.port} (phone setup: http://<your LAN IP>:${boundPort}/local-https)` : '',
        `  DM model : ${settings.llm ? `${settings.llm.provider} / ${settings.llm.model}` : 'not set (LLM_PROVIDER, LLM_MODEL)'}`,
        `  Voice    : ${tts ? `${tts.name} (voice ${tts.defaultVoice})` : 'off'}`,
        `  Speech   : ${stt?.name ?? 'browser dictation'}`,
        `  Pictures : ${imageSummary ?? 'off (IMAGE_PROVIDER=local-gpu or COMFYUI_URL)'}`,
        `  Data     : ${settings.dataDir}`,
        !devMode && !existsSync(webDist) ? '  (Web UI not built yet; run `npm run build` for production, or `npm start` for dev mode.)' : '',
    ];
    console.log(lines.filter(Boolean).join('\n'));
}

let shuttingDown = false;
const shutdown = (reason?: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reason) console.log(`[server] shutting down (${reason})...`);
    clearInstance(settings.dataDir, process.pid);
    llmProbeController?.abort();
    localLlama?.close();
    gpuTts?.close();
    gpuStt?.close();
    closeImages?.();
    game.close();
    let remaining = listeners.length;
    const closeListeners = () => {
        for (const listener of listeners) {
            listener.close(() => { if (--remaining === 0) process.exit(exitCode); });
            listener.closeIdleConnections();
        }
    };
    if (viteDev) {
        void viteDev.close().catch(() => {}).finally(closeListeners);
    } else {
        closeListeners();
    }
    setTimeout(() => {
        for (const listener of listeners) listener.closeAllConnections();
        process.exit(exitCode);
    }, 2000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
if (supervised) {
    process.on('message', (message: { type?: string; reason?: string }) => {
        if (message?.type === 'shutdown') shutdown(message.reason);
    });
    process.on('disconnect', () => shutdown('launcher disconnected'));
}
process.on('exit', () => {
    clearInstance(settings.dataDir, process.pid);
    gpuTts?.close();
    gpuStt?.close();
    closeImages?.();
});

async function listen(listener: typeof server | NonNullable<typeof secureServer>, port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(port, settings.host, () => {
            listener.removeListener('error', reject);
            resolve();
        });
    });
}

try {
    if (secureServer && settings.https) {
        await listen(secureServer, settings.https.port);
        const httpsAddr = secureServer.address();
        if (typeof httpsAddr === 'object' && httpsAddr) boundHttpsPort = httpsAddr.port;
    }
    await listen(server, settings.port);
    const httpAddr = server.address();
    if (typeof httpAddr === 'object' && httpAddr) boundHttpPort = httpAddr.port;
    reportReady();
} catch (error) {
    console.error(`Could not listen for the game: ${(error as Error).message}. Check PORT and HTTPS_PORT, or stop the other app using those ports.`);
    shutdown('listener failed', 1);
}
