# AgenticDungeons

**An AI Dungeon Master for 5e-compatible tabletop campaigns — with a real rules engine.**

1–4 players join from any computer or phone. Your LLM narrates the world, voices NPCs, and runs the story, while the engine rolls the dice, tracks HP and spells, and enforces combat rules so the AI never cheats.

Bring any model — a cloud API key or a local server (`llama.cpp`, Ollama, LM Studio, vLLM) — or run the engine directly as an [MCP server](#play-from-claude-code-or-any-mcp-client).

> **Early preview:** The rules engine, multiplayer web app, voice/portrait pipelines, and MCP server are built and tested. Character creation currently supports **Fighter, Rogue, Wizard, Cleric, and Barbarian** for our first bundled adventure (*The Goblin Cave*).

<p align="center">
  <img src="docs/screenshots/combat-arena.webp" alt="Tactical combat arena in The Goblin Cave with party portraits, turn order, and live battle log" width="100%">
</p>

---

## See It in Action

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/adventure-chat.webp" alt="Live adventure story chat with DM narration, scene illustration, and party sidebar" width="100%">
      <p align="center"><strong>Live Story &amp; Illustrated Scenes</strong><br>Rich narration, character banter, expressive portraits, and painted scenes in real time.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/dice-roll.webp" alt="Interactive 3D polyhedral d20 skill check rolling in the dice tray" width="100%">
      <p align="center"><strong>Interactive 3D Dice Rolls</strong><br>Roll skill checks, saves, and attacks yourself — server-verified and shared with the whole table.</p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/party-intro.webp" alt="Campaign opening screen showing the party portraits gathered in Millhaven" width="88%">
      <p align="center"><strong>Gather Your Party &amp; Jump In</strong><br>Pick or create a hero, invite friends on your LAN, and resume your campaign anytime.</p>
    </td>
  </tr>
</table>

---

## Highlights

- **Honest 5e Rules Engine** — the model decides *intent*; the engine resolves dice, damage, spell slots, loot, and turn order.
- **Multiplayer on Desktop & Phone** — live WebSocket tables for 1–4 players, with AI-controlled allies when you want backup.
- **Tactical Combat & 3D Dice** — initiative lineups, custom polyhedral dice themes, arena backdrops, and combat highlight art.
- **Voice Narration & Dictation** — built-in Kokoro voice (CPU or NVIDIA GPU), expressive Qwen3-TTS, and push-to-talk mic input.
- **Dynamic Portraits & Art** — 12+ character/DM/NPC expressions plus optional local GPU (`diffusers`) or ComfyUI artwork.
- **Bring Your Own LLM** — Anthropic, OpenAI, OpenRouter, or any local OpenAI-compatible server.

---

## Quick Start

Requires **Node 22+**.

```bash
npm install
cp .env.example .env     # set LLM_PROVIDER and LLM_MODEL (+ API key, or LLM_BASE_URL for local)
npm start                # http://localhost:3500
```

Open `http://localhost:3500` on your computer, or `http://<your-LAN-IP>:3500` from a phone on the same Wi-Fi.

Only the **DM model** is required — everything else is optional and degrades gracefully:

| Feature | Default | Options (see [`.env.example`](.env.example)) |
|---|---|---|
| **DM Model** | *Required* | `LLM_PROVIDER` + `LLM_MODEL` (cloud key or local `LLM_BASE_URL`) |
| **Voice Narration** | Built-in Kokoro (CPU) | `TTS_PROVIDER=kokoro-gpu`, `qwen3-tts`, `openai-compatible`, or `none` |
| **Voice Input** | Browser speech | `STT_PROVIDER=whisper-gpu` or `openai-compatible` |
| **Portraits & Art** | Off | `IMAGE_PROVIDER=local-gpu` (auto-managed `uv` + `diffusers`) or `COMFYUI_URL` |

> Skip the optional ~90 MB CPU voice runtime with `npm install --omit=optional`.
> Need **phone mic over LAN HTTPS**, **local GPU voice/images**, **local Qwen4**, or **server embedding**? See the **[Setup & Developer Guide](docs/guide.md)** and **[Local Qwen4 Guide](docs/local-qwen.md)**.

---

## Play from Claude Code (or Any MCP Client)

Skip the web app and let your MCP client act as the Dungeon Master while the engine runs the rules. Campaigns share the same SQLite database as the web UI.

- **In this repo:** `.mcp.json` is pre-configured — run `claude`, approve `agentic-dungeons`, and run `/mcp__agentic-dungeons__play`.
- **From anywhere (Claude Code):**

```bash
claude mcp add agentic-dungeons --scope user \
  -e AGENTIC_DUNGEONS_DATA=/path/to/AgenticDungeons/data \
  -- node /path/to/AgenticDungeons/packages/mcp/bin/agentic-dungeons-mcp.mjs
```

- **Claude Desktop / other clients:**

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

---

## Project Layout & Scripts

```
packages/
  engine/   5e rules, SRD 5.1 data, combat, campaigns, SQLite state, DM actions (no LLM/HTTP)
  server/   DM agent, LLM/TTS/STT/image providers, REST API, multiplayer WebSocket
  web/      React 19 + Vite web UI (desktop & mobile friendly)
  mcp/      MCP server exposing the engine to any MCP client
```

```bash
npm start            # dev server on :3500 (frontend HMR)
npm run dev:watch    # dev server with backend auto-reload
npm run build        # production web build (packages/web/dist)
npm run start:prod   # production server on :3500
npm test             # run all vitest suites
npm run typecheck    # strict TypeScript check across all packages
```

---

## License

MIT — see [LICENSE](LICENSE). Game rules data is sourced from the System Reference Document 5.1 under CC-BY-4.0 ([NOTICE.md](NOTICE.md)). This project is not affiliated with Wizards of the Coast.
