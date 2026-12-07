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
import type { Server as HttpsServer } from 'node:https';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Router } from 'express';
import { addCampaignDir, GameDB, type NpcBrain } from '@agentic-dungeons/engine';
import { Hub } from './hub';
import type { ImageProvider } from './images/comfyui';
import { LocationPictures } from './images/locations';
import { ArenaBackgrounds } from './images/arenas';
import { CombatPictures } from './images/combat';
import { ScenePictures } from './images/scene';
import { ImageQueue } from './images/queue';
import { PortraitService, type ImageHooks } from './images/service';
import { CampaignPortraitService } from './images/campaign-portraits';
import type { LlmBinding } from './llm';
import { buildLanStatus, type LanNetworkOptions } from './lan';
import { createLlmNpcBrain } from './npc-brain';
import { createRoutes } from './routes';
import { SessionStore } from './store';
import { AudioCache, type TtsProvider } from './tts';
import type { SttProvider } from './stt';
import type { StartupStatus } from './startup';

export interface GameServerOptions {
    /** Folder for the database, portraits, location pictures, and cached audio. */
    dataDir: string;
    /** SQLite file. Defaults to <dataDir>/game.db. */
    dbPath?: string;
    /** The DM's model. Null runs without a DM (campaign and character management still work). */
    llm: LlmBinding | null;
    /** Who decides NPC turns. Defaults to the DM's model; pass null for the built-in fallback only. */
    npcBrain?: NpcBrain | null;
    tts?: TtsProvider | null;
    stt?: SttProvider | null;
    images?: ImageProvider | null;
    /** Called around each batch of pictures, e.g. to free a shared GPU for the image model. */
    imageHooks?: ImageHooks;
    /** Portrait width/height in pixels. */
    portraitSize?: number;
    /** Paint the adventure's locations as the party explores (needs `images`). Default true. */
    locationPictures?: boolean;
    /** Location picture size in pixels. Default 1344×768. */
    locationPictureSize?: { width: number; height: number };
    /** Empty, location-aware battle backgrounds. Default true (needs `images`). */
    arenaBackgrounds?: boolean;
    /** Illustrate encounter openings, critical hits, and finishing blows. Default true (needs `images`). */
    combatPictures?: boolean;
    /** Combat picture size in pixels. Default 1344×768. */
    combatPictureSize?: { width: number; height: number };
    /** Let the DM paint custom illustrations via `generate_image`. Default true (needs `images`). */
    scenePictures?: boolean;
    /** Automatically illustrate memorable non-combat moments in the background. Default true (needs `scenePictures` + `llm`). */
    autoScenePictures?: boolean;
    /** Automatically paint portraits for AI-improvised characters on the spot. Default true (needs `images` + `llm`). */
    autoImprovisedPortraits?: boolean;
    /** Custom scene picture size in pixels. Default 1344×768. */
    scenePictureSize?: { width: number; height: number };
    /** Extra folders of campaign JSON files. */
    campaignDirs?: string[];
    /** Where `router` is mounted, for the audio and portrait links sent to clients. Default "/api". */
    mountPath?: string;
    /** Shown by GET /status. */
    describe?: { llm?: string; tts?: string; images?: string };
    /** Models being loaded by the host. Omit when the host has no startup work. */
    startup?: () => StartupStatus;
    /** Network ports/interfaces advertised in GET /status for LAN invite QR codes. */
    lan?: LanNetworkOptions;
}

export interface GameServer {
    router: Router;
    /** Take a WebSocket that the host already upgraded. */
    handleWebSocket(ws: WebSocket): void;
    /** Convenience for standalone servers: accept upgrades on `path`. */
    attachWebSocket(server: Server | HttpsServer, path?: string): void;
    db: GameDB;
    store: SessionStore;
    /** A DM turn is running or queued at any table. */
    readonly busy: boolean;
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
    const pictureDir = join(opts.dataDir, 'locations');
    const combatPictureDir = join(opts.dataDir, 'combat');
    const scenePictureDir = join(opts.dataDir, 'scenes');
    const arenaDir = join(opts.dataDir, 'arenas');
    const imageQueue = opts.images ? new ImageQueue(opts.images, opts.imageHooks) : undefined;
    const audio = new AudioCache(join(opts.dataDir, 'tts'));
    const llm = opts.llm;
    const tts = opts.tts ?? null;
    const npcBrain = opts.npcBrain === undefined ? (llm ? createLlmNpcBrain(llm) : null) : opts.npcBrain;

    const portraitUrl = (filePath: string, version: number) =>
        `${mountPath}/portraits/${encodeURIComponent(basename(filePath))}${version ? `?v=${version}` : ''}`;
    const audioUrl = (file: string) => `${mountPath}/audio/${file}`;
    const campaignAssetUrl = (templateId: string, assetPath: string) =>
        `${mountPath}/campaign-assets/${encodeURIComponent(templateId)}/${assetPath.split('/').map(encodeURIComponent).join('/')}`;

    const locationPictures = opts.images && opts.locationPictures !== false
        ? new LocationPictures({
            images: opts.images,
            llm,
            queue: imageQueue,
            dir: pictureDir,
            width: opts.locationPictureSize?.width ?? 1344,
            height: opts.locationPictureSize?.height ?? 768,
            urlFor: file => `${mountPath}/locations/${file}`,
            onReady: (templateId, locationId, url) => hub.locationPictureReady(templateId, locationId, url),
        })
        : null;

