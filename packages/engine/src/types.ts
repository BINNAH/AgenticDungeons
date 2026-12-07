/**
 * Core game types shared by the database, rules, and actions.
 */

import type { DiceAppearance } from './dice-appearance';

export interface CharacterStats {
    str: number;
    dex: number;
    con: number;
    int: number;
    wis: number;
    cha: number;
}

export type Ability = keyof CharacterStats;

export type FightingStyle = 'defense' | 'dueling' | 'archery' | 'great_weapon_fighting';

export type ConditionName =
    | 'blinded'
    | 'charmed'
    | 'deafened'
    | 'frightened'
    | 'grappled'
    | 'incapacitated'
    | 'invisible'
    | 'paralyzed'
    | 'petrified'
    | 'poisoned'
    | 'prone'
    | 'restrained'
    | 'stunned'
    | 'unconscious'
    | 'hidden'
    | 'turned';

export interface ActiveCondition {
    condition: ConditionName;
    /** Combatant/caster ID that applied this condition (for concentration / frightened / turned tracking). */
    sourceId?: string;
    /** SRD spell index that caused this condition (e.g. 'hold-person', 'web', 'sleep'). */
    spell?: string;
    /** Optional end-of-turn saving throw to end this condition (e.g. Hold Person WIS save). */
    saveEndOfTurn?: { ability: Ability; dc: number };
    /** Remaining combat rounds (undefined = until cleared / spell ends / combat ends). */
    roundsLeft?: number;
    /** Clears automatically if the creature takes damage (e.g. Sleep, Turn Undead). */
    clearOnDamage?: boolean;
}

export interface ConcentrationState {
    spell: string;
    spellName: string;
    targets: string[];
    slotLevel: number;
    saveDc?: number;
}

export interface ActiveEffect {
    id: string;
    spell: string;
    spellName: string;
    casterId: string;
    slotLevel: number;
    /** Flat AC bonus (+5 Shield, +2 Shield of Faith, +2 Haste, +1 Warding Bond). */
    acBonus?: number;
    /** Base AC formula when unarmored: acBase + DEX (+2 shield), e.g. 13 for Mage Armor. */
    acBase?: number;
    /** Bonus max HP granted (Aid: +5 per slot level from 2nd). */
    hpMaxBonus?: number;
    /** Bonus dice on attack rolls and saving throws (Bless: "1d4"). */
    attackSaveBonusDice?: string;
    /** One-shot bonus dice on next ability/skill check (Guidance: "1d4"). */
    skillCheckBonusDice?: string;
    /** Next attack against this target has advantage (Guiding Bolt). */
    grantNextAttackAdvantage?: boolean;
    /** Speed reduction / slowed note (Ray of Frost). */
    slowedNote?: string;
    /** Start-of-enemy-turn aura save/damage (Spirit Guardians). */
    aura?: { dice: string; damageType: string; saveAbility: Ability; dc: number };
    /** Expires at the start or end of caster's next turn. */
    expiresOnCasterTurn?: 'start' | 'end';
    /** Expires at the end of target's next turn (Command). */
    expiresOnTargetTurn?: 'end';
    /** True when tied to caster's concentration. */
    concentration?: boolean;
    /** Extra effect detail (e.g. Spiritual Weapon damage dice, Command word, Bestow Curse note). */
    detail?: string;
}

// ── Equipment & Inventory ───────────────────────────────────────────

export interface EquippedItems {
    weapon?: string;   // SRD weapon index, e.g. "longsword"
    armor?: string;    // SRD armor index, e.g. "chain-mail"
    shield?: boolean;  // whether a shield is equipped
}

export interface InventoryItem {
    index: string;     // SRD item index or custom identifier
    name: string;      // display name
    quantity: number;
    type: 'weapon' | 'armor' | 'shield' | 'item';
}

export interface CharacterInventory {
    equipped: EquippedItems;
    items: InventoryItem[];
    gold: number;
}

// ── Spell State ─────────────────────────────────────────────────────

export interface SpellSlotLevel {
    max: number;
    used: number;
}

export interface SpellSlotState {
    slots: Record<number, SpellSlotLevel>; // key is spell level (1-9)
    knownSpells: string[];    // SRD spell indices
    preparedSpells: string[]; // subset of known (for prepared casters)
    cantrips: string[];       // SRD cantrip indices
}

// ── Campaigns & Characters ──────────────────────────────────────────

