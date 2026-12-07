# Possible Games for a Multi-Cartridge AI Tabletop Engine

> **Core thesis:** About 80% of this codebase is already a genre-agnostic multiplayer AI tabletop theater — verified seats, server-authoritative tools, fixed-prompt + live `<game-state>` caching, streaming multi-voice TTS with acting cues, Whisper voice input with dynamic glossaries, 12-expression reactive portraits, live image generation, 3D physics dice, and proactive AI characters.
>
> Swap the 5e rules cartridge for a different deterministic state engine + toolset + side panels, and entirely new multiplayer games emerge.

---

## Quick Comparison

| # | Concept | Mode | Core Vibe | Signature Hooks | Needs Beyond Current Platform |
|---|---|---|---|---|---|
| 1 | **Race for the White House** | Competitive | Rallies, debates, scandals, electoral map | Voice rallies, Dice, Public/Focus-Group Polls, Secret State Pick | Simultaneous phase, private scandals |
| 2 | **Situation Room** | Co-op / Semi-Co-op | *Cuban Missile Crisis* meets *Succession* | Public/Secret Votes, Crisis Clocks, Budget Sliders | Per-role asymmetric info |
| 3 | **Three-Body / Dark Forest** | Co-op / Asymmetric | Hard sci-fi survival, cosmic clocks, Wallfacers | Allocation, Secret Plans, Epoch Jumps, Dice | Private per-player state (Wallfacers) |
| 4 | **Murder on the Midnight Express** | Co-op (or 1 Traitor) | *Knives Out* / *Obra Dinn* mystery | Inspect, Interrogate, Present Evidence, Accusation Vote | Per-player locations, hidden NPC truth |
| 5 | **Black Flag & Broadsides** | Co-op Crew | Age of Sail pirates, ship roles, island hopping | Role-gated actions, Dice, Crew Mutiny Vote | Ship state + deck roles (lowest lift!) |
| 6 | **Objection! (Courtroom Drama)** | Competitive / Teams | *Ace Attorney* multiplayer trial | Buzzer ("OBJECTION!"), Present Evidence, Jury Meter | Buzzer hook, evidence contradiction engine |
| 7 | **The Traitors / Campfire Chaos** | Social Deduction | Reality TV challenges + alliances + eliminations | Dice challenges, Secret Elimination Ballot | Private whispers / side alliances |
| 8 | **Clockwork Heist** | Co-op | *Ocean's Eleven* / *Blades in the Dark* | Alert Clocks, Flashback Tool, Dice, Plan Vote | Very low lift (fits current co-op loop!) |
| 9 | **The Puzzle Box (Escape Room)** | Co-op | *Myst* meets *Keep Talking and Nobody Explodes* | Lock/Cipher Inputs, Combine Items, Inspect | Custom puzzle-input widget |
| 10 | **Last Winter Council** | Co-op / Factions | *Frostpunk* meets *Reigns* colony survival | Public/Secret Council Votes, Resource Sliders | Very low lift (fits current co-op loop!) |

---

## 1. Race for the White House (Election Campaign Sim)

**The pitch:** 2–4 players run against each other for President of the United States. Fly to swing states, hold live rally speeches over the mic, clash in moderated debates, dig up opposition research, survive October Surprises, and watch the electoral map flip live on Election Night.

