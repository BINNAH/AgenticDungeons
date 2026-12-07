# Handoff: Carving Out the Minimal `GameCartridge` Seam

> **Status:** Ready to implement.
> **Prerequisite completed:** Genre-agnostic **Public Vote** (`call_vote`, `PublicVoteGate`, AI ally voting, and live/persisted UI cards) landed in commit `f732ed9`. See [possible_games.md](../possible_games.md) for the candidate cartridges we want to support next.

---

## 1. Goal

Turn the platform into a **multi-cartridge AI tabletop engine** by carving out a **minimal `GameCartridge` seam**, with the existing **5e rules engine wrapped as Cartridge #1 (`'5e'`)** — with **zero behavior change** for existing 5e campaigns, characters, web UI, and MCP workflows.

Once this seam lands, adding Game #2 (e.g., *Race for the White House*, *Last Winter Council*, *Murder on the Midnight Express*) should require implementing a new cartridge module + lightweight web UI panels without touching `Table`, `Hub`, voice/STT, portraits, checkpoints, or the core WebSocket loop.

---

## 2. Non-Goals (Keep This Focused)

- **Do not rewrite 5e rules or split packages prematurely.** Keep `@agentic-dungeons/engine` intact and wrap it as the `'5e'` cartridge first. Splitting into `@agentic-dungeons/core` + `@agentic-dungeons/game-5e` can happen later once a second real cartridge exists.
- **Do not break existing SQLite databases.** All schema changes must use guarded `ALTER TABLE` statements (never rename or drop columns), defaulting existing rows to `game_type = '5e'`.
- **Do not build Game #2 in the same PR.** Prove the seam with a tiny in-memory test cartridge in Vitest (`council-test`) instead.
- **Do not build competitive primitives yet** (private whispers, secret ballots, simultaneous Plan → Reveal). Those belong in a follow-up right before building a competitive game like *Race for the White House*.

---

## 3. Current Coupling Audit (What Actually Needs a Seam)

About 75–80% of the repo (multiplayer WebSockets, seats, presence, table chat, checkpoints, compaction, streaming TTS + acting cues, Whisper STT, 12-expression portraits, scene illustrations, 3D dice, `PublicVoteGate`) is already genre-agnostic.

Actual 5e coupling lives in four targeted places:

### A. Database (`packages/engine/src/db.ts`)
- `campaigns` has no `game_type` column yet.
- `characters` has 5e-specific columns (`race`, `class`, `level`, `stats`, `hp_max`, `hp_current`, `ac`, `inventory`, `spell_state`, `xp`, `fighting_style`), which works for 5e and can coexist with a generic `sheet_json TEXT` column for non-5e cartridges (e.g., a Candidate profile, Minister portfolio, or Detective dossier).
- `campaigns.game_state` is already a JSON blob — cartridges can own their own JSON shape inside it!

### B. Server (`packages/server/src/`)
- **`table.ts` (~1,680 lines):** Directly imports `dmActions`, `DM_SYSTEM_PROMPT`, `buildSystemPrompt`, `buildStateNote`, `createPlayerTurn`, `getCampaignTemplate`, `npcsAtLocation`, `lootAt`, `getEffectiveHp`, `getConditions`, `InitiativeGate`, `CombatPictures`, `ArenaBackgrounds`, and `allySceneContext` (5e-specific fields).
- **`routes.ts` (~809 lines):** Mixes generic routes (sessions, audio, portraits, status, server control, campaign CRUD) with 5e routes (SRD weapons/armor/spells/monsters, level-up, `str..cha` stats validation, fighting styles, 5e campaign templates).
- **`scene.ts`:** `describeScene` / `describeStartLocation` assume 5e templates (`locations`, `npcs`, `enemies`, `quests`).
- **`stt/prompt.ts`:** Hardcodes `'Fantasy adventure vocabulary: '` + SRD spell names.
- **`tts/voices.ts`:** Uses `matchTemplateNpc` for NPC voice casting.
- **`images/locations.ts`, `images/combat.ts`, `images/arenas.ts`, `images/moments.ts`:** Read 5e `GameState` fields (`templateId`, `currentLocationId`, `combat`, `enemies`).
- **`app.ts`:** Instantiates `GameDB`, `Hub`, `createRoutes`, and image services directly for 5e.

