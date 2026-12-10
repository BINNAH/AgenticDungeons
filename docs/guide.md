# Setup & Developer Guide

Detailed configuration, local GPU sidecars, LAN HTTPS, and embedding reference for **AgenticDungeons**. For every environment variable, see [`.env.example`](../.env.example).

---

## Voice Narration

| `TTS_PROVIDER` | Notes |
|---|---|
| `kokoro` *(default)* | Built-in CPU narration via optional `kokoro-js` (~90 MB model downloads on first use; skip with `npm install --omit=optional`). |
| `kokoro-gpu` | Runs Kokoro on an NVIDIA GPU via [uv](https://docs.astral.sh/uv/) (`packages/server/kokoro-gpu`, port `3501`, ~1 GB VRAM, ~100× faster than real time). Falls back to CPU if unavailable. |
| `qwen3-tts` | Expressive GPU narration via `faster-qwen3-tts` (`packages/server/qwen-tts-gpu`, port `3502`, ~6 GB VRAM) with per-chunk acting directions. |
| `openai-compatible` | Any OpenAI-compatible `/v1/audio/speech` server (set `TTS_BASE_URL`, optional `TTS_API_KEY` / `TTS_MODEL`). |
| `none` | Text only. |

- **Narrator voice settings** (voice, speed, baseline style) are shared across all campaigns on the server. NPC voice tuning and the narration toggle are per campaign, and each player can mute their own device.
- **Player voices** default to **Dialogue only** (the DM model extracts verbatim spoken dialogue without requiring quotes; out-of-character lines stay silent). Switch to **Whole message** or **Off** in **Settings → Audio**.

---

## Voice Input (Dictation)

- Tap the mic beside the message box to dictate, hold the mic on phones, or **hold Space** on desktop (push-to-talk; disable in **Settings → Audio**).
- **Voice input mode** defaults to **Review before sending**, or choose **Send automatically after speaking**.
- With `STT_PROVIDER=none` *(default)*, dictation uses browser SpeechRecognition.
- For offline local GPU transcription, install [uv](https://docs.astral.sh/uv/) plus CUDA 12 cuBLAS & cuDNN 9 and set:

```dotenv
STT_PROVIDER=whisper-gpu
STT_MODEL=distil-large-v3   # or small.en for lower VRAM
STT_GPU_PORT=3504
```

- Or set `STT_PROVIDER=openai-compatible` with `STT_BASE_URL` (and optional `STT_API_KEY` / `STT_MODEL`). Each transcription automatically sends a glossary of current party, NPC, location, and spell names to improve fantasy vocabulary accuracy.

---

## HTTPS for Phones on Your Local Network

Mobile browsers require **HTTPS** for the in-app microphone on LAN IP addresses. Run:

```bash
npm run https:setup -- <your LAN IP>
npm start
```

Requires OpenSSL (bundled with Git for Windows). Certificates are generated in `data/local-https/` (git-ignored; private keys are never served).

1. On your phone, open **`http://<your LAN IP>:3500/local-https`** to download and install the local root CA.
2. On iPhone/iPad, also enable full trust under **Settings → General → About → Certificate Trust Settings**.
3. Open **`https://<your LAN IP>:3443`** to play with voice input enabled (allow port `3443` in your private-network firewall if needed).

To use your own certificate instead, set `HTTPS_CERT_FILE`, `HTTPS_KEY_FILE`, and optionally `HTTPS_PORT` (default `3443`).

---

## Portraits, Combat Art & Arena Backgrounds

Image generation is optional and degrades gracefully when disabled.

### Local GPU (easiest — no ComfyUI needed)

Set `IMAGE_PROVIDER=local-gpu` to run the managed `uv` + `diffusers` + SDNQ server (`packages/server/image-gpu`), which auto-downloads a quantized model and offloads to CPU if VRAM is tight:

| `IMAGE_MODEL` | Model | VRAM | Notes |
|---|---|---|---|
| `z-image-turbo` *(default)* | `Disty0/Z-Image-Turbo-SDNQ-uint4-svd-r32` | ~6 GB | Apache 2.0, 8 steps |
| `z-image-turbo-int8` | `Disty0/Z-Image-Turbo-SDNQ-int8` | ~10 GB | Apache 2.0, 8 steps |
| `flux2-klein-4b` | `Disty0/FLUX.2-klein-4B-SDNQ-4bit-dynamic` | ~5 GB | Apache 2.0, 4 steps, native reference editing |
| `flux2-klein-9b` | `Disty0/FLUX.2-klein-9B-SDNQ-4bit-dynamic-svd-r32` | ~11 GB | 4 steps, native reference editing |

Or pass any Hugging Face `diffusers` repo ID.

### ComfyUI (optional alternative)

Set `COMFYUI_URL` (e.g. `http://127.0.0.1:8188`). To customize the workflow, export API-format JSON with `{{prompt}}`, `{{seed}}`, `{{width}}`, `{{height}}` placeholders and set `COMFYUI_WORKFLOW` (see `packages/server/workflows/`). Set `COMFYUI_DIR` or `COMFYUI_START_CMD` to have `npm start` launch and stop ComfyUI automatically (logs go to `data/comfyui.log`, preventing Windows `tqdm` console errors).

### Feature Toggles & Expressions

- Characters, the DM, and encountered NPCs support **12 expressions + wounded portraits** driven automatically by acting cues and HP. Manage DM & NPC portraits under **Settings → Campaign → Portraits** (a built-in cartoon demon storyteller portrait works even without an image model).
- Disable individual art streams independently with `COMBAT_PICTURES=false`, `ARENA_BACKGROUNDS=false`, or `SCENE_PICTURES=false`.

---

## How Turns & Fair Play Work

1. A player sends what their character says or does over WebSocket.
2. The server tags the real sender (`[Lyra]: I check for traps`), appends a compact `<game-state>` note (keeping the system prompt fixed so LLM prompt/KV caches stay warm), and invokes the DM model.
3. The DM calls engine tools (`move_to`, `unit_action`, `skill_check`, `rest`, ...). The engine resolves dice, damage, and enemy turns — never the model.

Engine-enforced table rules:

- **No playing for other people** — server-built `PlayerTurn` restricts character-committing actions to the speaker's own character(s).
- **One combat action & one location change per message** — prevents the DM from chaining rounds or skipping turns.
- **Portable characters** — each hero belongs to one active campaign at a time; living characters joining a new campaign during setup recover full HP, spell slots, and features once.

---

## Custom Campaigns

Campaigns are plain JSON files defining connected locations, NPCs, encounters, loot, and quests. See the bundled adventure in [`packages/engine/src/campaigns/`](../packages/engine/src/campaigns/) and add extra folders via `CAMPAIGN_DIRS`.

---

## Using the Engine & Embedding the Server

### Engine Directly

Every DM action is a plain object with a JSON Schema and an `execute(ctx, params)` function:

```ts
import { GameDB, dmActions, createPlayerTurn } from '@agentic-dungeons/engine';

const db = new GameDB('data/game.db');
const turn = createPlayerTurn('Lyra', [lyraId]);
const action = dmActions.find(a => a.name === 'unit_action')!;
const result = await action.execute(
    { db, campaignId, turn, npcBrain /* optional */ },
    { character_name: 'Lyra', action_type: 'attack', target: 'Goblin' },
);
```

### Mounting the Server in Another App

```ts
import { createGameServer } from '@agentic-dungeons/server';

const game = createGameServer({
    dataDir: 'data/game',
    llm: { getModel: () => myModel, ensureReady: () => reloadIfNeeded() },
    tts: myTtsProvider,                                  // optional
    images: myImageProvider,                             // optional
    imageHooks: { before: unloadLlm, after: reloadLlm }, // share one GPU
    mountPath: '/api/game',
});
app.use('/api/game', game.router);
// On WebSocket upgrade: game.handleWebSocket(ws)
```

---

## Live Server Restarts

When launched via `npm start` or `npm run start:prod`, devices on your local network can click **Restart server** on the home or campaigns pages to reload backend/engine/workflow code and `.env` changes without dropping saved state. Use `npm run dev:watch` for automatic backend restarts on file save.
