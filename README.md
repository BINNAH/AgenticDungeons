# AgenticDnD

An AI Dungeon Master for 5e-compatible tabletop campaigns. 1–4 players join
from any device; the DM narrates, voices NPCs, and runs combat, while a rules
engine keeps the game honest: the AI never rolls dice or edits HP itself.

Bring your own model: a cloud API key, or a local OpenAI-compatible server
(llama.cpp, Ollama, LM Studio, ...).

> **Status: early.** The rules engine is done and tested. The app server
> (DM agent, voice, portraits, multiplayer) and the web UI are next.

## Layout

```
packages/
  engine/   Rules + game state. Dice, SRD 5.1 data, combat, characters,
            campaign templates, and the actions the DM calls.
            No LLM, no HTTP.                                    ← done
  server/   DM agent, model/voice/image settings, API + multiplayer.  (next)
  web/      Web UI. The 3D scene view is an optional extra.           (next)
  mcp/      MCP server exposing the engine to any MCP client.         (later)
```

## The engine

Every action the DM can take (`move_to`, `unit_action`, `skill_check`,
`take_item`, `rest`, ...) is a plain object with a JSON Schema for its
parameters and an `execute(ctx, params)` function. Anything that hosts tools
can drive it: an agent framework, an MCP server, or a test.

```ts
import { GameDB, dmActions, onPlayerMessage } from '@agentic-dnd/engine';

const db = new GameDB('data/game.db');
const campaign = db.createCampaign({ name: 'The Goblin Cave' });

// When a player speaks, release any "wait for the player" combat gate.
onPlayerMessage(db, campaign.id);

// When the model calls a tool:
const action = dmActions.find(a => a.name === 'unit_action')!;
const result = await action.execute(
    {
        db,
        campaignId: campaign.id,
        actingCharacter: 'Aria', // who actually spoke; set by the host, never by the model
        npcBrain,                // optional: LLM-driven enemy/ally turns
    },
    { character_name: 'Aria', action_type: 'attack', target: 'goblin' },
);
```

Design rules the engine enforces:

- **Server-authoritative dice.** All rolls happen inside actions. The model
  decides *what* happens; the engine decides *how it turns out*.
- **No playing for other people.** `unit_action` only acts for the character
  whose player just spoke (`actingCharacter`), and combat waits for a real
  player message before a PC's turn (`onPlayerMessage`).
- **NPC turns are pluggable.** Pass an `NpcBrain` to have a model choose enemy
  and ally actions (the prompts and tool schemas are exported so every host
  asks the same way). Without one, NPCs use a built-in weighted attack.

Campaigns are JSON files. The bundled one is in
`packages/engine/src/campaigns/`; add your own folder with `addCampaignDir()`.

## Development

Requires Node 22+.

```bash
npm install
npm test          # vitest
npm run typecheck # strict tsc
```

Packages ship TypeScript source and run under `tsx`; there is no build step yet.

## License

MIT, see [LICENSE](LICENSE). Game rules data comes from the System Reference
Document 5.1 under CC-BY-4.0; see [NOTICE.md](NOTICE.md). This project is not
affiliated with Wizards of the Coast.
