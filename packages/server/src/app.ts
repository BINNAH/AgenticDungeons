/**
 * createGameServer: everything the game needs, as a router + WebSocket handler
 * a host can mount anywhere.
 *
 * Standalone, main.ts builds the options from environment settings. A host
 * app passes its own model binding, TTS, image provider,
 * and GPU hooks, mounts `router` under a path, and hands WebSocket upgrades
 * on its chosen path to `handleWebSocket`.
 */
import type { Server } from 'node:http';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Router } from 'express';
import { addCampaignDir, GameDB, type NpcBrain } from '@agentic-dungeons/engine';
import { Hub } from './hub';
import type { ImageProvider } from './images/comfyui';
import { PortraitService, type ImageHooks } from './images/service';
import type { LlmBinding } from './llm';
import { createLlmNpcBrain } from './npc-brain';
import { createRoutes } from './routes';
import { SessionStore } from './store';
import { AudioCache, type TtsProvider } from './tts';

export interface GameServerOptions {
    /** Folder for the database, portraits, and cached audio. */
    dataDir: string;
    /** SQLite file. Defaults to <dataDir>/game.db. */
    dbPath?: string;
    /** The DM's model. Null runs without a DM (campaign and character management still work). */
    llm: LlmBinding | null;
    /** Who decides NPC turns. Defaults to the DM's model; pass null for the built-in fallback only. */
    npcBrain?: NpcBrain | null;
    tts?: TtsProvider | null;
    images?: ImageProvider | null;
    /** Called around each portrait batch, e.g. to free a shared GPU for the image model. */
    imageHooks?: ImageHooks;
    /** Portrait width/height in pixels. */
    portraitSize?: number;
    /** Extra folders of campaign JSON files. */
    campaignDirs?: string[];
    /** Where `router` is mounted, for the audio and portrait links sent to clients. Default "/api". */
    mountPath?: string;
    /** Shown by GET /status. */
    describe?: { llm?: string; tts?: string; images?: string };
}

export interface GameServer {
    router: Router;
    /** Take a WebSocket that the host already upgraded. */
    handleWebSocket(ws: WebSocket): void;
    /** Convenience for standalone servers: accept upgrades on `path`. */
    attachWebSocket(server: Server, path?: string): void;
    db: GameDB;
    store: SessionStore;
    close(): void;
}

export function createGameServer(opts: GameServerOptions): GameServer {
    mkdirSync(opts.dataDir, { recursive: true });
    for (const dir of opts.campaignDirs ?? []) addCampaignDir(dir);

    const sqlite = new Database(opts.dbPath ?? join(opts.dataDir, 'game.db'));
    sqlite.pragma('journal_mode = WAL');
    const db = new GameDB(sqlite);
    const store = new SessionStore(sqlite);

    const mountPath = (opts.mountPath ?? '/api').replace(/\/+$/, '');
    const portraitDir = join(opts.dataDir, 'portraits');
    const audio = new AudioCache(join(opts.dataDir, 'tts'));
    const llm = opts.llm;
    const tts = opts.tts ?? null;
    const npcBrain = opts.npcBrain === undefined ? (llm ? createLlmNpcBrain(llm) : null) : opts.npcBrain;

    const portraitUrl = (filePath: string, version: number) =>
        `${mountPath}/portraits/${encodeURIComponent(basename(filePath))}${version ? `?v=${version}` : ''}`;
    const audioUrl = (file: string) => `${mountPath}/audio/${file}`;

    const hub = new Hub({ db, store, llm, npcBrain, tts, audio, audioUrl, portraitUrl });

    const portraits = new PortraitService({
        db, store, llm,
        images: opts.images ?? null,
        hooks: opts.imageHooks,
        dir: portraitDir,
        size: opts.portraitSize ?? 1024,
        emit: msg => hub.broadcastAll(msg),
    });

    const router = createRoutes({
        db, store, hub, portraits, tts, audio, audioUrl, portraitDir, portraitUrl,
        status: () => ({
            dm: llm ? { ready: true, model: opts.describe?.llm ?? llm.getModel().id } : { ready: false, hint: 'Set LLM_PROVIDER and LLM_MODEL to enable the DM.' },
            tts: tts ? { enabled: true, provider: opts.describe?.tts ?? tts.name, defaultVoice: tts.defaultVoice } : { enabled: false },
            images: opts.images ? { enabled: true, provider: opts.describe?.images ?? opts.images.name } : { enabled: false, hint: 'Set COMFYUI_URL to enable portraits.' },
        }),
    });

    return {
        router,
        db,
        store,
        handleWebSocket: ws => hub.handle(ws),
        attachWebSocket(server, path = '/ws') {
            const wss = new WebSocketServer({ noServer: true });
            server.on('upgrade', (req, socket, head) => {
                if (new URL(req.url ?? '/', 'http://x').pathname !== path) return;
                wss.handleUpgrade(req, socket, head, ws => hub.handle(ws));
            });
        },
        close() {
            hub.close();
            sqlite.close();
        },
    };
}