### C. Web (`packages/web/src/`)
Most `@agentic-dungeons/engine` imports in `packages/web` are already generic (`DiceAppearance`, `isPublicVoteResult`). The genuinely 5e-coupled UI is nicely isolated to:
- **Character/seat creation & sheets:** `NewCharacterPage.tsx`, `CharacterPage.tsx`, `components/sheet/*`
- **Combat UI:** `BattlePanel.tsx`, `BattlesPanel.tsx`, `components/combat/*`, `play/combat-story-tiles.ts`
- **Party sidebar vitals:** `SidebarParty.tsx` (HP bar, AC, XP progress)
- **Session panels:** `PlayPage.tsx` (`Scene`, `Map`, `Quests`, `Notes`, `Battles`, `Character`)
- **Tool cards:** `play/items.tsx` (`SkillCheck`, `SavingThrowCard`, `CombatChronicleCard`, `Travel`)

### D. MCP (`packages/mcp/src/`)
- Currently exposes `dmActions` + 5e campaign/character setup tools. Keep MCP pointed at the `'5e'` cartridge initially (or accept an optional `cartridge` parameter in `createGameMcpServer`).

---

## 4. Target `GameCartridge` Contract (Minimal First Cut)

Keep the interface small and pragmatic — only abstract what `Table`, `routes.ts`, and `PlayPage` actually call today.

### Server / Engine Cartridge (`packages/server/src/cartridge.ts` or `@agentic-dungeons/engine`)

```ts
export interface CartridgeMetadata {
    /** Stable key persisted in `campaigns.game_type` (e.g. '5e', 'election-sim'). */
    id: string;
    /** Display name shown when creating a new campaign (e.g. '5e Fantasy Tabletop'). */
    name: string;
    description: string;
    /** Player-facing labels so generic UI doesn't hardcode "DM" or "Character". */
    labels: {
        gm: string;          // e.g. 'Dungeon Master' | 'Moderator' | 'Narrator'
        participant: string; // e.g. 'Character' | 'Candidate' | 'Investigator'
        session: string;     // e.g. 'Campaign' | 'Election' | 'Case'
    };
}

export interface GlossaryInput {
    prefix: string;        // e.g. 'Fantasy adventure vocabulary' | 'US election terms'
    groups: string[][];    // round-robin prioritized terms for Whisper STT
}

export interface CartridgeTurnHooks {
    /** Optional game-specific extra context hooks (e.g. 5e initiative & player dice). */
    buildActionContext?: (base: ActionContext, toolCallId: string) => ActionContext;
    /** Optional post-processing of tool results (e.g. 5e dice appearance/throws). */
    afterToolExecute?: (toolCallId: string, actionName: string, params: unknown, result: ActionResult) => ActionResult;
    /** Optional side effects after a tool ends (e.g. 5e combat art, arena backdrops, highlights). */
    onToolEnd?: (toolCallId: string, toolName: string, text: string, result: ActionResult, isError: boolean) => void;
    /** Optional AI voter resolver when `call_vote` includes AI participants. */
    decideAiVote?: (voter: PublicVoteVoter, request: PublicVoteRequest) => Promise<{ optionId: string | null; reason?: string } | null>;
}

export interface GameCartridge {
    readonly meta: CartridgeMetadata;

    /** The GM's toolset for this game (all use the shared `GameAction` TypeBox format). */
    readonly actions: readonly GameAction<any>[];

    /** Fixed per-session system prompt (prompt/KV-cache friendly). */
    buildSystemPrompt(db: GameDB, campaign: Campaign, participants: CampaignCharacter[]): string;

    /** Live `<game-state>` block appended to each player message. */
    buildStateNote(
        db: GameDB,
        campaignId: string,
        playerAway?: (participantId: string) => boolean,
        systemErrors?: readonly string[],
    ): string;

    /** Build a per-message `PlayerTurn` enforcing seat ownership / pacing rules. */
    createPlayerTurn(speaker: string, participantIds: string[]): PlayerTurn;

    /** Player-safe scene view sent over WS (`null` if this game has no scene panel). */
    describeScene(db: GameDB, campaignId: string, state: unknown): SceneView | null;

    /** Bounded vocabulary list for Whisper STT (`stt/prompt.ts`). */
    getGlossary(db: GameDB, campaignId: string): GlossaryInput;

    /** Default initial state JSON when starting a new campaign of this game type. */
    initialGameState(templateId?: string): Record<string, unknown>;

    /** Optional Express router mounted under `/api/games/:gameType/...` for game-specific REST endpoints. */
    createRouter?(deps: { db: GameDB; store: SessionStore }): Router;

    /** Optional per-table hook factory for games with custom gates/media (like 5e combat). */
    createTableHooks?(table: TableHookHost): CartridgeTurnHooks;
}
```