export interface Campaign {
    id: string;
    name: string;
    setting: string | null;
    dm_notes: string | null;
    created_at: number;
    updated_at: number;
}

export interface Character {
    id: string;
    name: string;
    gender: string | null;
    race: string | null;
    class: string | null;
    level: number;
    backstory: string | null;
    appearance: string | null;
    appearance_expanded: string | null;
    portrait: string | null;
    stats: CharacterStats | null;
    hp_max: number | null;
    hp_current: number | null;
    ac: number | null;
    inventory: CharacterInventory | null;
    spell_state: SpellSlotState | null;
    /** TTS voice id for this character (app-defined, e.g. a Kokoro voice). */
    voice_id: string | null;
    /** Shared dice cosmetics. Absent/null on characters that have not chosen a style. */
    dice_appearance?: DiceAppearance | null;
    /** Cumulative experience points earned. */
    xp: number;
    /** Fighter Fighting Style (L1): defense, dueling, archery, or great_weapon_fighting. */
    fighting_style?: FightingStyle | null;
    /** Timestamp when the character permanently died (3 failed death saves). Null = alive. Record is kept as a tombstone. */
    died_at: number | null;
    created_at: number;
    updated_at: number;
}

export interface CampaignCharacter extends Character {
    is_active: boolean;
    joined_at: number;
    /** When true the character is an AI-controlled party ally in combat. */
    auto_combat: boolean;
    /** Who plays this character: the name of the last player who took them. Null = nobody yet. */
    player: string | null;
}

// ── Game State ──────────────────────────────────────────────────────

export interface Enemy {
    id: string;
    name: string;
    hp: number;
    hp_max: number;
    ac: number;
    attack_bonus: number;
    damage: string;       // dice formula, e.g. "1d6+2"
    cr: number;           // challenge rating
    srd_index?: string;   // links to SRD monster for multi-action lookup
    /** Set when this enemy is a campaign template NPC (links combat state back to GameState.npcs). */
    npcId?: string;
}

/** An item held by a campaign NPC (personal gear, gifted item, or merchant stock). */
export interface NpcItem extends InventoryItem {
    /** Asking price in gp when for sale. Undefined = personal possession, not listed for sale. */
    price?: number;
}

export type NpcDisposition = 'hostile' | 'unfriendly' | 'neutral' | 'friendly' | 'allied';

/** Live per-campaign state for a template NPC (HP, status, disposition, attitude notes, gold, inventory). */
export interface NpcState {
    status: 'alive' | 'dead';
    hp: number;
    hp_max: number;
    hostile?: boolean;
    /** Lasting social disposition toward the party (defaults to 'neutral'; synced with `hostile` when 'hostile'). */
    disposition?: NpcDisposition;
    /** Capped list of concrete reasons behind how this NPC feels toward the party. */
    attitudeNotes?: string[];
    gold: number;
    items: NpcItem[];
    /** Prevents dropping death loot more than once. */
    lootDropped?: boolean;
}

export interface CombatantEntry {
    id: string;
    name: string;
    type: 'pc' | 'npc' | 'ally';
    initiative: number;
}

// ── 2D Tactical Combat Grid ─────────────────────────────────────────

export interface GridCoord {
    x: number;
    y: number;
}

/**
 * Compact semantic tile palette shared by static templates and future AI-generated maps:
 * - `.`: open walkable ground (5 ft)
 * - `#`: wall / building (impassable, blocks line of sight)
 * - `O`: low obstacle / cover like well, cart, anvil, boulder (impassable, +2 AC half cover)
 * - `~`: difficult terrain like creek, mud, rubble (walkable, 10 ft per square)
 * - `=`: bridge / boardwalk over water (walkable, 5 ft)
 * - `T`: tree / pillar (impassable, +2 AC half cover)
 * - `F`: hearth / fire / brazier (impassable, +2 AC half cover)
 */
export type GridTile = '.' | '#' | 'O' | '~' | '=' | 'T' | 'F';

export type GridTheme = 'village' | 'forest' | 'dungeon' | 'tavern' | 'road' | 'cave';

export interface GridLandmark {
    id: string;
    name: string;
    x: number;
    y: number;
    w?: number;
    h?: number;
    description?: string;
}

