# AGENTS.md

Guidance for coding agents and humans working in this repo.

## Prohibited skills

- Never use the `computer-use` skill (`computer-use:computer-use`) in this
  repository, including for browser previews, UI verification, or troubleshooting.
  This project does not use that skill.

## Concurrent Agent Development

Multiple agents may be actively modifying this working directory simultaneously.

### Code Changes

- Treat changes you did not make as intentional work by another developer or agent.
- Never revert, overwrite, or clean up changes outside your assigned task.
- Avoid unrelated refactoring and formatting.
- Read the latest version of a file immediately before modifying it. Prefer targeted edits over full-file rewrites.
- If you encounter unrelated compilation errors or unfinished code, report them rather than attempting to fix them.
- If your task requires significant changes to shared infrastructure, notify the user.
- Stay focused on your assigned feature.

### Git Workflow

- Automatically commit and push after each completed implementation or meaningful update.
- Track which files you personally modify throughout your task.
- Never use `git add .`, `git add -A`, or `git commit -a`.
- Explicitly add newly created files when necessary.
- Use `git commit --only -m "message" -- <specific files>` to commit only files associated with your task.
- Review the relevant diff before committing. `--only` commits the current contents of each named file, including any other agent's edits. If a file contains another agent's uncommitted changes, do not commit that file without coordination.
- Use descriptive, feature-specific commit messages.
- Never stash, reset, switch branches, amend existing commits, force-push, or perform destructive Git operations.
- If Git encounters a temporary lock or concurrent operation conflict, retry safely a limited number of times. If it persists, report the blocker.
- Never manually delete Git lock files.
- Before pushing, refresh the upstream tracking ref and review outgoing commits. A push publishes all outgoing commits on the branch. If they include unrelated work by another agent, coordinate rather than pushing it automatically.
- If a push fails, retry a normal push. If the remote has diverged, notify the user rather than automatically merging or rebasing.
- Never commit or push unrelated changes belonging to other agents.

## What this is

AgenticDungeons: an AI Dungeon Master for 5e-compatible tabletop campaigns.
Multiplayer over WebSocket, any LLM (cloud API key or local
OpenAI-compatible server), optional voice (Kokoro) and portraits (ComfyUI).
Meant to be public on GitHub eventually: no personal paths, names, or secrets
in committed files, and no "D&D"/"Dungeons & Dragons" in product naming
(Wizards of the Coast trademark; "5e" and "SRD" are fine).

## Commands

```bash
npm install          # workspaces: packages/*
npm test             # vitest, all packages
npm run typecheck    # strict tsc for every package (must stay clean)
npm run build        # build the web UI for production (packages/web/dist)
npm start            # dev server on :3500 with frontend HMR + manual backend restarts
npm run start:prod   # production server on :3500 serving built packages/web/dist
npm run dev          # alias for npm start
npm run dev:watch    # opt into backend/engine/workflow/.env auto-reload, plus frontend HMR
npm run dev:server   # backend-only watcher (tsx watch) without Vite middleware
npm run dev:web      # standalone Vite web UI on :5173, proxying to the server
npm run mcp          # MCP server on stdio (.mcp.json registers it for Claude Code)
npm run log          # latest play session as text: DM thinking, tool calls, results
                     #   (-- 80 | -- all | -- list | -- <id prefix>); read-only, safe while serving
```

Packages ship TypeScript source (`exports` → `./src/index.ts`) and run under
`tsx`. There's no build step for the backend.

## Layout

- `packages/engine` (`@agentic-dungeons/engine`): pure rules and state. Dice, SRD 5.1
  data, characters, combat, campaign templates, `GameDB` (SQLite), the
  `GameAction`s the DM calls, and what the DM is told (`dm.ts`: the DM rules,
  system prompt, and `<game-state>` note). **No LLM, no HTTP.**
- `packages/server` (`@agentic-dungeons/server`): `createGameServer()` returns a router
  and a WebSocket handler (mountable in another app); `main.ts` is the
  standalone entry. DM agent, tables, providers, REST, WS protocol.
- `packages/web`: the web UI (React 19, Vite, Tailwind 4, zustand). `main.ts` serves
  `packages/web/dist` when it exists.
- `packages/mcp` (`@agentic-dungeons/mcp`): the engine as an MCP server; the client's model
  is the DM. `createGameMcpServer({ db })` returns an `McpServer`; `main.ts` runs it on
  stdio, launched by `bin/agentic-dungeons-mcp.mjs` (registers tsx, so it works from any
  cwd). Depends on the engine only.