> **Design note:** Notice `onPublicVote` is **already** on `ActionContext` and handled directly by `Table` via `PublicVoteGate` — every cartridge gets `call_vote` (or its own custom vote wrapper) for free without duplicating gate logic!

### Web UI Cartridge (`packages/web/src/games/types.ts`)

```ts
export interface WebGameCartridge {
    id: string;
    name: string;
    labels: { gm: string; participant: string; session: string };
    /** Side panel tabs for `PlayPage` (5e: Scene, Map, Quests, Notes, Battles, Character). */
    useSessionPanels?: (ctx: { openPanel: (id: string) => void }) => SessionPanelItem[];
    /** Render the active cartridge side panel body. */
    renderPanel?: (panelId: string, onClose: () => void) => ReactNode;
    /** Optional custom tool-card renderer; return `null` to fall back to generic/shared cards (including PublicVoteCard!). */
    renderToolCard?: (item: Extract<Item, { kind: 'tool' }>, ctx: ToolCardContext) => ReactNode | null;
    /** Optional custom sidebar participant badge (5e: HP/AC/XP; Election: Cash/Polls). */
    renderParticipantMeta?: (member: PartyMember) => ReactNode;
    /** Whether this cartridge uses the 5e live battlefield stage (`BattlePanel`). */
    supportsBattleStage?: boolean;
}
```

---

## 5. Step-by-Step Execution Plan

Implement in **5 small, independently testable phases** (commit after each passing phase):

### Phase 1 — Schema & Cartridge Registry
1. In `packages/engine/src/db.ts`:
   - Guarded `ALTER TABLE campaigns ADD COLUMN game_type TEXT NOT NULL DEFAULT '5e'`.
   - Guarded `ALTER TABLE characters ADD COLUMN sheet_json TEXT` (optional JSON payload for non-5e games; unused by 5e).
   - Expose `game_type` on `Campaign` in `packages/engine/src/types.ts` and accept optional `game_type` in `db.createCampaign(...)` (defaulting to `'5e'`).
   - Make `db.loadGameState` / `db.saveGameState` remain 5e-typed for existing callers, plus add generic `db.loadRawGameState(campaignId): Record<string, unknown>` and `db.saveRawGameState(campaignId, state)` helpers for non-5e cartridges.
2. Add `packages/server/src/cartridges/registry.ts`:
   - `CartridgeRegistry` with `register(cartridge)`, `get(id)`, `require(id)`, `list()`.
   - Add `GET /api/games` endpoint returning `registry.list().map(c => c.meta)` so the web UI can discover installed cartridges.
   - Allow `GameServerOptions` in `packages/server/src/app.ts` to accept optional `cartridges?: GameCartridge[]` (always registering `'5e'` by default).

### Phase 2 — Wrap 5e as Cartridge #1 (`cartridge5e`)
1. Create `packages/server/src/cartridges/dnd5e.ts` implementing `GameCartridge`:
   - `meta.id = '5e'`, `actions = dmActions`.
   - `buildSystemPrompt`, `buildStateNote`, `createPlayerTurn` delegate directly to `@agentic-dungeons/engine`.
   - `describeScene` delegates to `packages/server/src/scene.ts`.
   - `getGlossary` moves the 5e-specific logic out of `packages/server/src/stt/prompt.ts` (which becomes a 15-line generic round-robin formatter calling `cartridge.getGlossary(...)`).
   - `decideAiVote` wraps the existing `allySceneContext` + `npcBrain.decideAllyVote` lookup.
2. **Zero behavior change** — every existing test should pass untouched.

### Phase 3 — Route `Table` & `app.ts` Through the Active Cartridge
1. In `Table` (`packages/server/src/table.ts`):
   - Look up `this.cartridge = deps.cartridges.require(campaign.game_type ?? '5e')`.
   - Replace direct references to `dmActions`, `buildSystemPrompt`, `buildStateNote`, `createPlayerTurn`, and `describeScene` with `this.cartridge.*`.
   - Guard 5e-only behaviors behind cartridge hooks (or `cartridge.meta.id === '5e'` as a clean interim bridge where `CombatPictures` / `ArenaBackgrounds` / `InitiativeGate` / `allyProactiveChat` live — move them into `createTableHooks` cleanly so non-5e tables never touch `combat` or `dyingPCs`!).
   - In `waitForPublicVote`, use `this.cartridge`'s `decideAiVote` hook instead of directly reading 5e `GameState`.