/** Declarative 2D tactical grid template attached to a location or generated dynamically. */
export interface BattleGridTemplate {
    width: number;
    height: number;
    /** Row strings of length `width`, top (`y = 0`) to bottom (`y = height - 1`). */
    rows: string[];
    theme: GridTheme;
    /** Optional campaign-relative path to a painted top-down backdrop image. */
    background?: string;
    landmarks: GridLandmark[];
    spawns: {
        party: GridCoord[];
        enemies: GridCoord[];
        /** Optional named starting squares keyed by template NPC id (e.g. `elder_maren`). */
        npcs?: Record<string, GridCoord>;
    };
}

export interface GridTokenPosition {
    x: number;
    y: number;
    /** Base movement speed in feet (e.g. 30, 25, 35, 40). */
    speed: number;
}

/** Live tactical grid state stored inside `CombatState` for the duration of a fight. */
export interface BattleGridState {
    width: number;
    height: number;
    rows: string[];
    theme: GridTheme;
    /** Optional campaign-relative path to a painted backdrop (resolved to URL by hosts). */
    background?: string;
    landmarks: GridLandmark[];
    /** Combatant ID → current position & base speed. */
    tokens: Record<string, GridTokenPosition>;
}

export interface CombatState {
    active: boolean;
    round: number;
    initiative: CombatantEntry[];
    currentTurn: number;  // index into initiative
    enemies: Enemy[];
    log: string[];
    /** Active 2D tactical grid when fighting in a grid-enabled area. */
    grid?: BattleGridState;
    /** True once the current turn's combatant has spent their main Action (tracked in grid combat). */
    actionUsed?: boolean;
    /** Remaining movement in feet on the current turn (tracked in grid combat). */
    movementRemaining?: number;
    /** Maximum movement budget for the current turn in feet (increases on Dash). */
    movementMax?: number;
    /** Combatant IDs that took the Disengage action this turn (immune to opportunity attacks). */
    disengaged?: string[];
    /** Combatant IDs currently taking the Dodge action (attacks against them have disadvantage until their next turn). */
    dodging?: string[];
    /** Combatant IDs with advantage on their next attack roll (e.g. from the Help action). */
    helped?: string[];
    /** Combatant IDs using Reckless Attack (advantage on their melee STR attacks this turn; attacks against them have advantage until their next turn). */
    reckless?: string[];
    /** Combatant IDs with an extra action on their current turn (from Action Surge). */
    actionSurged?: string[];
    /** Whether the current turn's combatant has used their bonus action this turn. */
    bonusActionUsed?: boolean;
    /** Whether the current turn's combatant has used Sneak Attack this turn. */
    sneakAttackUsed?: boolean;
    /** Combatant IDs that have already used their reaction since the start of their last turn. */
    reactionUsed?: string[];
    /** Combatant IDs currently warded by a readied Counterspell (casterId -> slotLevel). */
    counterspellReady?: Record<string, number>;
    /** Enemy IDs whose Troll Regeneration is suppressed by fire/acid damage until their next turn. */
    regenSuppressed?: string[];
}

export interface DyingState {
    successes: number;
    failures: number;
    stable: boolean;
}

/** Voice tuning for the shared DM narrator or a campaign's NPC/PC. */
export interface VoiceProfile {
    /** Playback speed multiplier (0.5–2.0, default 1.0). */
    speed?: number;
    /** Baseline delivery/style prompt combined with per-line stage directions. Empty string opts out of defaults. */
    style?: string;
}

/**
 * Controls how chatty AI-controlled (`auto_combat`) party allies are:
 * - `off`: no combat callouts, no addressed replies, no proactive chime-ins
 * - `combat_only`: combat callouts only
 * - `addressed`: combat callouts + replies when directly addressed
 * - `balanced`: occasional proactive reactions after DM turns (default)
 * - `lively`: more frequent proactive tabletop banter
 */
export type AllyChattiness = 'off' | 'combat_only' | 'addressed' | 'balanced' | 'lively';