## Architecture rules

- **The engine decides outcomes; the model decides intent.** Dice, HP, loot,
  movement, and NPC turns resolve inside engine actions. Never let model
  output set game state directly.
- **Player dice.** `ActionContext.onPlayerRoll` pauses character rolls until
  their owning player clicks Roll. It carries intent only: the engine draws
  the dice after the callback resolves. Weapon attacks request the attack roll
  first, then damage only on a hit, for each swing. `onPlayerRollResult` publishes
  each resolved throw immediately. Skill checks, saves, healing, and death saves
  also use the request hook.
  Hosts without the hook and absent/AI-controlled characters roll automatically.
  Initiative uses its separate multiplayer `onInitiative` ready-up flow.
- **Portable characters across campaigns.** Characters are standalone heroes
  that can join any open campaign/lobby (Diablo-style).
  `GameDB.addCharacterToCampaign` enforces living membership and recovers
  first-time members while the campaign is in setup. `startCampaign`
  permanently closes setup at the first web DM turn or engine gameplay action.
  Removing a member retains an inactive membership row, so rejoining the same
  campaign never repeats recovery. Party queries return active members. Hosts
  surface `PartyMembershipError` for dead characters, missing records, or
  attempts to leave a party during active combat.
- **PlayerTurn.** For every player message the host builds
  `createPlayerTurn(speaker, characterIds)` from the real sender (the server-side
  WebSocket identity, never from client claims or model output) and passes it
  in `ActionContext.turn` for that whole DM turn. It's never persisted. It
  limits character-committing actions to the speaker's characters, allows one
  turn-consuming combat action per message (on that character's initiative
  turn), and one move per message. No `turn` = ungated (tests, an MCP game master).
- **Who plays whom** is saved per party member (`campaign_characters.player`, a
  player's name). Web players have no name of their own: they choose a character
  on the first screen and `join` a table as it (it joins the party if needed, and
  the seat and `player` take its name). MCP can't see the chat, so it settles a seat once
  per opened campaign: from that data, asking the person by elicitation (never the
  model) when the party names players, and builds a fresh PlayerTurn per tool call
  (who-acts only; no per-message limits). Hosts pass `ActionContext.playerAway`;
  the engine plays those characters' combat turns like an AI ally's
  (`autopilotIds`), unless nobody is here at all.
- **One DM toolset.** `dmActions` in the engine is the DM's tool list for every
  host. Hosts may add tools that aren't game actions (MCP's campaign setup) but
  never take a subset, so the app's DM and an MCP DM can't drift apart.
- **Every lasting change has a tool.** If the story can change something, the
  DM needs a way to record it: a rules action (`drop_item`, `move_to`, ...)
  or, for facts the rules don't model, `scene_note`. A DM that can't record a
  change narrates state the engine doesn't have.
- **Refusals say what to do instead.** Tool results are for the model:
  "Can't act for X … ask X's player and end your turn" beats "Error". Same
  for REST errors: tell the user which setting to change.
- **Fixed system prompt per session.** Live state goes in a `<game-state>` block
  appended to each player message (`buildStateNote`), so provider prompt caches
  and local llama.cpp KV caches keep working. Don't rebuild the system prompt
  mid-session.
- **Every model call goes through `LlmBinding`**, using `completeWith()` for one-shot calls
  (NPC brain, compaction, appearance) and `streamFn` for the agent. That's what
  lets hosts proxy calls and tests script them.
- **The DM rules text is shared.** `dmRules(playersSection)` in the engine builds
  it; the chat app uses `DM_SYSTEM_PROMPT`, and MCP swaps in its own Players
  section. Keep `DM_SYSTEM_PROMPT` byte-stable unless you mean to change it
  (prompt caches).
- **stdout belongs to MCP.** Over stdio, anything written to stdout corrupts the
  protocol. Engine code logs with `debug()` (stderr), and the MCP `main.ts`
  points `console.log` at stderr too. Never add stdout logging to the engine.
- **Tools run sequentially** (`toolExecution: 'sequential'`). pi-agent-core 0.73
  defaults to parallel, which would race on game state.
- Engine results use `{ content: [{ type: 'text', text }], details }`, the
  shape of both agent tool results and MCP tool results. Combat events are in
  `details.events` and also encoded in the text after `<!--COMBAT_EVENTS-->`.

