/**
 * REST API: campaigns, characters, sessions, reference data, media.
 * Live play (messages, streaming, claims) goes over the WebSocket; see hub.ts.
 */
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import {
    ALLY_CHATTINESS_MODES, applyLevelUp, CHARACTER_CREATION_NOTE, FIGHTING_STYLE_NOTE,
    getCreationClass, getFightingStyle, isAllyChattiness, isDiceAppearance,
    listArmor, listCampaignTemplates, listMonsters, listSpells, listWeapons,
    PartyMembershipError, resolveCampaignAsset, startCampaignFromTemplate,
    type Ability, type Character, type CharacterStats, type FightingStyle, type GameDB,
} from '@agentic-dungeons/engine';
import type { Hub } from './hub';
import type { PortraitService } from './images/service';
import type { CampaignPortraitService } from './images/campaign-portraits';
import { toTranscript } from './prompt';
import { campaignOpeningPrompts } from './opening-prompts';
import type { NarrationClip } from './protocol';
import { describeScene, describeStartLocation, type CampaignAssetUrl, type PictureUrl } from './scene';
import type { SessionStore } from './store';
import { buildWavHeader, parseWavPcm, SentenceChunker, voicedChunks, type AudioCache, type TtsProvider, type VoicedChunk } from './tts';
import { clampVoiceSpeed, composeVoiceInstructions, createVoiceCaster } from './tts/voices';
import type { SttProvider } from './stt';
import { transcriptionPrompt } from './stt/prompt';

export interface RouteDeps {
    db: GameDB;
    store: SessionStore;
    hub: Hub;
    portraits: PortraitService;
    campaignPortraits: CampaignPortraitService;
    tts: TtsProvider | null;
    stt?: SttProvider | null;
    audio: AudioCache;
    audioUrl(file: string): string;
    portraitDir: string;
    portraitUrl(filePath: string, version: number): string;
    /** Folder of location pictures. */
    pictureDir: string;
    combatPictureDir: string;
    scenePictureDir: string;
    arenaDir: string;
    /** A location's picture, when location pictures are on. */
    pictureUrl?: PictureUrl;
    /** A campaign-bundled image (NPC/monster portrait). */
    campaignAssetUrl?: CampaignAssetUrl;
    status(): unknown;
}

class HttpError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}

function requireText(value: unknown, field: string, max = 200): string {
    if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `"${field}" is required.`);
    return value.trim().slice(0, max);
}

function optionalText(value: unknown, max = 20_000): string | undefined {
    return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function optionalNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseStats(value: unknown): CharacterStats | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const v = value as Record<string, unknown>;
    const keys = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;
    if (!keys.every(k => typeof v[k] === 'number' && v[k] >= 1 && v[k] <= 30)) {
        throw new HttpError(400, '"stats" needs str, dex, con, int, wis, and cha, each a number from 1 to 30.');
    }
    return Object.fromEntries(keys.map(k => [k, v[k]])) as unknown as CharacterStats;
}

function parseFightingStyle(value: unknown): FightingStyle | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const style = getFightingStyle(value);
    if (!style) throw new HttpError(400, FIGHTING_STYLE_NOTE);
    return style;
}