2. In `routes.ts`:
   - Mount each registered cartridge's optional `createRouter` at `/games/:gameId`.
   - Keep all existing 5e routes (`/srd`, `/templates`, `/characters/:id/level-up`, etc.) at their exact current paths for 100% backwards compatibility.
   - Include `game_type` in campaign list/detail responses.

### Phase 4 — Web UI Cartridge Registry
1. Create `packages/web/src/games/registry.ts` and `packages/web/src/games/dnd5e.tsx`:
   - Register `'5e'` with the existing 5e panels (`Scene`, `Map`, `Quests`, `Notes`, `Battles`, `Character`) and `supportsBattleStage: true`.
2. Update `PlayPage.tsx` and `PlaySurface.tsx`:
   - Look up the active web cartridge from `campaign.game_type ?? '5e'`.
   - Render panels from the cartridge while keeping `Transcript`, `PublicVoteDock`, `SeatBar`, `Composer`, TTS/STT, and Portraits shared!
   - Keep `ResolvedPublicVoteCard` / `PendingPublicVoteCard` in the shared tool renderer (`items.tsx`), delegating game-specific tool cards (`SkillCheck`, `CombatChronicleCard`, `Travel`) to the cartridge's `renderToolCard`.
3. Update `CampaignsPage.tsx` (only when >1 cartridge is registered, show a simple game-type selector when creating a new campaign — so with only `'5e'` installed, the UI stays clean and uncluttered!).

### Phase 5 — Proof Cartridge End-to-End Test
Create `packages/server/test/cartridge-seam.test.ts`:
- Define a tiny (~60-line) standalone **non-5e** test cartridge (`id: 'council-test'`, e.g. a mini *Last Winter Council* with `food` & `morale` meters, a `pass_edict` tool, and `call_vote` reusing `ctx.onPublicVote`!).
- Boot `createGameServer({ ..., cartridges: [councilTestCartridge] })`, create a campaign with `game_type: 'council-test'`, connect 2 WebSocket `TestClient` players, run a scripted LLM turn that calls `call_vote` + `pass_edict`, cast votes, and verify:
  - Custom system prompt & `<game-state>` note reached the LLM (with zero 5e text!).
  - Public vote ran live over WebSocket and returned the tally.
  - Custom game state persisted in SQLite and broadcast cleanly over `game_state`.
  - STT `transcriptionPrompt` returned the cartridge's custom glossary.

---

## 6. Follow-Up Primitives (After the Seam Lands)

Depending on which game from [possible_games.md](../possible_games.md) gets built first:

- **Ready immediately after this handoff (no extra platform work):**
  - *Last Winter Council* (meters + petitions + `call_vote`)
  - *Clockwork Heist* (clocks + stress + flashbacks + dice + `call_vote`)
  - *Black Flag & Broadsides* (ship sheet + deck roles + dice + `call_vote`)
- **Needs 2 small platform additions first (for competitive / hidden-info games like *Race for the White House*, *Three-Body*, *The Traitors*, *Murder Mystery*):**
  1. **Private Per-Player State & Whispers:** `buildPrivateStateNote(playerId)` + targeted `sendToSeat(playerId, msg)` WS events (for secret scandals, Wallfacer plans, hidden traitor roles, private clues).
  2. **Simultaneous "Plan → Reveal" Gate (`SecretChoiceGate`):** Mirror `PublicVoteGate`, except choices stay hidden until everyone locks in, then reveal simultaneously (e.g., picking which swing state to visit next week, or secret elimination ballots).

---

## 7. Repo Conventions & Gotchas for the Next Agent

- **No WotC trademarks** (`D&D`, `Dungeons & Dragons`) in committed code, docs, or UI copy — use `5e` / `tabletop RPG`.
- **SQLite compatibility:** Always use guarded `ALTER TABLE`; never drop or rename existing columns.
- **No stdout in `packages/engine`:** `stdout` belongs to MCP stdio.
- **Verification commands:**
  - `npm run typecheck` — must be 100% clean across all 4 packages.
  - `npm run build` — verify web bundle builds cleanly (and remember browser imports from `@agentic-dungeons/engine` must use subpath exports that don't import `better-sqlite3`).
  - `npx vitest run` — note that socket-binding tests in `packages/server/test/*-server.test.ts` require running outside the Windows network sandbox if loopback binding is restricted.
  - Known pre-existing unrelated failure as of `f732ed9`: `packages/web/test/dice-result.test.ts` (`withholds the chat dice and outcome until the animation finishes`) — do not silently modify it unless investigating dice animations separately.
- **Concurrent agents:** Always check `git status` before committing and use `git commit --only -m "..." -- <your files>`.