export interface GameState {
    combat: CombatState | null;
    /** Enemies present in the current scene (not yet in combat) */
    enemies: Enemy[];
    /** Living enemies left behind at other locations: locationId → enemies */
    enemiesByLocation?: Record<string, Enemy[]>;
    /** Campaign template ID (if running a pre-built campaign) */
    templateId?: string;
    /** Current location ID within the campaign template */
    currentLocationId?: string;
    /** Location IDs the party has visited (encounters don't re-spawn) */
    visitedLocations?: string[];
    /** Loot entries already taken per location: locationId → indices of location.loot taken */
    takenLoot?: Record<string, number[]>;
    /** Hit dice spent per character since last long rest: characterId → count */
    hitDiceUsed?: Record<string, number>;
    /** Death save state per character at 0 HP. Cleared on healing. Absent = not dying. */
    dyingPCs?: Record<string, DyingState>;
    /**
     * Per-NPC TTS voice ids, picked lazily on first speech. NPC templates live in
     * static JSON so voices can't be persisted there; this map is the backing store.
     */
    npcVoices?: Record<string, string>;
    /**
     * Per-speaker voice tuning (speed + baseline style) keyed by template NPC id,
     * party character id, or lowercase improvised NPC name. Legacy "__dm__"
     * entries are migrated to shared narrator settings when opening the database.
     */
    voiceProfiles?: Record<string, VoiceProfile>;
    /**
     * Items lying at a location (dropped, thrown, left behind): scene key →
     * items. `take_item` picks them up. See `sceneKey()` in rules/scene.
     */
    groundItems?: Record<string, GroundItem[]>;
    /** Facts the DM recorded with `scene_note` that no other state tracks. */
    notes?: SceneNote[];
    /** The id the next scene note gets. */
    nextNoteId?: number;
    /** Live state for campaign template NPCs, initialized lazily on interaction: npcId → state. */
    npcs?: Record<string, NpcState>;
    /** Class feature uses spent since last rest: characterId → featureId → count. */
    featureUses?: Record<string, Record<string, number>>;
    /** Character IDs currently in a Barbarian Rage (cleared on combat end, 0 HP/death, or rest). */
    raging?: string[];
    /** Active conditions keyed by combatant ID (character ID or enemy ID). */
    conditions?: Record<string, ActiveCondition[]>;
    /** Active spell concentration keyed by caster character ID. */
    concentration?: Record<string, ConcentrationState>;
    /** Active spell buffs/debuffs/auras keyed by target ID (character ID or enemy ID). */
    activeEffects?: Record<string, ActiveEffect[]>;
    /** How talkative AI-controlled (`auto_combat`) allies are. Defaults to `'balanced'`. */
    allyChattiness?: AllyChattiness;
    /** Accepted quests tracked in the party's quest log (active, completed, or failed). */
    quests?: QuestEntry[];
}

export type QuestStatus = 'active' | 'completed' | 'failed';

/** One tracked step in a quest. */
export interface QuestObjectiveState {
    id: string;
    description: string;
    done: boolean;
    /** Optional short note on how it was resolved (e.g. "Calmed the wolves"). */
    note?: string;
}

/** Advertised / promised rewards shown on the quest card. */
export interface QuestRewardSummary {
    gold?: number;
    xp?: number;
    items?: string[];
    description?: string;
}

/** A quest the party has accepted (from a campaign template or improvised by the DM). */
export interface QuestEntry {
    id: string;
    name: string;
    description: string;
    status: QuestStatus;
    /** Campaign template quest id, when accepted from a template. */
    templateQuestId?: string;
    /** Campaign template NPC id of the quest giver (used for real inventory/gold payouts and auto-fail on death). */
    giverNpcId?: string;
    /** Display name of whoever offered the quest (e.g. "Elder Maren"). */
    giver?: string;
    objectives: QuestObjectiveState[];
    /** Advertised rewards shown in the quest log. */
    rewards?: QuestRewardSummary;
    /** Guards against double-paying template XP/rewards if status is touched again. */
    rewardsPaid?: boolean;
    /** Optional short closing summary when completed or failed. */
    outcome?: string;
    acceptedAt: number;
    updatedAt: number;
    completedAt?: number;
}

/** An item (or pile of gold) lying somewhere in the world rather than in someone's inventory. */
export interface GroundItem {
    index: string;
    name: string;
    type: InventoryItem['type'] | 'gold';
    quantity: number;
    /** Where it ended up, in the DM's words: "in the blackberry bushes", "on Elder Maren". */
    where?: string;
}

/** A lasting fact recorded by the DM: a barred door, an NPC's grudge, a promise. */
export interface SceneNote {
    id: number;
    text: string;
    /** The scene it belongs to (see `sceneKey()`); absent = true everywhere. */
    scene?: string;
}

export function emptyGameState(): GameState {
    return { combat: null, enemies: [] };
}
