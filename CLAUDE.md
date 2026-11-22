# CLAUDE.md

Guidance for Claude Code (and humans) working in this repo.

## What this is

AgenticDnD: an AI Dungeon Master for 5e-compatible tabletop campaigns.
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
npm start            # standalone server on :3500 (reads .env; see .env.example)
npm run dev          # same, with reload
```

Packages ship TypeScript source (`exports` → `./src/index.ts`) and run under
`tsx`. There's no build step for the backend.

## Layout

- `packages/engine` (`@agentic-dnd/engine`): pure rules and state. Dice, SRD 5.1
  data, characters, combat, campaign templates, `GameDB` (SQLite), and the
  `GameAction`s the DM calls. **No LLM, no HTTP.**
- `packages/server` (`@agentic-dnd/server`): `createDndServer()` returns a router
  and a WebSocket handler (mountable in another app); `main.ts` is the
  standalone entry. DM agent, tables, providers, REST, WS protocol.
- `packages/web`: the web UI (in progress). `main.ts` serves `packages/web/dist` when it exists.

## Architecture rules

- **The engine decides outcomes; the model decides intent.** Dice, HP, loot,
  movement, and NPC turns resolve inside engine actions. Never let model
  output set game state directly.
- **PlayerTurn.** For every player message the host builds
  `createPlayerTurn(speaker, characterIds)` from the real sender (the server-side
  WebSocket identity, never from client claims or model output) and passes it
  in `ActionContext.turn` for that whole DM turn. It's never persisted. It
  limits character-committing actions to the speaker's characters, allows one
  turn-consuming combat action per message (on that character's initiative
  turn), and one move per message. No `turn` = ungated (tests, MCP).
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

## npm gotchas

- `npm install -w <pkg> <dep>` from the root silently did nothing here. Run
  `npm install <dep>` from inside the package folder instead.
- Deleting entries from `package-lock.json` leaves deps missing. To re-resolve,
  `rm -rf node_modules package-lock.json && npm install`.
- Root `overrides` pin patched `basic-ftp` and `sharp`; keep `npm audit` clean.
- `kokoro-js` is an optional dependency (heavy ML runtime). Code must still
  work when it's absent (`isKokoroAvailable()`).

## Git

Commit at milestones with clear messages; never push or add a remote without
the owner's say-so.
