# AgenticDungeons

An AI Dungeon Master for 5e-compatible tabletop campaigns. 1–4 players join
from any device; the DM narrates, voices the story, and runs combat, while a
rules engine keeps the game honest: the AI never rolls dice or edits HP itself.

Bring your own model: a cloud API key, or a local OpenAI-compatible server
(llama.cpp, Ollama, LM Studio, vLLM, ...).

Or skip the app and be the DM's brain yourself: the engine also runs as an
[MCP server](#play-from-claude-code-or-any-mcp-client), so Claude Code, Claude
Desktop, or any MCP client can run a campaign with real rules.

> **Status: early.** The rules engine, server (DM agent, multiplayer, voice,
> portraits), web UI, and MCP server are done and tested, but haven't seen
> many real players or models yet.

Character creation currently offers **Fighter, Rogue, Wizard, Cleric, and Barbarian**
as we focus on the first mini campaign. Other classes are shown as unavailable;
existing characters can keep their class.

Each character belongs to **one campaign at a time**. Remove them from its
party before joining another campaign; finish combat and any active DM turn
first. Starting a new adventure can explicitly leave the current party while
keeping its campaign saved. Deleting a campaign also frees its characters.

The home page is **Choose your character**. Pick or create a character, then
choose a campaign. Each campaign continues in one conversation: returning to
it resumes the story, while **Manage campaign** opens party and campaign settings.
Older turns are summarized for the DM as needed; the full transcript stays saved.
Existing campaigns resume their latest saved session, preserving earlier sessions.

Living characters added during a new campaign's setup recover full HP, spell
slots, hit dice, and class feature uses once. Level, XP, gear, gold, and
consumables carry forward. Setup ends at the first DM turn or gameplay action;
reconnecting, resuming the conversation, and leaving/rejoining never repeat
recovery. Existing saves keep their resources. On upgrade, characters in
multiple campaigns keep their most recently joined campaign active; older
membership records are retained as inactive history.

## Quick start

Requires Node 22+.

```bash
npm install
cp .env.example .env     # then set LLM_PROVIDER and LLM_MODEL (and an API key for cloud models)
npm start                # http://localhost:3500 — frontend HMR + manual backend restarts
```

For a production build serving static files from `packages/web/dist`:

```bash
npm run build            # build the web UI
npm run start:prod       # http://localhost:3500 — API at /api, WebSocket at /ws
```

Open the app at **localhost on the server computer**, or at its **local IP
address from a phone on the same network**. **Restart server** on the home and
campaigns pages reloads server code and `.env` settings. Devices on the local
network can use this control; public internet clients cannot. The page waits for the
new process and refreshes automatically; other players reconnect to their
tables. Saved campaigns and characters remain in place. Finish or stop an
active DM turn before restarting, and save any unfinished form edits.

Start with `npm start` (or `npm run start:prod`) to enable this button. In dev
mode (`npm start` or `npm run dev`), frontend edits hot-reload via Vite. Backend,
engine, workflow, and `.env` edits take effect when you click **Restart server**
or stop and rerun the command. This keeps games and local models running while
code is being edited. Changes to `vite.config.ts` may restart Vite itself;
restart the server to fully apply configuration changes.
Use `npm run dev:watch` (or `npm start -- --watch-backend`) to opt into automatic
backend restarts. In production mode (`npm run start:prod`), frontend source
changes need `npm run build` first. Dependency changes still need `npm install`.
If a restart fails, its error appears in the original terminal; fix it and run
`npm start` again.

| Feature | Default | To change |
|---|---|---|
| DM model | none: set one | `LLM_PROVIDER` + `LLM_MODEL` (+ key, or `LLM_BASE_URL` for local) |
| Voice | Kokoro, built in, on the CPU | `TTS_PROVIDER=kokoro-gpu` for Kokoro on an NVIDIA GPU; `openai-compatible` for another TTS server or OpenAI; `none` to turn off |
| Portraits | off | `IMAGE_PROVIDER=local-gpu` (built-in `uv` diffusers + SDNQ GPU server, auto-downloads Z-Image Turbo or FLUX.2 Klein); or `COMFYUI_URL` for ComfyUI |

Everything optional degrades gracefully: no ComfyUI means no portraits, no
voice means text only. Only the model is needed to play.

The built-in voice uses [kokoro-js](https://www.npmjs.com/package/kokoro-js),
an optional dependency that pulls in an ML runtime (a few hundred MB). The
model itself (~90 MB) downloads on first use. Skip it with
`npm install --omit=optional` if you use an external TTS server or no voice.

The Dungeon Master voice editor saves the narrator's voice, talking speed,
and baseline style for **all campaigns on the server**. These settings live
in the game database and survive restarts and switching devices. Existing
installations carry over the saved DM configuration from the most recently
updated campaign that has one. NPC voice tuning and the narration on/off
switch remain per campaign; each player can also mute their own device.

Player messages use the character's selected voice. In the session's device
settings, **Player voices** defaults to **Dialogue only**; choose **Whole
message** to hear declarations of actions too, or **Off**. **Hear my character**
controls your own playback independently of other players and the DM/NPC voices.
Player audio plays before the DM's reply, and messages have replay controls.

Type naturally in the message box: no message mode or quotation marks are
required. Your configured DM model interprets speech, actions, and out-of-character
discussion using the recent conversation. For `I walk over and say Hello!`, only
`Hello!` is dialogue. Rules questions and other out-of-character discussion stay
silent in both playback modes; an optional `OOC:` prefix makes that intent explicit.
Only verbatim words from your message can be spoken. If interpretation fails,
times out, or is uncertain, the game continues without player dialogue audio.
The full original text still reaches the DM; speech never resolves actions or
invents dialogue. Saved speech stays tied to the seated character and survives reloads.

### Voice input

Tap the mic beside the message box to dictate, then tap again to finish. On
phones you can also **hold the mic** (a quarter-second press) and release to
finish. On desktop, **hold Space** when you aren't typing or using another
control; release to finish. Disable that shortcut in **Settings → Audio**.

**Voice input mode** defaults to **Review before sending**: edit the draft and
tap Send. Choose **Send automatically after speaking** to send a completed
utterance after a speech pause (about 1.5 seconds with server transcription),
or when you release push-to-talk. Tap the mic again for the next utterance.
Empty results, errors, cancelled recordings, and unfinished browser guesses
never auto-send. **Cancel** restores the draft from before recording. Narration
stays quiet while dictating; leaving the page stops the mic. Recordings are
limited to two minutes and 16 MiB.

With `STT_PROVIDER=none` (default), this uses browser SpeechRecognition,
independently of narration. No extra API key is needed; browser support varies
and its speech service may require internet access. With server STT enabled,
the mic uses MediaRecorder instead, including in Firefox. Audio goes to the
game server's configured transcription provider. The app does not save recordings.

For local recognition, install [uv](https://docs.astral.sh/uv/) and the
[faster-whisper GPU prerequisites](https://github.com/SYSTRAN/faster-whisper#gpu)
(CUDA 12 cuBLAS and cuDNN 9, available on PATH on Windows), then set:

```dotenv
STT_PROVIDER=whisper-gpu
STT_MODEL=distil-large-v3
STT_GPU_PORT=3504
```

Use `STT_MODEL=small.en` for a smaller English model. The server runs
`uv run --project packages/server/stt-gpu server.py --exit-with-stdin` on
loopback, reuses a matching service/model, and closes its own child on exit.
The first start installs dependencies into that folder's `.venv` and downloads
the model; subsequent play works offline over LAN HTTPS with cached files.
GPU libraries must be installed separately; this uses CTranslate2, not PyTorch.
The app retries startup on the next transcription if it fails; check the server
log or use `STT_PROVIDER=none` to return to browser recognition.

Alternatively, set `STT_PROVIDER=openai-compatible`, `STT_BASE_URL` to a `/v1`
URL, and optionally `STT_API_KEY` and `STT_MODEL` (default `whisper-1`). The
server posts multipart audio to `/audio/transcriptions`; keys stay server-side.
`GET /api/status` advertises `stt.enabled`. The web client posts raw WebM/WAV
recording bytes to `POST /api/sessions/:id/transcribe` (OGG/MP4 also accepted).
Each request builds a bounded glossary of party names, NPC names, location
names, prepared spells, and cantrips from the current campaign. This becomes
Whisper's `initial_prompt` (the compatible API's `prompt` field), helping with
fantasy vocabulary without changing game state.

The in-app mic requires **HTTPS** (or localhost on the same device). A phone
opening a plain `http://` LAN address needs an HTTPS address for the game, or
can use the phone keyboard’s dictation button instead. The mic control shows
help when the page or browser cannot use in-app dictation.

#### HTTPS for phones on your local network

The standalone server can serve HTTPS alongside its existing HTTP address.
On the server computer, run:

```bash
npm run https:setup -- <your LAN IP>
npm start
```

This needs OpenSSL (Git for Windows includes it; elsewhere install OpenSSL or
set `OPENSSL_PATH`). Setup generates certificates under `data/local-https/`
(or your configured data folder) and adds HTTPS settings to `.env`. It does
not install certificates into any device's trust store. Private keys stay in
that ignored directory and are never served to browsers.

On your phone, open **`http://<your LAN IP>:3500/local-https`**. That page offers
the public certificate and instructions for iPhone/iPad and Android. Install
it only for your own server. On iPhone/iPad, installation also needs the
separate full-trust switch under Settings → General → About → Certificate
Trust Settings ([Apple's instructions](https://support.apple.com/en-us/102390)).
Then open **`https://<your LAN IP>:3443`**. Choose your character again if asked;
the campaigns are shared with HTTP. Allow port 3443 on your computer's private
network if its firewall blocks the connection.

The HTTPS address uses a different port; adding `https://` to port 3500 does
not work. A certificate warning must be resolved by trusting the local CA;
clicking through a warning does not reliably enable microphone access.
Regenerate the server certificate if the LAN IP changes or after a year:
rerun the setup command, then restart. The CA is reused, so devices that
already trust it do not need to install it again.

For an existing certificate, set `HTTPS_CERT_FILE` and `HTTPS_KEY_FILE` to its
PEM files, with optional `HTTPS_PORT` (default 3443). `HTTPS_CA_FILE` is only
needed to offer a local CA download. Remove the four `HTTPS_*` settings to
return to HTTP only. The HTTPS listener is part of `npm start`, `npm run dev`,
and `npm run start:prod` (including Vite HMR over HTTPS in dev mode); Vite's
standalone `npm run dev:web` server remains HTTP.

### Voice on an NVIDIA GPU

`TTS_PROVIDER=kokoro-gpu` runs the same Kokoro voices on the GPU, around 100×
faster than real time (a 12-second line in about 0.1 s on an RTX 4090), against
roughly 1.5× for the CPU voice. The server starts a small Python server for it
(`packages/server/kokoro-gpu`) with [uv](https://docs.astral.sh/uv/), which you
need installed. The first start installs PyTorch with CUDA into that folder's
`.venv` (about 4–5 GB, a few minutes); after that it's ready in seconds. It uses
about 1 GB of VRAM, listens on `127.0.0.1:3501` (`TTS_GPU_PORT`), and stops when
the server does. If it can't start, narration falls back to the CPU voice.

## Layout

```
packages/
  engine/   Rules + game state. Dice, SRD 5.1 data, combat, characters,
            campaign templates, and the actions the DM calls. No LLM, no HTTP.
  server/   The DM agent, model/voice/image providers, REST API, multiplayer
            WebSocket. Runs standalone or mounts inside another app.
  web/      Web UI: React, phone-friendly. Served by the server once built.
  mcp/      MCP server: the engine as tools for any MCP client.
```

## How a turn works

1. A player sends what their character says or does over the WebSocket.
2. The server tags it with the speaker (`[Aria]: I kick the door.`), appends a
   compact `<game-state>` note (location, combat, party HP), and hands it to
   the DM model. The system prompt stays fixed for the session, so provider
   prompt caches and local KV caches keep working.
3. The DM calls tools (`move_to`, `unit_action`, `skill_check`, ...). The
   engine resolves them: dice, damage, enemy turns. Everyone at the table sees
   the stream, tool results, and combat events live.
4. Streaming voices (Qwen3-TTS) read whole paragraphs or NPC lines together for
   more consistent delivery, with audio playing as it is generated. Very long
   passages still split at sentence boundaries (or words when necessary).
   Other voices use shorter sentence chunks to start playback quickly.

### Fair play

The engine enforces the table rules, not the prompt:

- **No playing for other people.** Each player message gets a `PlayerTurn`
  built by the server from who actually sent it. Actions that commit a
  character (attacking, casting, drinking a potion, handing over gear) only
  work for characters the speaker controls.
- **One action per message in combat**, on that character's initiative turn,
  so the DM can't chain rounds or take the next player's turn. Starting combat
  uses the message's action; players pick their first move next message.
- **One location change per message.**
- Refusals tell the DM what to do instead ("narrate and wait"), so a refused
  call turns into a question for the right player, not a retry loop.
- **Server-authoritative dice.** The model decides *what* happens; the engine
  decides *how it turns out*.

## Using the engine directly

Every DM action is a plain object with a JSON Schema for its parameters and an
`execute(ctx, params)` function, so anything that hosts tools can drive it.

```ts
import { GameDB, dmActions, createPlayerTurn } from '@agentic-dungeons/engine';

const db = new GameDB('data/game.db');
const turn = createPlayerTurn('Aria', [ariaId]);   // from the real sender, never from model output
const action = dmActions.find(a => a.name === 'unit_action')!;
const result = await action.execute(
    { db, campaignId, turn, npcBrain /* optional */ },
    { character_name: 'Aria', action_type: 'attack', target: 'goblin' },
);
```

NPC turns are pluggable: pass an `NpcBrain` to have a model choose enemy and
ally actions (the server's default uses the DM's model). Without one, NPCs use
a built-in weighted attack.

## Play from Claude Code (or any MCP client)

`packages/mcp` serves the engine over MCP. The client's model is the Dungeon
Master and the engine rolls the dice, so no model settings are needed on this
side.

**In this repo**, `.mcp.json` already registers it. Run `claude` here,
approve the `agentic-dungeons` server, then run the `/mcp__agentic-dungeons__play`
prompt or just ask: "let's start the goblin cave".

**From anywhere**, register it for your user. Point `AGENTIC_DUNGEONS_DATA` at the
repo's `data` folder to share campaigns with the web app:

```bash
claude mcp add agentic-dungeons --scope user \
  -e AGENTIC_DUNGEONS_DATA=/path/to/AgenticDungeons/data \
  -- node /path/to/AgenticDungeons/packages/mcp/bin/agentic-dungeons-mcp.mjs
```

For Claude Desktop and other clients, the same command goes in their config:

```json
{
  "mcpServers": {
    "agentic-dungeons": {
      "command": "node",
      "args": ["/path/to/AgenticDungeons/packages/mcp/bin/agentic-dungeons-mcp.mjs"],
      "env": { "AGENTIC_DUNGEONS_DATA": "/path/to/AgenticDungeons/data" }
    }
  }
}
```

What the client gets:

- **The DM's tools**: `move_to`, `unit_action`, `skill_check`, `rest`, and the
  rest of the engine's actions, the same ones the app's DM calls. Results are
  plain text, and every game tool ends with a `<game-state>` note.
- **Setup tools**: `list_adventures`, `new_campaign`, `list_campaigns`,
  `open_campaign`, `create_character` (stats default to the standard array
  arranged for the class), `add_to_party` (including AI-controlled allies),
  `remove_from_party`, `list_characters`, `get_game_state`.
- **Who's playing**: the party data records who plays each character (the web
  app saves it when a player takes one). If the party names players, opening a
  campaign asks you, in the client rather than through the model, which one you
  are, or whether you're the game master. Tools then act only for your
  characters, and in combat the engine plays the others' turns while their
  players are away. With no players named, you play everyone. Clients that
  can't ask questions act for everyone.
- **A `play` prompt**: the DM rules, the adventure, the party, and where things
  stand.

Campaigns and characters live in the same database as the web app's, so
either can pick up where the other left off. The web UI doesn't refresh live
on changes made over MCP. Enemy turns use the engine's built-in tactics.

To host it in your own app, `createGameMcpServer({ db })` from
`@agentic-dungeons/mcp` returns an `McpServer` for any transport.

## Embedding the server in another app

```ts
import { createGameServer } from '@agentic-dungeons/server';

const game = createGameServer({
    dataDir: 'data/game',
    llm: { getModel: () => myModel, ensureReady: () => reloadIfNeeded() },
    tts: myTtsProvider,           // optional
    images: myImageProvider,      // optional
    imageHooks: { before: unloadLlm, after: reloadLlm },  // share one GPU
    mountPath: '/api/game',
});
app.use('/api/game', game.router);
// on WebSocket upgrade for your chosen path: game.handleWebSocket(ws)
```

## Campaigns

Campaigns are JSON files: locations connected in a graph, NPCs with dialogue,
encounters, loot, and a quest. The bundled one is in
`packages/engine/src/campaigns/`. Add your own folder with `CAMPAIGN_DIRS`.

## Portraits

Characters can generate twelve expressions including neutral, plus a wounded
portrait. Choose **Expressions** to keep an existing base portrait, or **New
portrait** to replace the look. Image providers with reference editing derive
each expression from the original base image; other providers reuse the written
appearance. The model first expands a player's short description into a full look.

In **Settings → Campaign → Portraits**, customize the DM's appearance, generate
a portrait or expression set, preview the results, or hide the DM portrait. These
settings belong to that campaign. The same controls are on the campaign management
page, with encountered NPCs available in the subject selector. NPC expression
sets are generated on request, using their existing artwork when reference editing
is supported. A built-in cartoon demon storyteller portrait works even without image generation.

DM and NPC expressions follow the public acting cues already used for voice,
including the currently spoken dialogue beat. Player expressions use explicit
emotes and first-person cues, with a wounded portrait below half HP. Selections replay
from saved cues or message metadata; no extra model service is required.

The easiest local setup is `IMAGE_PROVIDER=local-gpu`: `npm start` launches a
managed `uv` Python server (`packages/server/image-gpu`) using Hugging Face
`diffusers` and SDNQ 4-bit/8-bit quantization, automatically downloading a
quantized model on first run and offloading to CPU automatically if free VRAM
is tight. Choose a preset with `IMAGE_MODEL`:

- `z-image-turbo` (default): `Disty0/Z-Image-Turbo-SDNQ-uint4-svd-r32` (Apache 2.0, ungated, ~6 GB VRAM, 8 steps)
- `z-image-turbo-int8`: `Disty0/Z-Image-Turbo-SDNQ-int8` (Apache 2.0, ~10 GB VRAM, 8 steps)
- `flux2-klein-4b`: `Disty0/FLUX.2-klein-4B-SDNQ-4bit-dynamic` (Apache 2.0, ~5 GB VRAM, 4 steps, native multi-reference editing)
- `flux2-klein-9b`: `Disty0/FLUX.2-klein-9B-SDNQ-4bit-dynamic-svd-r32` (~11 GB VRAM, 4 steps, native multi-reference editing)
- Or any Hugging Face `diffusers` repo id (quantized on the fly unless `IMAGE_QUANT=none`).

If you prefer ComfyUI instead, set `COMFYUI_URL` (the default workflow is basic
SDXL; for anything else, export your workflow in API format, put
`{{prompt}}`, `{{seed}}`, `{{width}}`, `{{height}}` where they belong, and set
`COMFYUI_WORKFLOW`; see `packages/server/workflows/`).

On Windows, an `OSError: [Errno 22] Invalid argument` with a traceback through
`tqdm` ending in `app/logger.py` can mean ComfyUI lost its console output stream.
Restart ComfyUI with both stdout and stderr redirected to log files, then retry
the portrait. Keep the same workflow and model settings. If a launcher manages
ComfyUI, configure output redirection there so it survives the launching terminal
closing. Other tracebacks need their own diagnosis; Errno 22 alone does not
identify a console problem.

To have `npm start` launch ComfyUI automatically when it isn't already running
at `COMFYUI_URL`, set `COMFYUI_DIR` (your ComfyUI folder — Windows portable or
standard checkout/venv) or `COMFYUI_START_CMD` (any custom launch command) in
`.env`. Managed output is redirected to `<dataDir>/comfyui.log` (preventing
Windows console `tqdm` errors), an already-running ComfyUI is reused untouched,
and a ComfyUI started by the server is stopped when the server exits.

Combat also gets an opening illustration and up to two highlights for critical
hits or finishing blows (at most one highlight per round). These use the actual
combat results and the characters' saved appearances. Images arrive in the
background, stay on the matching combat card after reconnecting, and open larger
when clicked. Highlight images wait for the dice reveal. Ordinary attacks keep
their immediate dice, hit flashes, and sounds.

This is enabled automatically with `COMFYUI_URL`. Set `COMBAT_PICTURES=false` to
keep portraits and location art without generating combat illustrations. Embedded
hosts can pass `combatPictures: false` to `createGameServer`. All kinds of
art share a generation queue; image failures leave combat playable. Character
likeness is guided by text descriptions, rather than reference images.

Battle formations also get empty arena backgrounds based on the current
location's public description, including its terrain, lighting and mood. These
are separate from the populated story illustrations: prompts exclude people,
creatures, text and grids and leave room for the combat pieces. A background is
prepared on arrival, cached per location, and saved with each encounter so
replays keep their setting. It fades in behind a dark overlay when ready;
combat starts immediately and keeps its usual backdrop if generation fails or
the campaign has no known template location. Set `ARENA_BACKGROUNDS=false` (or
pass `arenaBackgrounds: false` to `createGameServer`) to disable this separately.

## Development

```bash
npm start           # dev mode on :3500 (frontend HMR + manual backend restarts)
npm run dev:watch   # opt into backend/engine/workflow/.env auto-reload, plus frontend HMR
npm run build       # build the web UI for production (packages/web/dist)
npm run start:prod  # production server on :3500 serving packages/web/dist
npm test            # vitest: engine rules + server end-to-end with a scripted model
npm run typecheck   # strict tsc for every package
npm run dev:server  # backend-only watcher without Vite middleware
npm run dev:web     # standalone Vite web UI on :5173 (proxies to the server)
npm run mcp         # the MCP server on stdio
```

Packages ship TypeScript source and run under `tsx`; there is no build step yet.

## License

MIT, see [LICENSE](LICENSE). Game rules data comes from the System Reference
Document 5.1 under CC-BY-4.0; see [NOTICE.md](NOTICE.md). This project is not
affiliated with Wizards of the Coast.