export function createRoutes(deps: RouteDeps): Router {
    const { db, store, hub, portraits, tts, audio } = deps;
    const router = express.Router();
    router.use(express.json({ limit: '1mb' }));

    const withUrls = (c: Character) => {
        // Version the URL by when the image was made, so it only reloads when it changes.
        const main = c.portrait ? store.listPortraits(c.id).find(p => p.variant_key === 'main') : undefined;
        return {
            ...c,
            portraitUrl: c.portrait ? deps.portraitUrl(c.portrait, main?.created_at ?? 0) : null,
            portraitsGenerating: portraits.isRunning(c.id),
        };
    };

    const campaignOr404 = (id: string) => {
        const campaign = db.getCampaign(id);
        if (!campaign) throw new HttpError(404, 'Campaign not found.');
        return campaign;
    };
    const characterOr404 = (id: string) => {
        const character = db.getCharacter(id);
        if (!character) throw new HttpError(404, 'Character not found.');
        return character;
    };

    router.get('/status', (_req, res) => { res.json(deps.status()); });

    // ── Reference data ───────────────────────────────────────────

    router.get('/srd', (_req, res) => {
        res.json({ weapons: listWeapons(), armor: listArmor(), spells: listSpells(), monsters: listMonsters() });
    });

    router.get('/campaign-templates', (_req, res) => {
        res.json({
            templates: listCampaignTemplates().map(t => ({
                id: t.id, name: t.name, description: t.description,
                level_range: t.level_range, recommended_players: t.recommended_players ?? null,
            })),
        });
    });

    // ── Campaigns ────────────────────────────────────────────────

    router.get('/campaigns', (_req, res) => {
        res.json({
            campaigns: db.listCampaignsWithCharacters().map(c => ({
                ...c,
                characters: c.characters.map(withUrls),
                live: hub.liveForCampaign(c.id),
            })),
        });
    });

    // Called inside campaign creation's transaction: an explicitly requested move
    // either completes with the new campaign or leaves the original party intact.
    const leavePreviousCampaign = (characterId: string | undefined, previous: unknown) => {
        if (previous === undefined) return;
        const campaignId = requireText(previous, 'leaveCampaignId');
        if (!characterId) throw new HttpError(400, 'Choose a character before starting another campaign.');
        campaignOr404(campaignId);
        if (!db.getCampaignCharacters(campaignId).some(c => c.id === characterId)) {
            throw new HttpError(409, 'Your character’s campaign changed. Refresh the campaign list before starting another.');
        }
        if (store.listSessions(campaignId).some(s => hub.activeTable(s.id)?.busy)) {
            throw new HttpError(409, 'Wait for the DM to finish or stop the current turn before starting another campaign.');
        }
        db.removeCharacterFromCampaign(campaignId, characterId);
    };

    router.post('/campaigns', (req, res) => {
        const characterId = req.body?.characterId === undefined ? undefined : requireText(req.body.characterId, 'characterId');
        const campaign = db.connection.transaction(() => {
            leavePreviousCampaign(characterId, req.body?.leaveCampaignId);
            const created = db.createCampaign({
                name: requireText(req.body?.name, 'name'),
                setting: optionalText(req.body?.setting),
                dm_notes: optionalText(req.body?.dm_notes),
            });
            if (characterId) db.addCharacterToCampaign(created.id, characterId);
            return created;
        }).immediate();
        if (characterId) hub.broadcastAll({ type: 'character_updated', character: db.getCharacter(characterId)! });
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: campaign.id });
        res.status(201).json({ campaign });
    });

    router.post('/campaigns/from-template', (req, res) => {
        const templateId = requireText(req.body?.templateId, 'templateId');
        const characterId = req.body?.characterId === undefined ? undefined : requireText(req.body.characterId, 'characterId');
        const campaign = db.connection.transaction(() => {
            leavePreviousCampaign(characterId, req.body?.leaveCampaignId);
            const created = startCampaignFromTemplate(db, templateId);
            if (!created) throw new HttpError(404, `No campaign template "${templateId}". GET /campaign-templates lists them.`);
            if (characterId) db.addCharacterToCampaign(created.id, characterId);
            return created;
        }).immediate();
        if (characterId) hub.broadcastAll({ type: 'character_updated', character: db.getCharacter(characterId)! });
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: campaign.id });
        res.status(201).json({ campaign });
    });

    /** Sessions, each with how many players are at its table right now. */
    const sessionsOf = (campaignId: string) =>
        store.listSessions(campaignId).map(s => ({ ...s, online: hub.activeTable(s.id)?.onlineCount ?? 0 }));

    router.get('/campaigns/:id', (req, res) => {
        const campaign = campaignOr404(req.params.id);
        const gameState = db.loadGameState(campaign.id);
        res.json({
            campaign,
            characters: db.getCampaignCharacters(campaign.id).map(withUrls),
            sessions: sessionsOf(campaign.id),
            conversation: store.getCampaignConversation(campaign.id),
            live: hub.liveForCampaign(campaign.id),
            gameState,
            scene: describeScene(gameState, deps.pictureUrl, deps.campaignAssetUrl),
            tts: { enabled: db.isTtsEnabled(campaign.id), dmVoice: db.getDmVoiceSettings().voice },
            campaignPortraits: deps.campaignPortraits.list(campaign.id),
        });
    });

    router.get('/campaigns/:id/portraits', (req, res) => {
        campaignOr404(req.params.id);
        res.json({ portraits: deps.campaignPortraits.list(req.params.id) });
    });

    router.put('/campaigns/:id/portraits', (req, res) => {
        campaignOr404(req.params.id);
        const subject = requireText(req.body?.subject, 'subject');
        if (req.body?.enabled !== undefined && typeof req.body.enabled !== 'boolean') throw new HttpError(400, 'Portrait visibility must be true or false.');
        const appearance = req.body?.appearance === undefined ? undefined : requireText(req.body.appearance, 'appearance', 4000);
        try {
            res.json({ portraits: deps.campaignPortraits.update(req.params.id, subject, { appearance, enabled: req.body?.enabled }) });
        } catch (err) { throw new HttpError(400, (err as Error).message); }
    });

    router.post('/campaigns/:id/portraits', (req, res) => {
        campaignOr404(req.params.id);
        const subject = requireText(req.body?.subject, 'subject');
        const mode = req.body?.mode;
        if (mode !== 'preview' && mode !== 'full' && mode !== 'expressions') throw new HttpError(400, 'Choose a portrait, full set, or expressions.');
        try { deps.campaignPortraits.start(req.params.id, subject, mode); }
        catch (err) { throw new HttpError(400, (err as Error).message); }
        res.status(202).json({ started: true, mode });
    });

    router.put('/campaigns/:id', (req, res) => {
        campaignOr404(req.params.id);
        const campaign = db.updateCampaign(req.params.id, {
            name: typeof req.body?.name === 'string' ? requireText(req.body.name, 'name') : undefined,
            setting: optionalText(req.body?.setting),
            dm_notes: optionalText(req.body?.dm_notes),
        });
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: req.params.id });
        res.json({ campaign });
    });

    router.delete('/campaigns/:id', (req, res) => {
        campaignOr404(req.params.id);
        for (const s of store.listSessions(req.params.id)) hub.dropTable(s.id);
        db.deleteCampaign(req.params.id);
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: req.params.id });
        res.json({ ok: true });
    });

    router.post('/campaigns/:id/characters', (req, res) => {
        const campaign = campaignOr404(req.params.id);
        const character = characterOr404(requireText(req.body?.characterId, 'characterId'));
        db.connection.transaction(() => {
            const alreadyMember = db.getCampaignCharacters(campaign.id).some(c => c.id === character.id);
            db.addCharacterToCampaign(campaign.id, character.id);
            // The party's Add flow adds companions. Repeated requests keep existing control settings.
            if (!alreadyMember) db.setAutoCombat(campaign.id, character.id, true);
        }).immediate();
        hub.broadcastAll({ type: 'character_updated', character: db.getCharacter(character.id)! });
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: campaign.id });
        res.json({ characters: db.getCampaignCharacters(campaign.id).map(withUrls) });
    });

    router.delete('/campaigns/:id/characters/:characterId', (req, res) => {
        campaignOr404(req.params.id);
        if (store.listSessions(req.params.id).some(s => hub.activeTable(s.id)?.busy)) {
            throw new HttpError(409, 'Wait for the DM to finish or stop the current turn before removing a party member.');
        }
        db.removeCharacterFromCampaign(req.params.id, req.params.characterId);
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: req.params.id });
        res.json({ characters: db.getCampaignCharacters(req.params.id).map(withUrls) });
    });

    /** Make a party member an AI-controlled ally (their combat turns run automatically). */
    router.put('/campaigns/:id/characters/:characterId/ally', (req, res) => {
        db.setAutoCombat(req.params.id, req.params.characterId, !!req.body?.enabled);
        hub.broadcastAll({ type: 'campaigns_updated', campaignId: req.params.id });
        res.json({ characters: db.getCampaignCharacters(req.params.id).map(withUrls) });
    });

    /** Persist how chatty AI-controlled allies are for this campaign. */
    router.put('/campaigns/:id/ally-chattiness', (req, res) => {
        const campaign = campaignOr404(req.params.id);
        const chattiness = req.body?.chattiness;
        if (!isAllyChattiness(chattiness)) {
            throw new HttpError(400, `chattiness must be one of: ${ALLY_CHATTINESS_MODES.join(', ')}.`);
        }
        const state = db.loadGameState(campaign.id);
        state.allyChattiness = chattiness;
        db.saveGameState(campaign.id, state);
        const scene = describeScene(state, deps.pictureUrl, deps.campaignAssetUrl);
        for (const s of store.listSessions(campaign.id)) {
            hub.activeTable(s.id)?.broadcast({ type: 'game_state', state, scene });
        }
        res.json({ chattiness, gameState: state });
    });

    router.put('/campaigns/:id/tts', (req, res) => {
        campaignOr404(req.params.id);
        if (typeof req.body?.enabled === 'boolean') db.setTtsEnabled(req.params.id, req.body.enabled);
        if (req.body?.dmVoice !== undefined) {
            db.setDmVoiceSettings({ ...db.getDmVoiceSettings(), voice: optionalText(req.body.dmVoice, 100) || null });
        }
        res.json({ enabled: db.isTtsEnabled(req.params.id), dmVoice: db.getDmVoiceSettings().voice });
    });

    /** Read resolved voice settings (cast voice, speed, baseline style) for the DM or any NPC/PC. */
    router.get('/campaigns/:id/voice-settings', async (req, res) => {
        const campaign = campaignOr404(req.params.id);
        if (!tts) throw new HttpError(400, 'Voice is off on the server. Set TTS_PROVIDER in .env and restart.');
        const speaker = typeof req.query.speaker === 'string' && req.query.speaker.trim()
            ? req.query.speaker.trim()
            : null;
        const caster = createVoiceCaster(db, campaign.id, tts, { store });
        const resolved = await caster.resolve(speaker);
        res.json({
            ...resolved,
            isDm: resolved.speaker === null,
            defaultVoice: tts.defaultVoice,
            supportsInstructions: !!tts.supportsInstructions,
        });
    });

    /** Update shared DM voice/speed/style, or campaign-specific tuning for any NPC/PC. */
    router.put('/campaigns/:id/voice-settings', async (req, res) => {
        const campaign = campaignOr404(req.params.id);
        if (!tts) throw new HttpError(400, 'Voice is off on the server. Set TTS_PROVIDER in .env and restart.');
        const speaker = optionalText(req.body?.speaker, 100)?.trim() || null;
        const patch: { voice?: string | null; speed?: number | null; style?: string | null } = {};
        if (req.body?.voice !== undefined) {
            patch.voice = req.body.voice === null ? null : (optionalText(req.body.voice, 100)?.trim() || null);
        }
        if (req.body?.speed !== undefined) {
            if (req.body.speed === null) {
                patch.speed = null;
            } else {
                const n = Number(req.body.speed);
                if (!Number.isFinite(n) || n < 0.5 || n > 2.0) {
                    throw new HttpError(400, 'speed must be a number between 0.5 and 2.0.');
                }
                patch.speed = n;
            }
        }
        if (req.body?.style !== undefined) {
            patch.style = req.body.style === null ? null : (optionalText(req.body.style, 240) ?? '');
        }
        const caster = createVoiceCaster(db, campaign.id, tts, { store });
        const resolved = await caster.update(speaker, patch);
        res.json({
            ...resolved,
            isDm: resolved.speaker === null,
            defaultVoice: tts.defaultVoice,
            supportsInstructions: !!tts.supportsInstructions,
        });
    });

    /** Synthesize a short sample clip so the user can audition a voice, style, and speed. */
    router.post('/campaigns/:id/voice-preview', async (req, res) => {
        campaignOr404(req.params.id);
        if (!tts) throw new HttpError(400, 'Voice is off on the server. Set TTS_PROVIDER in .env and restart.');
        const voice = optionalText(req.body?.voice, 100)?.trim() || tts.defaultVoice;
        const style = optionalText(req.body?.style, 240)?.trim() || undefined;
        const sampleText = optionalText(req.body?.text, 300)?.trim()
            || 'The torchlight flickers across the ancient stone door. Something stirs in the dark.';
        const speed = clampVoiceSpeed(typeof req.body?.speed === 'number' ? req.body.speed : Number(req.body?.speed));
        const instructions = tts.supportsInstructions ? composeVoiceInstructions(style) : undefined;
        try {
            const file = await audio.narrate(tts, sampleText, voice, instructions ? { instructions } : undefined);
            res.json({ url: deps.audioUrl(file), speed });
        } catch (err) {
            throw new HttpError(502, `Could not preview that voice: ${(err as Error).message}`);
        }
    });

    /**
     * Voice DM text or a saved player message (in its seated character's
     * voice). Answers with one JSON line per clip
     * (`NarrationClip`) as soon as each is ready, so playback can start before
     * the whole message is done. Clips the live narration already made come
     * from the cache. Stops synthesizing if the client hangs up.
     */
    router.post('/campaigns/:id/narration', async (req, res) => {
        const campaign = campaignOr404(req.params.id);
        if (!tts) throw new HttpError(400, 'Voice is off on the server. Set TTS_PROVIDER in .env and restart.');
        let characterId: string | undefined;
        let contextText: string | undefined;
        let chunks: VoicedChunk[];
        if (req.body?.playerSpeechId !== undefined) {
            const saved = store.getPlayerSpeech(requireText(req.body.playerSpeechId, 'playerSpeechId', 100));
            if (!saved || store.getSession(saved.sessionId)?.campaign_id !== campaign.id) throw new HttpError(404, 'That player message is no longer available. Reopen the session.');
            if (!db.isTtsEnabled(campaign.id)) throw new HttpError(400, 'Enable voice in campaign settings to hear player messages.');
            const character = characterOr404(saved.characterId);
            characterId = character.id;
            chunks = [];
            // Player text is never interpreted as DM speaker markup.
            const chunker = new SentenceChunker(text => chunks.push({ text, speaker: character.name }));
            chunker.push(saved.text);
            chunker.flush();
        } else if (req.body?.speaker !== undefined) {
            if (!db.isTtsEnabled(campaign.id)) throw new HttpError(400, 'Enable voice in campaign settings to hear character voices.');
            const speaker = requireText(req.body.speaker, 'speaker', 100).trim();
            const spoken = requireText(req.body.text, 'text', 2000).trim();
            const direction = optionalText(req.body.direction, 120)?.trim() || undefined;
            const charId = optionalText(req.body.characterId, 100)?.trim() || undefined;
            if (charId) characterId = db.getCharacter(charId)?.id;
            chunks = [];
            const chunker = new SentenceChunker(text => chunks.push({ text, speaker, ...(direction ? { direction } : {}) }));
            chunker.push(spoken);
            chunker.flush();
        } else {
            contextText = requireText(req.body?.text, 'text', 20_000);
            chunks = voicedChunks(contextText, tts.synthesizeStream ? 'paragraph' : 'sentence');
        }
        const caster = createVoiceCaster(db, campaign.id, tts, { store });

        let gone = false;
        res.on('close', () => { gone = true; });
        let index = 0;
        let failure: Error | null = null;
        for (const { text, speaker, direction } of chunks) {
            if (gone) return;
            try {
                const resolved = await caster.resolve(
                    speaker,
                    direction,
                    characterId,
                    speaker && contextText ? { contextText } : undefined,
                );
                const narrated = await audio.narrateStream(
                    tts,
                    text,
                    resolved.voice,
                    resolved.instructions ? { instructions: resolved.instructions } : undefined,
                );
                const url = narrated.kind === 'file'
                    ? deps.audioUrl(narrated.file)
                    : deps.audioUrl(`live/${narrated.hash}`);
                const clip: NarrationClip = {
                    index: index++,
                    text,
                    url,
                    ...(speaker ? { speaker } : {}),
                    ...(resolved.speed !== 1 ? { speed: resolved.speed } : {}),
                };
                if (!res.headersSent) res.type('application/x-ndjson').set('Cache-Control', 'no-store');
                res.write(`${JSON.stringify(clip)}\n`);
                if (narrated.kind === 'live') await narrated.done;
            } catch (err) {
                failure = err as Error;
                console.warn(`[tts] replay chunk failed: ${failure.message}`);
            }
        }
        if (!res.headersSent && failure) throw new HttpError(502, `The voice couldn't read that: ${failure.message}`);
        res.end();
    });

    // ── Sessions ─────────────────────────────────────────────────

    router.post('/sessions/:id/transcribe', express.raw({ type: ['audio/webm', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4'], limit: '16mb' }), async (req, res) => {
        const session = store.getSession(req.params.id);
        if (!session?.campaign_id) throw new HttpError(404, 'Session or campaign not found. Reopen your campaign.');
        campaignOr404(session.campaign_id);
        if (!deps.stt) throw new HttpError(503, 'Server transcription is off. Set STT_PROVIDER, or reload to use browser dictation.');
        const mimeType = req.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (!['audio/webm', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4'].includes(mimeType)) {
            throw new HttpError(415, 'Send audio/webm or audio/wav recording bytes (OGG and MP4 are also supported).');
        }
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No audio received. Record a message and try again.');
        const abort = new AbortController();
        const disconnected = () => { if (!res.writableEnded) abort.abort(); };
        res.on('close', disconnected);
        try {
            const text = await deps.stt.transcribe({ audio: req.body, mimeType, prompt: transcriptionPrompt(db, session.campaign_id), signal: abort.signal });
            res.set('Cache-Control', 'no-store').json({ text });
        } catch (error) {
            if (abort.signal.aborted) return;
            throw new HttpError(502, `Transcription failed. ${(error as Error).message} Try the mic again or type your message.`);
        } finally { res.off('close', disconnected); }
    });

    router.get('/campaigns/:id/sessions', (req, res) => {
        campaignOr404(req.params.id);
        res.json({ sessions: sessionsOf(req.params.id) });
    });

    router.post('/campaigns/:id/sessions', (req, res) => {
        const campaign = campaignOr404(req.params.id);
        const title = optionalText(req.body?.title, 200)?.trim() || campaign.name;
        const startLocation = db.loadGameState(campaign.id).currentLocationId ?? null;
        const { session, created } = store.openCampaignConversation(campaign.id, title, startLocation);
        if (created) db.updateCampaign(campaign.id, {}); // bump updated_at
        res.status(created ? 201 : 200).json({ session });
    });

    router.get('/sessions/:id', (req, res) => {
        const session = store.getSession(req.params.id);
        if (!session) throw new HttpError(404, 'Session not found.');
        const { messages, ...summary } = session;
        const startLocation = session.campaign_id
            ? describeStartLocation(db.loadGameState(session.campaign_id), session.start_location)
            : null;
        res.json({ session: summary, transcript: toTranscript(messages, store.listPlayerSpeech(session.id)), busy: hub.activeTable(session.id)?.busy ?? false,
            startLocation,
            openingPrompts: session.campaign_id ? campaignOpeningPrompts(db, store, session.campaign_id) : [],
            arenaBackgrounds: store.listArenaBackgrounds(session.id).map(p => ({
                toolCallId: p.toolCallId, location: p.location, status: p.status,
                url: p.status === 'ready' ? `${req.baseUrl}/arena-backgrounds/${p.file}` : null,
            })),
            combatPictures: store.listCombatPictures(session.id).map(p => ({
                toolCallId: p.toolCallId, eventIndex: p.eventIndex, kind: p.kind, caption: p.caption, status: p.status,
                url: p.status === 'ready' ? `${req.baseUrl}/combat-pictures/${p.file}` : null,
            })),
            scenePictures: store.listScenePictures(session.id).map(p => ({
                toolCallId: p.toolCallId, caption: p.caption, status: p.status,
                url: p.status === 'ready' ? `${req.baseUrl}/scene-pictures/${p.file}` : null,
                ...(p.error ? { error: p.error } : {}),
                ...(p.messageIndex !== undefined ? { messageIndex: p.messageIndex } : {}),
                ...(p.auto ? { auto: p.auto } : {}),
            })) });
    });

    router.put('/sessions/:id', (req, res) => {
        if (!store.getSession(req.params.id)) throw new HttpError(404, 'Session not found.');
        store.renameSession(req.params.id, requireText(req.body?.title, 'title'));
        res.json({ ok: true });
    });

    router.delete('/sessions/:id', (req, res) => {
        hub.dropTable(req.params.id);
        res.json({ ok: store.deleteSession(req.params.id) });
    });

    // ── Characters ───────────────────────────────────────────────

    router.get('/characters', (_req, res) => {
        res.json({ characters: db.listCharacters().map(withUrls) });
    });

    router.post('/characters', (req, res) => {
        const b = req.body ?? {};
        const charClass = getCreationClass(b.class);
        if (!charClass) throw new HttpError(400, CHARACTER_CREATION_NOTE);
        const character = db.createCharacter({
            name: requireText(b.name, 'name', 60),
            gender: optionalText(b.gender, 40)?.trim() || undefined,
            race: optionalText(b.race, 60),
            class: charClass,
            level: optionalNumber(b.level),
            backstory: optionalText(b.backstory),
            appearance: optionalText(b.appearance, 2000),
            stats: parseStats(b.stats),
            hp_max: optionalNumber(b.hp_max),
            ac: optionalNumber(b.ac),
            fighting_style: parseFightingStyle(b.fighting_style),
        });
        res.status(201).json({ character: withUrls(character) });
    });

    router.get('/characters/:id', (req, res) => {
        const character = characterOr404(req.params.id);
        res.json({
            character: withUrls(character),
            portraits: store.listPortraits(character.id).map(p => ({
                key: p.variant_key, label: p.description, url: deps.portraitUrl(p.file_path, p.created_at),
            })),
        });
    });

    router.put('/characters/:id', (req, res) => {
        const existing = characterOr404(req.params.id);
        const b = req.body ?? {};
        const appearance = optionalText(b.appearance, 2000);
        const gender = b.gender === null ? null : typeof b.gender === 'string' ? (b.gender.trim().slice(0, 40) || null) : undefined;
        const charClass = b.class === undefined ? undefined : getCreationClass(b.class);
        // Preserve legacy classes on ordinary edits, but don't introduce a new
        // unsupported class through the edit form or a direct API request.
        const sameClass = typeof b.class === 'string' && b.class.trim().toLowerCase() === (existing.class ?? '').trim().toLowerCase();
        if (b.class !== undefined && !sameClass && !charClass) throw new HttpError(400, CHARACTER_CREATION_NOTE);
        const lookChanged = (appearance !== undefined && appearance !== existing.appearance)
            || (gender !== undefined && gender !== existing.gender);
        const character = db.updateCharacter(existing.id, {
            name: typeof b.name === 'string' ? requireText(b.name, 'name', 60) : undefined,
            gender,
            race: optionalText(b.race, 60),
            class: sameClass ? undefined : charClass,
            level: optionalNumber(b.level),
            backstory: optionalText(b.backstory),
            appearance,
            // A new description or gender means the pinned-down look is stale.
            appearance_expanded: lookChanged ? null : undefined,
            stats: parseStats(b.stats),
            hp_max: optionalNumber(b.hp_max),
            ac: optionalNumber(b.ac),
            fighting_style: parseFightingStyle(b.fighting_style),
        });
        if (character) hub.broadcastAll({ type: 'character_updated', character });
        res.json({ character: character && withUrls(character) });
    });

    router.delete('/characters/:id', (req, res) => {
        characterOr404(req.params.id);
        db.deleteCharacter(req.params.id);
        res.json({ ok: true });
    });

    router.put('/characters/:id/dice-appearance', (req, res) => {
        characterOr404(req.params.id);
        if (!isDiceAppearance(req.body)) throw new HttpError(400, 'Choose a dice color and background from the available styles.');
        const character = db.setCharacterDiceAppearance(req.params.id, req.body)!;
        hub.broadcastAll({ type: 'character_updated', character });
        res.json({ character: withUrls(character) });
    });

    router.put('/characters/:id/voice', (req, res) => {
        characterOr404(req.params.id);
        db.setCharacterVoice(req.params.id, optionalText(req.body?.voice, 100) || null);
        res.json({ character: withUrls(db.getCharacter(req.params.id)!) });
    });

    router.post('/characters/:id/level-up', (req, res) => {
        const existing = characterOr404(req.params.id);
        const b = req.body ?? {};

        const hpMethodRaw = b.hp_method;
        if (hpMethodRaw !== undefined && hpMethodRaw !== 'average' && hpMethodRaw !== 'roll') {
            throw new HttpError(400, 'hp_method must be "average" or "roll".');
        }
        const hpMethod: 'average' | 'roll' = hpMethodRaw ?? 'average';

        let abilityIncreases: Partial<Record<Ability, number>> | undefined;
        if (b.ability_increases !== undefined && b.ability_increases !== null) {
            if (typeof b.ability_increases !== 'object' || Array.isArray(b.ability_increases)) {
                throw new HttpError(400, 'ability_increases must be an object of ability keys to numbers.');
            }
            abilityIncreases = {};
            for (const [k, v] of Object.entries(b.ability_increases as Record<string, unknown>)) {
                if (typeof v !== 'number' || !Number.isFinite(v)) {
                    throw new HttpError(400, `ability_increases.${k} must be a number.`);
                }
                abilityIncreases[k as Ability] = v;
            }
        }

        const parseStringList = (val: unknown, field: string): string[] | undefined => {
            if (val === undefined || val === null) return undefined;
            if (!Array.isArray(val) || val.some(v => typeof v !== 'string')) {
                throw new HttpError(400, `${field} must be an array of strings.`);
            }
            return val as string[];
        };
        const newSpells = parseStringList(b.new_spells, 'new_spells');
        const newCantrips = parseStringList(b.new_cantrips, 'new_cantrips');

        // Block leveling while the character is in an active combat.
        const campaignId = optionalText(b.campaign_id, 100);
        if (campaignId) {
            const gs = db.getGameState(campaignId);
            if (gs?.combat?.active) {
                throw new HttpError(400, 'Can\'t level up during combat! Finish the fight first.');
            }
        } else {
            for (const camp of db.listCampaignsWithCharacters()) {
                if (!camp.characters.some(c => c.id === existing.id && c.is_active)) continue;
                if (db.getGameState(camp.id)?.combat?.active) {
                    throw new HttpError(400, `Can't level up while ${existing.name} is in active combat in "${camp.name}". Finish the fight first.`);
                }
            }
        }

        const outcome = applyLevelUp(db, existing.id, { hpMethod, abilityIncreases, newSpells, newCantrips });
        if (!outcome.ok) throw new HttpError(400, outcome.error);

        hub.broadcastAll({ type: 'character_updated', character: outcome.character });
        res.json({ character: withUrls(outcome.character), summary: outcome.summary, text: outcome.text });
    });

    /** Start portrait generation: "preview" = main portrait only, "full" = main + expressions. Progress arrives over the WebSocket. */
    router.post('/characters/:id/portraits', (req, res) => {
        const mode = req.body?.mode === 'full' ? 'full' : req.body?.mode === 'expressions' ? 'expressions' : 'preview';
        try {
            portraits.start(req.params.id, mode);
        } catch (err) {
            throw new HttpError(400, (err as Error).message);
        }
        res.status(202).json({ started: true, mode });
    });

    // ── Media ────────────────────────────────────────────────────

    const sendImmutableFile = (res: Response, next: NextFunction, filePath: string, contentType: string) => {
        res.type(contentType).set('Cache-Control', 'public, max-age=31536000, immutable');
        res.sendFile(resolve(filePath), err => {
            if (err && !res.headersSent) next(err);
        });
    };

    router.get('/portraits/:file', (req, res, next) => {
        const file = basename(req.params.file);
        const path = join(deps.portraitDir, file);
        if (!/^[\w.-]+\.png$/.test(file) || !existsSync(path)) throw new HttpError(404, 'Portrait not found.');
        sendImmutableFile(res, next, path, 'png');
    });

    router.get('/locations/:file', (req, res, next) => {
        const file = basename(req.params.file);
        const path = join(deps.pictureDir, file);
        if (!/^location-[0-9a-f]+\.png$/.test(file) || !existsSync(path)) throw new HttpError(404, 'Picture not found.');
        // The name is a hash of what was painted, so it never changes.
        sendImmutableFile(res, next, path, 'png');
    });

    router.get('/arena-backgrounds/:file', (req, res, next) => {
        const file = req.params.file;
        if (!/^arena-[0-9a-f]{24}\.png$/.test(file)) throw new HttpError(404, 'Background not found.');
        const path = join(deps.arenaDir, file);
        if (!existsSync(path)) throw new HttpError(404, 'Background not found.');
        sendImmutableFile(res, next, path, 'png');
    });

    router.get('/combat-pictures/:file', (req, res, next) => {
        const file = req.params.file;
        if (!/^combat-[0-9a-f-]{36}\.png$/.test(file)) throw new HttpError(404, 'Picture not found.');
        const path = join(deps.combatPictureDir, file);
        if (!existsSync(path)) throw new HttpError(404, 'Picture not found.');
        sendImmutableFile(res, next, path, 'png');
    });

    router.get('/scene-pictures/:file', (req, res, next) => {
        const file = req.params.file;
        if (!/^scene-[0-9a-f-]{36}\.png$/.test(file)) throw new HttpError(404, 'Picture not found.');
        const path = join(deps.scenePictureDir, file);
        if (!existsSync(path)) throw new HttpError(404, 'Picture not found.');
        sendImmutableFile(res, next, path, 'png');
    });

    router.get(/^\/campaign-assets\/([^/]+)\/(.+)$/, (req, res, next) => {
        let templateId: string;
        let assetPath: string;
        try {
            templateId = decodeURIComponent(req.params[0] ?? '');
            assetPath = (req.params[1] ?? '').split('/').map(decodeURIComponent).join('/');
        } catch {
            throw new HttpError(404, 'Campaign asset not found.');
        }
        const path = resolveCampaignAsset(templateId, assetPath);
        if (!path) throw new HttpError(404, 'Campaign asset not found.');
        sendImmutableFile(res, next, path, extname(path).slice(1).toLowerCase());
    });

    router.get('/voices', async (_req, res) => {
        if (!tts) return void res.json({ voices: [], enabled: false });
        res.json({ voices: await tts.listVoices(), defaultVoice: tts.defaultVoice, enabled: true });
    });

    router.get('/audio/live/:hash', (req, res, next) => {
        const hit = audio.resolveLive(req.params.hash);
        if (!hit) throw new HttpError(404, 'Audio not found.');
        const asWav = req.query.format === 'wav';
        if (hit.kind === 'wav') {
            if (asWav) {
                sendImmutableFile(res, next, hit.path, 'audio/wav');
                return;
            }
            const parsed = parseWavPcm(readFileSync(hit.path));
            if (!parsed) throw new HttpError(500, 'Cached audio is invalid.');
            res.set({
                'Content-Type': 'audio/pcm',
                'X-Sample-Rate': String(parsed.sampleRate),
                'X-Channels': String(parsed.channels),
                'X-Sample-Format': 's16le',
                'Cache-Control': 'public, max-age=31536000, immutable',
            });
            res.send(parsed.pcm);
            return;
        }
        const { stream } = hit;
        if (asWav) {
            res.set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
            res.flushHeaders();
            res.write(buildWavHeader(null, stream.sampleRate, stream.channels));
        } else {
            res.set({
                'Content-Type': 'audio/pcm',
                'X-Sample-Rate': String(stream.sampleRate),
                'X-Channels': String(stream.channels),
                'X-Sample-Format': 's16le',
                'Cache-Control': 'no-store',
            });
            res.flushHeaders();
        }
        const unsubscribe = stream.subscribe({
            onChunk: chunk => { if (!res.writableEnded) res.write(chunk); },
            onEnd: () => { if (!res.writableEnded) res.end(); },
            onError: err => { if (!res.writableEnded) res.destroy(err); },
        });
        res.on('close', unsubscribe);
    });

    router.get('/audio/:file', (req, res, next) => {
        const hit = audio.resolveFile(req.params.file);
        if (!hit) throw new HttpError(404, 'Audio not found.');
        sendImmutableFile(res, next, hit.path, hit.contentType);
    });

    router.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
        const status = (err as Error & { type?: string }).type === 'entity.too.large' ? 413 : err instanceof HttpError ? err.status : err instanceof PartyMembershipError ? 409 : 500;
        if (status === 500) console.error('[api]', err);
        res.status(status).json({ error: err.message });
    });

    return router;
}
