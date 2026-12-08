/**
 * @agentic-dungeons/server — the AI Dungeon Master as a mountable server.
 *
 *   const game = createGameServer({ dataDir, llm, tts, images });
 *   app.use('/api/game', game.router);
 *   // WebSocket upgrades on your chosen path → game.handleWebSocket(ws)
 */
export { createGameServer, type GameServer, type GameServerOptions } from './app';
export type { CampaignPortrait } from './images/campaign-portraits';
export { llmStartupFailureHint, ModelStartup, probeLlmStartup, type LlmProbeOptions, type StartupModel, type StartupStatus } from './startup';
export { buildLanStatus, detectLanAddresses, type LanNetworkOptions, type LanStatus } from './lan';
export { bindingFromSettings, resolveApiKey, resolveModel, OPENAI_COMPATIBLE, type LlmBinding } from './llm';
export { loadSettings, type ServerSettings, type LlmSettings, type TtsSettings, type ImageSettings, type ImageOffloadSetting } from './settings';
export { createLlmNpcBrain } from './npc-brain';
export { AudioCache, NarrationChunker, SentenceChunker, speakable, voicedChunks, type NarrationChunking, type TtsProvider, type TtsSynthesizeOptions, type TtsVoice, type VoicedChunk } from './tts';
export { clampVoiceSpeed, composeVoiceInstructions, createVoiceCaster, DEFAULT_DM_STYLE, DM_VOICE_KEY, matchTemplateNpc, type ResolvedVoice, type VoiceCaster, type VoiceCasterOptions, type VoiceResolveOptions, type VoiceSettingsUpdate } from './tts/voices';
export { createKokoroTts, isKokoroAvailable } from './tts/kokoro';
export { createKokoroGpuTts, KOKORO_GPU_DIR, type KokoroGpuOptions, type KokoroGpuTts } from './tts/kokoro-gpu';
export { createQwenTtsGpu, DEFAULT_QWEN_TTS_MODEL, QWEN_TTS_GPU_DIR, type QwenTtsGpu, type QwenTtsGpuOptions } from './tts/qwen-gpu';
export { createOpenAiTts } from './tts/openai';
export { createOpenAiStt, type SttProvider, type TranscriptionRequest } from './stt';
export { createWhisperGpuStt, type WhisperGpuStt, type WhisperGpuOptions } from './stt/whisper-gpu';
export type { SttSettings } from './settings';
export { createComfyUi, fillWorkflow, resolveComfyCommand, DEFAULT_WORKFLOW_PATH, type ComfyCommand, type ComfyOptions, type ComfyUiProvider, type ImageProgress, type ImageProvider, type ImageRequest } from './images/comfyui';
export { createLocalGpuImages, DEFAULT_IMAGE_GPU_MODEL, DEFAULT_IMAGE_GPU_PORT, IMAGE_GPU_DIR, type ImageOffloadMode, type LocalGpuImageOptions, type LocalGpuImageProvider } from './images/local-gpu';
export type { ImageHooks } from './images/service';
export { toTranscript, type TranscriptEntry } from './prompt';
export type { ArenaBackground, ClientMessage, CombatPicture, InitiativePrompt, PictureProgress, PlayerRollPrompt, PublicVotePrompt, NarrationClip, RecordedThrow, RecordedThrowGesture, ScenePicture, ServerMessage, PlayerInfo, TurnCheckpointSummary } from './protocol';
export type { PlayerSpeech } from './tts/player-speech';
export { describeScene, describeStartLocation, type SceneView, type StartLocation } from './scene';