    const arenaBackgrounds = imageQueue && opts.arenaBackgrounds !== false ? new ArenaBackgrounds({
        store, queue: imageQueue, llm, dir: arenaDir,
        width: opts.locationPictureSize?.width ?? 1344, height: opts.locationPictureSize?.height ?? 768,
        urlFor: file => `${mountPath}/arena-backgrounds/${file}`,
        onUpdate: (sessionId, background) => hub.activeTable(sessionId)?.broadcast({ type: 'arena_background', sessionId, background }),
    }) : null;

    const combatPictures = imageQueue && opts.combatPictures !== false ? new CombatPictures({
        store, queue: imageQueue, llm, dir: combatPictureDir,
        portraitDir,
        arenaFileFor: arenaBackgrounds ? state => arenaBackgrounds.filePath(state) : undefined,
        width: opts.combatPictureSize?.width ?? 1344, height: opts.combatPictureSize?.height ?? 768,
        urlFor: file => `${mountPath}/combat-pictures/${file}`,
        onUpdate: (sessionId, picture) => hub.activeTable(sessionId)?.broadcast({ type: 'combat_picture', sessionId, picture }),
    }) : null;

    const scenePictures = imageQueue && opts.scenePictures !== false ? new ScenePictures({
        store, queue: imageQueue, llm, dir: scenePictureDir,
        portraitDir,
        locationFileFor: state => {
            if (locationPictures && state.templateId && state.currentLocationId) {
                const loc = locationPictures.filePath(state.templateId, state.currentLocationId);
                if (loc) return loc;
            }
            return arenaBackgrounds?.filePath(state) ?? null;
        },
        width: opts.scenePictureSize?.width ?? 1344, height: opts.scenePictureSize?.height ?? 768,
        urlFor: file => `${mountPath}/scene-pictures/${file}`,
        onUpdate: (sessionId, picture) => {
            const table = hub.activeTable(sessionId);
            if (picture.status === 'failed' && !picture.auto) table?.noteSceneFailure(picture);
            table?.broadcast({ type: 'scene_picture', sessionId, picture });
        },
    }) : null;

    let hub!: Hub;
    const campaignPortraits = new CampaignPortraitService({
        db, store, llm, images: opts.images ?? null, queue: imageQueue,
        dir: portraitDir, size: opts.portraitSize ?? 1024, portraitUrl, campaignAssetUrl,
        emit: msg => hub.broadcastAll(msg),
    });

    hub = new Hub({
        db, store, llm, npcBrain, tts, audio, audioUrl, portraitUrl, locationPictures, campaignAssetUrl, combatPictures, scenePictures, arenaBackgrounds,
        campaignPortraits,
        autoScenePictures: opts.autoScenePictures !== false,
        autoImprovisedPortraits: opts.autoImprovisedPortraits !== false,
    });

    const portraits = new PortraitService({
        db, store, llm,
        images: opts.images ?? null,
        queue: imageQueue,
        dir: portraitDir,
        size: opts.portraitSize ?? 1024,
        portraitUrl,
        emit: msg => hub.broadcastAll(msg),
    });

    const router = createRoutes({
        stt: opts.stt ?? null,
        db, store, hub, portraits, campaignPortraits, tts, audio, audioUrl, portraitDir, portraitUrl, pictureDir, combatPictureDir, scenePictureDir, arenaDir,
        pictureUrl: locationPictures?.url,
        campaignAssetUrl,
        status: () => ({
            startup: opts.startup?.() ?? { ready: true, models: [] },
            dm: llm ? { ready: true, model: opts.describe?.llm ?? llm.getModel().id } : { ready: false, hint: 'Set LLM_PROVIDER and LLM_MODEL to enable the DM.' },
            tts: tts ? { enabled: true, provider: opts.describe?.tts ?? tts.name, defaultVoice: tts.defaultVoice } : { enabled: false },
            stt: opts.stt ? { enabled: true, provider: opts.stt.name } : { enabled: false },
            images: opts.images ? { enabled: true, provider: opts.describe?.images ?? opts.images.name } : { enabled: false, hint: 'Set IMAGE_PROVIDER=local-gpu (or COMFYUI_URL) to enable portraits, location pictures, combat art, and DM scene illustrations.' },
            lan: buildLanStatus(opts.lan),
        }),
    });

    return {
        router,
        db,
        store,
        get busy() { return hub.busy; },
        handleWebSocket: ws => hub.handle(ws),
        attachWebSocket(server, path = '/ws') {
            const wss = new WebSocketServer({ noServer: true });
            server.on('upgrade', (req, socket, head) => {
                if (new URL(req.url ?? '/', 'http://x').pathname !== path) return;
                wss.handleUpgrade(req, socket, head, ws => hub.handle(ws));
            });
        },
        close() {
            campaignPortraits.close();
            arenaBackgrounds?.close();
            scenePictures?.close();
            combatPictures?.close();
            imageQueue?.close();
            hub.close();
            sqlite.close();
        },
    };
}