## Conventions

- TypeScript strict, ESM, `moduleResolution: bundler`, extensionless relative
  imports. JSON imports need `with { type: 'json' }`. TS 6 needs explicit
  `"types": ["node"]` (in `tsconfig.base.json`).
- Tests: vitest. Pin dice with `setRandomSource` (`maxRolls()` / `minRolls()`
  in `packages/engine/test/helpers.ts`). Server tests use `scriptedLlm()`
  (`packages/server/test/helpers.ts`), a fake model via `streamFn`, plus a real
  HTTP + WebSocket server.
- The SQLite schema stays compatible with the original app's database
  (tables `campaigns`, `characters`, `campaign_characters`, `conversations`,
  `character_portraits`). Add columns with guarded `ALTER TABLE`; never
  rename or drop.
- `@mariozechner/pi-agent-core` 0.73: `agent.state.model` and `agent.state.messages`
  are plain settable properties; `agent.prompt(string)` stores the user message
  content as an array of parts, not a string.
- MCP SDK v2 (`@modelcontextprotocol/server` and `/client`, not the v1 `sdk`
  package). TypeBox schemas go in through `fromJsonSchema()` after a JSON round
  trip (drops TypeBox's symbol keys). MCP tests use
  `InMemoryTransport.createLinkedPair()`, plus one real stdio launch.
- Shell heredocs on this setup can eat backslashes. For scripted file edits,
  write the script to a file first, or use an editor tool.

## npm gotchas

- `npm install -w <pkg> <dep>` from the root silently did nothing here. Run
  `npm install <dep>` from inside the package folder instead.
- Deleting entries from `package-lock.json` leaves deps missing. To re-resolve,
  `rm -rf node_modules package-lock.json && npm install`.
- Root `overrides` pin patched `basic-ftp` and `sharp`; keep `npm audit` clean.
- `kokoro-js` is an optional dependency (heavy ML runtime). Code must still
  work when it's absent (`isKokoroAvailable()`).

## GPU voice (packages/server/kokoro-gpu, packages/server/qwen-tts-gpu)

- `TTS_PROVIDER=kokoro-gpu`: `tts/kokoro-gpu.ts` runs `uv run server.py` there
  (FastAPI + PyTorch Kokoro, OpenAI-style `/v1/audio/speech`) and talks to it
  with the openai-compatible client. uv-managed, `uv.lock` committed, `.venv`
  ignored.
- `TTS_PROVIDER=qwen3-tts`: `tts/qwen-gpu.ts` runs `uv run server.py` in
  `packages/server/qwen-tts-gpu` (FastAPI + `faster-qwen3-tts` CUDA Graphs, defaulting to
  `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice` on port 3502) and forwards per-chunk
  stage directions via the OpenAI-style `instructions` field. Also supports
  `VoiceDesign` checkpoints via `TTS_MODEL`.
- kokoro/misaki and qwen-tts need Python ≤ 3.12 (`.python-version` pins 3.12). Torch comes
  from the cu128 index on Windows/Linux. `en-core-web-sm` is a direct
  dependency in `kokoro-gpu` because misaki otherwise `pip install`s it at runtime, which
  fails in a uv venv.
- Both GPU voice children exit when stdin closes (`--exit-with-stdin`), so they
  can't outlive the Node process. A matching server already on the port is reused.
- kokoro-js on the GPU isn't an option on Windows: onnxruntime-node has no CUDA
  build there, and DirectML was slower than the CPU for Kokoro. CPU kokoro-js
  is the fallback.

## End-of-turn commits

- Before the final reply of every turn that changes repository files, commit
  the completed work with a clear, descriptive message and push it to the
  current branch's remote. This is standing authorization to commit and push;
  do not ask for confirmation each turn.
- Follow the **Concurrent Agent Development / Git Workflow** rules above. If
  overlapping edits, unresolved Git conflicts or locks, or unrelated outgoing
  commits prevent a safe commit or push, report the blocker rather than forcing
  completion.
- Run the checks appropriate to the changes before committing and report any
  failures in the final reply.
- Preserve unrelated work. Include pre-existing changes when the user asks to
  commit all uncommitted work; otherwise commit only the turn's changes.
- If there are no changes to commit, do not create an empty commit.
- Mention the commit hash, push status, and any remaining uncommitted work in
  the final reply.
- Do not add a new remote or force-push unless the user explicitly requests it.
