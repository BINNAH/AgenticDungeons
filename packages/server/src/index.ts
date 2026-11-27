/**
 * @agentic-dnd/server — the AI Dungeon Master as a mountable server.
 *
 *   const dnd = createDndServer({ dataDir, llm, tts, images });
 *   app.use('/api/dnd', dnd.router);
 *   // WebSocket upgrades on your chosen path → dnd.handleWebSocket(ws)
 */
export { createDndServer, type DndServer, type DndServerOptions } from './app';
export { bindingFromSettings, resolveApiKey, resolveModel, OPENAI_COMPATIBLE, type LlmBinding } from './llm';
export { loadSettings, type ServerSettings, type LlmSettings, type TtsSettings, type ImageSettings } from './settings';
export { createLlmNpcBrain } from './npc-brain';
export { AudioCache, SentenceChunker, speakable, type TtsProvider, type TtsVoice } from './tts';
export { createKokoroTts, isKokoroAvailable } from './tts/kokoro';
export { createKokoroGpuTts, KOKORO_GPU_DIR, type KokoroGpuOptions, type KokoroGpuTts } from './tts/kokoro-gpu';
export { createOpenAiTts } from './tts/openai';
export { createComfyUi, fillWorkflow, DEFAULT_WORKFLOW_PATH, type ImageProvider, type ImageRequest } from './images/comfyui';
export type { ImageHooks } from './images/service';
export { toTranscript, type TranscriptEntry } from './prompt';
export type { ClientMessage, ServerMessage, PlayerInfo } from './protocol';
export { describeScene, type SceneView } from './scene';
