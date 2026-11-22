# AgenticDnD

An AI Dungeon Master for 5e-compatible tabletop campaigns. 1–4 players join
from any device; the DM narrates, voices the story, and runs combat, while a
rules engine keeps the game honest: the AI never rolls dice or edits HP itself.

Bring your own model: a cloud API key, or a local OpenAI-compatible server
(llama.cpp, Ollama, LM Studio, vLLM, ...).

> **Status: early.** The rules engine and the server (DM agent, multiplayer,
> voice, portraits) are done and tested. The web UI is next.

## Quick start

Requires Node 22+.

```bash
npm install
cp .env.example .env     # then set LLM_PROVIDER and LLM_MODEL (and an API key for cloud models)
npm start                # http://localhost:3500 — API at /api, WebSocket at /ws
```

| Feature | Default | To change |
|---|---|---|
| DM model | none: set one | `LLM_PROVIDER` + `LLM_MODEL` (+ key, or `LLM_BASE_URL` for local) |
| Voice | Kokoro, built in, on the CPU | `TTS_PROVIDER=openai-compatible` for a GPU Kokoro server or OpenAI; `none` to turn off |
| Portraits | off | `COMFYUI_URL` pointing at a running ComfyUI |

Everything optional degrades gracefully: no ComfyUI means no portraits, no
voice means text only. Only the model is needed to play.

The built-in voice uses [kokoro-js](https://www.npmjs.com/package/kokoro-js),
an optional dependency that pulls in an ML runtime (a few hundred MB). The
model itself (~90 MB) downloads on first use. Skip it with
`npm install --omit=optional` if you use an external TTS server or no voice.

## Layout

```
packages/
  engine/   Rules + game state. Dice, SRD 5.1 data, combat, characters,
            campaign templates, and the actions the DM calls. No LLM, no HTTP.
  server/   The DM agent, model/voice/image providers, REST API, multiplayer
            WebSocket. Runs standalone or mounts inside another app.
  web/      Web UI.                                              (next)
  mcp/      MCP server exposing the engine to any MCP client.    (later)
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
4. Narration is split at sentence boundaries and voiced as it streams.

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
import { GameDB, dmActions, createPlayerTurn } from '@agentic-dnd/engine';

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

## Embedding the server in another app

```ts
import { createDndServer } from '@agentic-dnd/server';

const dnd = createDndServer({
    dataDir: 'data/dnd',
    llm: { getModel: () => myModel, ensureReady: () => reloadIfNeeded() },
    tts: myTtsProvider,           // optional
    images: myImageProvider,      // optional
    imageHooks: { before: unloadLlm, after: reloadLlm },  // share one GPU
    mountPath: '/api/dnd',
});
app.use('/api/dnd', dnd.router);
// on WebSocket upgrade for your chosen path: dnd.handleWebSocket(ws)
```

## Campaigns

Campaigns are JSON files: locations connected in a graph, NPCs with dialogue,
encounters, loot, and a quest. The bundled one is in
`packages/engine/src/campaigns/`. Add your own folder with `CAMPAIGN_DIRS`.

## Portraits

Characters get a portrait plus four expressions (happy, fierce, afraid,
wounded) from your ComfyUI. The model first expands the player's short
description into a full look, so every image is the same person. During play,
each message shows the expression that fits. The default workflow is basic
SDXL; for anything else, export your workflow in API format, put
`{{prompt}}`, `{{seed}}`, `{{width}}`, `{{height}}` where they belong, and set
`COMFYUI_WORKFLOW`. A Z-Image Turbo example is in
`packages/server/workflows/`.

## Development

```bash
npm test          # vitest: engine rules + server end-to-end with a scripted model
npm run typecheck # strict tsc for every package
npm run dev       # server with reload
```

Packages ship TypeScript source and run under `tsx`; there is no build step yet.

## License

MIT, see [LICENSE](LICENSE). Game rules data comes from the System Reference
Document 5.1 under CC-BY-4.0; see [NOTICE.md](NOTICE.md). This project is not
affiliated with Wizards of the Coast.