- **Hard Engine State:**
  - **Electoral Map:** 10–15 key battleground states/regions (or all 50 grouped into regions), each with Electoral Votes, live polling `%` per candidate, Undecided `%`, Turnout, and Top Voter Priorities (Economy, Healthcare, Space, Security, Chaos/Memes).
  - **Candidate Sheets:** Campaign Cash (`$`), Days/Weeks remaining, Momentum, **Recorded Promises** (engine catches flip-flops!), and hidden **Scandal Cards**.
  - **Fixed Calendar:** e.g. 10 weeks to Election Day with tentpole events (*Primaries → Debate #1 → October Surprise → Debate #2 → Election Night*).
- **AI Tools:** `travel_to_state`, `hold_rally`, `buy_ad_blitz`, `run_attack_ad`, `dig_oppo_research`, `leak_scandal`, `take_donor_money`, `start_debate`, `issue_crisis_statement`, `call_election_night`.
- **Interactive Hooks:**
  - **3D Dice:** Crowd reception variance, oppo-research rolls, Election Night turnout swings.
  - **Secret Lock-In:** Pick next week's state & ad spend privately → simultaneous reveal (*"Both candidates accidentally booked rallies across the street from each other in Ohio"*).
  - **Buzzer:** Interrupt an opponent during a live debate for a rebuttal.
- **How Our Stack Shines:**
  - Hold Space / tap mic to **actually deliver a 15-second rally speech** via Whisper STT!
  - AI Debate Moderator + Cable News Pundits voiced via Qwen3-TTS with 12 expressive portraits.
  - Image gen automatically creates **cheesy campaign posters and attack ads** right in the chat feed.
  - AI rival candidates or panicked campaign managers chime in proactively using the existing ally-speech system.
- **Custom UI Panels:** Live **Electoral Map**, **Polling & Momentum Chart**, **Campaign Ledger** (cash, promises, scandals), **Breaking News Ticker**.

---

## 2. Situation Room (Geopolitical / Boardroom Crisis Sim)

**The pitch:** Players are cabinet secretaries (Defense, State, Intelligence, Treasury) — or rival executives in a *Succession*-style corporate meltdown — locked in a bunker as a live crisis spirals out of control. Every turn brings new intelligence cables, ticking clocks, and impossible trade-offs.

- **Hard Engine State:** Crisis Defcon / Escalation level, Public Approval, Treasury/Budget, Allied Trust, Intelligence Confidence, and ticking **Crisis Clocks** (e.g. *Missile Fleet Arrival: 4 turns*).
- **AI Tools:** `brief_intelligence`, `deploy_asset`, `open_backchannel`, `issue_press_release`, `propose_directive`, `leak_to_media`, `advance_crisis_clock`.
- **Interactive Hooks:**
  - **Public & Secret Cabinet Votes:** Force formal votes on military strikes, sanctions, or ousting the CEO (with AI advisors voting too!).
  - **Budget / Resource Sliders:** Split limited funding or political capital across departments.
  - **Binding Pacts:** Cut deals between ministers that the engine flags if broken.
- **How Our Stack Shines:** Voiced emergency news broadcasts, tense portrait expressions for foreign ambassadors and generals, auto-generated satellite recon / news-desk imagery, and optional **asymmetric memos** (Intelligence gets a private cable Defense doesn't see).

---

## 3. Three-Body / Dark Forest (Hard Sci-Fi Survival & Deterrence)

**The pitch:** Humanity has detected an incoming alien fleet centuries away — or your crew is trapped on a damaged deep-space vessel orbiting a chaotic three-star system. Less "pew-pew lasers," more cosmic dread, orbital math, secrecy, hibernation jumps, and Dark Forest deterrence.

- **Hard Engine State:** Ship/Civilization telemetry — Hull, Delta-v/Fuel, Oxygen, Reactor Heat, **Era State** (*Stable Era* vs. *Chaotic Era*), Fleet ETA, **Tech Tree / Research Clocks**, **Dark Forest Deterrence Meter**, and **Light-Speed Comms Queue** (messages arrive `N` turns later!).
- **AI Tools:** `allocate_power`, `launch_probe`, `run_simulation`, `transmit_signal`, `record_wallfacer_plan`, `hibernate_jump` (fast-forward decades!), `trigger_deterrence`.
- **Interactive Hooks:**
  - **Power / Research Allocation Sliders.**
  - **Secret Wallfacer Moves:** Each player maintains a private objective/plan known only to them and the engine while everyone (including AI advisors/Wallbreakers!) tries to deduce what they're actually building.
  - **Public / Secret Votes:** UN Crisis Council decisions or crew survival choices.
- **How Our Stack Shines:** Cold, eerie AI Ship Computer / UN Director narration, reactive sci-fi anomaly artwork when probes reach new systems, and AI crewmates arguing in chat when oxygen or deterrence drops.

---

## 4. Murder on the Midnight Express (Multiplayer Detective Mystery)

**The pitch:** A locked-room murder on a luxury train, manor house, or orbital station. Players split up to search rooms, interrogate nervous suspects, spot contradictions in alibis, pin clues to a shared corkboard, and unmask the killer before the train reaches the border.

- **Hard Engine State:**
  - **Immutable Truth Graph** (killer, motive, murder weapon, exact room-by-room timeline — so the LLM can *never* hallucinate a different killer or forget an alibi!).
  - **Per-Player Locations:** Players can split up across rooms and regroup to compare notes.
  - **Clue Registry** (undiscovered → discovered → examined) & **Suspect State** (stress, suspicion, known facts, prepared lies).
- **AI Tools:** `move_character`, `inspect_object`, `interrogate_suspect`, `present_evidence` (engine deterministically checks if the clue breaks the suspect's alibi!), `pin_to_corkboard`, `accuse_suspect`.
- **Interactive Hooks:**
  - **Public Vote:** Formal group accusation (*"Are we locking in Lady Evelyn as the killer?"*).
  - **Dice Rolls:** Sleight-of-hand lockpicking, reading body language, tailing a suspect quietly.
- **How Our Stack Shines:** **12-expression portraits** + acting cues make interrogating sweating, lying suspects genuinely thrilling. Optional **1-Traitor Mode** gives one player a secret alibi to defend.
- **Custom UI Panels:** **Evidence Corkboard**, **Suspect Dossiers**, **Timeline**, **Floorplan Map**.

---

## 5. Black Flag & Broadsides (Age of Sail Pirates)

**The pitch:** Your crew owns a leaky brigantine in a lawless archipelago of rival empires, haunted reefs, and treasure rumors. Instead of everyone playing the same combat loop, every player holds a **ship role** while hunting plunder, surviving storms, and keeping the crew from mutiny.

- **Hard Engine State:**
  - **Ship Sheet:** Hull, Sails, Cannons, Powder, Rum/Rations, Cargo Hold, **Crew Morale / Mutiny Risk**, Wind Direction, and Imperial Bounty.
  - **Sea Chart:** Connected islands, ports (with dynamic trade prices), and storm zones.
  - **Deck Roles** enforced by `PlayerTurn`: Captain, Helmsman, Master Gunner, Quartermaster/Navigator.
- **AI Tools:** `sail_to`, `fire_broadside`, `board_vessel`, `trade_cargo`, `bury_or_dig_treasure`, `pay_crew`, `parley`, `call_crew_vote`.
- **Interactive Hooks:**
  - **Public Vote:** Pirate Articles! Vote on splitting plunder, attacking a Navy galleon, or marooning a traitorous officer (with AI deckhands casting votes too!).
  - **3D Dice:** Broadsides, boarding duels, storm navigation, tavern gambling.
- **Why It's a Great Early Candidate:** Closest structural cousin to the current 5e engine — locations, NPCs, merchants, loot, and combat all map cleanly, making it one of the lowest-lift cartridges to build.

---

## 6. Objection! (Multiplayer Courtroom Drama)

**The pitch:** *Ace Attorney* meets improv theater. One player (or team) plays Defense, another plays Prosecution (or co-counsel vs. an AI Prosecutor), while the AI runs a dramatic Judge and voiced Witnesses hiding contradictions in their testimony.

- **Hard Engine State:** **Case File** (facts, evidence items, exact witness testimony statements with tagged contradictions), **Judge Patience / Penalties**, **Jury Lean Meter** (`-100` to `+100`), and **Trial Phase** (*Opening → Cross-Examination → Rebuttal → Closing → Verdict*).
- **AI Tools:** `call_witness`, `deliver_testimony`, `press_statement`, `present_evidence`, `sustain_or_overrule`, `shift_jury`, `deliver_verdict`.
- **Interactive Hooks:**
  - **Buzzer ("OBJECTION!"):** Slam the button during witness testimony or rival arguments to seize the floor.
  - **Evidence Picker:** Select the exact piece of evidence + statement to trigger an engine-verified contradiction breakdown!
  - **Jury Vote / Dice:** Final verdict tension if the jury is split.
- **How Our Stack Shines:** Over-the-top voiced witnesses whose portraits snap from *smug* → *sweating* → *panicked* when caught in a lie, plus dramatic courtroom moment illustrations.

---

## 7. The Traitors / Campfire Chaos (Reality TV Elimination Show)

**The pitch:** Players (plus a few AI contestants!) are trapped in a Scottish castle or desert island competing in absurd narrated challenges for a prize pot — except 1–2 contestants are secretly **Traitors** eliminating players each night while pretending to be best friends by day.

- **Hard Engine State:** Prize Pot, Contestant Roster (alive / banished / murdered, immunity shields), Secret Roles (`Faithful` vs. `Traitor`), Day/Night Phase, and Challenge Progress.
- **AI Tools:** `run_challenge_beat`, `award_shield`, `open_roundtable`, `cast_banishment_vote`, `night_elimination`, `reveal_role`.
- **Interactive Hooks:**
  - **3D Dice:** Ridiculous physical/mental challenge attempts.
  - **Secret Elimination Ballot:** Dramatic campfire/roundtable vote where everyone locks in a name, then votes are revealed one by one by the AI Host!
- **How Our Stack Shines:** A flamboyant voiced AI Host, **AI contestants who actually form alliances, defend themselves, and cast votes**, and private whisper channels so players can scheme behind each other's backs.

---

## 8. Clockwork Heist (Cinematic Caper Engine)

**The pitch:** *Ocean's Eleven* / *Blades in the Dark* — rob a floating sky-casino, a mob vault, or a museum gala. Zero sloggy grid combat; everything runs on **Position & Risk**, ticking **Security Alert Clocks**, **Stress**, and **Flashbacks** (*"Wait — spend 2 Stress: actually I bribed the pastry chef last Tuesday!"*).

- **Hard Engine State:** **Clocks** (Security Alert `0/6`, Vault Cracked `0/4`, Patrol Arrival `0/4`), Crew **Stress & Heat**, **Loadout Slots** (declare what gadget you packed *right when you need it*!), and active **Complications**.
- **AI Tools:** `attempt_action` (rolls d6 pool / dice for critical / full success / partial success with complication / fail), `tick_clock`, `trigger_flashback`, `declare_loadout_item`, `spend_stress`, `escape_score`.
- **Interactive Hooks:**
  - **3D Dice:** Fast risk/reward rolls where partial successes always keep momentum moving.
  - **Public Vote:** Pick the Approach (*Stealth / Deception / Assault / Social*) or decide whether to grab the bonus diamond when the alarm clock is at `5/6`!
- **Why It's Awesome:** Extremely fast pacing for phone/couch multiplayer, fits the current co-op platform almost immediately, and produces wild, cinematic scene art.

---

## 9. The Puzzle Box (Co-op Escape Room / Tactile Mystery)

**The pitch:** *Myst* meets *Keep Talking and Nobody Explodes*. Players wake up inside an abandoned clockwork observatory, sunken submarine, or alien vault. Every lock, wiring panel, pressure plate, and cipher is backed by real deterministic logic in the engine.

- **Hard Engine State:** Room graph, interactive **Mechanisms** (combination locks, symbol dials, circuit states, liquid valves, hidden compartments), Inventory items that actually combine, and a **Countdown Timer / Oxygen Meter**.
- **AI Tools:** `examine_mechanism`, `enter_code`, `toggle_switch`, `combine_items`, `use_item_on`, `give_subtle_hint`.
- **Interactive Hooks:**
  - **Lock / Keypad / Cipher Widget:** Players punch in the code or arrange symbols directly in a tactile UI prompt; the engine validates it strictly so the AI can't fudge or accidentally blurt out the answer.
  - **Public Vote:** Risky irreversible choices (*"Cut the red wire or pull the emergency flood lever?"*).
- **How Our Stack Shines:** Live close-up image generation of mysterious artifacts/inscriptions, eerie ambient narration, and optional **split-room mode** where Player A sees the symbols and has to describe them over voice to Player B at the control console!

---

## 10. Last Winter Council (Colony / Kingdom Survival)

**The pitch:** *Frostpunk* meets *Reigns* as a multiplayer council. You and your friends govern a freezing steampunk city, a medieval village, or a Mars settlement. Each day, voiced citizens march into the council hall with urgent (or ridiculous) petitions, and every decision shifts survival meters.

- **Hard Engine State:** **Survival Meters** (Food, Fuel/Power, Treasury, Morale, Unrest, Health), **Active Laws / Edicts**, **Faction Dispositions** (Engineers, Workers, Merchants, Zealots), and **Days Survived / Incoming Storm ETA**.
- **AI Tools:** `present_petition`, `call_council_vote`, `enact_law`, `allocate_rations`, `dispatch_expedition`, `advance_day`.
- **Interactive Hooks:**
  - **Public Vote (Core Loop!):** Almost every turn culminates in a formal Council Vote on a law, ration cut, or petition — with AI councilors or faction reps chiming in and casting weighted votes!
  - **Resource Sliders:** Allocate daily fuel/food across districts.
  - **3D Dice:** Expedition survival & crisis rolls.
- **Why It's Awesome:** Built *around* the Public Vote hook — could be prototyped super quickly once Public Vote exists, and plays hilariously whether your group takes it seriously or runs the colony into absurd tyranny.

---

## Platform Unlock Roadmap (How Ideas Build on Each Other)

You don't need every platform feature on day one. Each small platform primitive unlocks a whole wave of cartridges:

1. **Public Vote Hook** *(works in 5e immediately!)* → unlocks **Last Winter Council**, **Clockwork Heist**, **Black Flag & Broadsides**
2. **`GameCartridge` Engine Seam** *(decouple 5e from `Table` / `routes` / `PlayPage`)* → lets multiple games live side by side in the same app & SQLite DB
3. **Simultaneous "Plan → Reveal" + Secret Ballot** → unlocks **Race for the White House**, **Situation Room**, **The Traitors**
4. **Private Per-Player State / Whispers** → unlocks **Wallfacers (Three-Body)**, **Hidden Traitors**, **Scandal Files**, **Asymmetric Intel**, **Split-Party Mysteries**
5. **Buzzer & Custom Input Widgets** → unlocks **Live Debates**, **Objection! Courtroom**, **The Puzzle Box**
