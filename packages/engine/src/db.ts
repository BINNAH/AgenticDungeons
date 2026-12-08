/**
 * GameDB — SQLite storage for campaigns, characters, and game state.
 *
 * The schema matches the app this engine was extracted from, so an existing
 * database file opens without migration. The host app can share the same
 * SQLite file for its own tables (chat sessions, portraits): pass an open
 * better-sqlite3 handle instead of a path.
 */
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { FIGHTING_STYLE_NOTE, getFightingStyle } from './character-options';
import { assignedDiceAppearance, isDiceAppearance, type DiceAppearance } from './dice-appearance';
import { calculateHpMax, getDefaultSpellState, getStartingEquipment, abilityModifier } from './rules/character';
import { effectiveFightingStyle, unarmoredAc } from './class-features';
import { xpForLevel } from './progression';
import { getArmor, calculateArmorAC } from './srd';
import {
    emptyGameState,
    type Campaign, type CampaignCharacter, type Character, type CharacterInventory,
    type CharacterStats, type FightingStyle, type GameState, type SpellSlotState, type VoiceProfile,
} from './types';

export interface CreateCharacterInput {
    name: string;
    gender?: string;
    race?: string;
    class?: string;
    level?: number;
    backstory?: string;
    appearance?: string;
    stats?: CharacterStats;
    hp_max?: number;
    ac?: number;
    inventory?: CharacterInventory;
    xp?: number;
    fighting_style?: FightingStyle | null;
}

export interface UpdateCharacterInput {
    name?: string;
    gender?: string | null;
    race?: string;
    class?: string;
    level?: number;
    backstory?: string;
    appearance?: string;
    appearance_expanded?: string | null;
    portrait?: string;
    stats?: CharacterStats;
    hp_max?: number;
    hp_current?: number;
    ac?: number;
    inventory?: CharacterInventory;
    spell_state?: SpellSlotState;
    xp?: number;
    fighting_style?: FightingStyle | null;
}

/** A party change the player needs to resolve before trying again. */
export class PartyMembershipError extends Error {}

/** Validate and normalize a Fighting Style against a character's class. */
function normalizeFightingStyle(
    charClass: string | null | undefined,
    input: FightingStyle | null | undefined,
    fallback: FightingStyle | null,
): FightingStyle | null {
    const isFighter = (charClass ?? '').trim().toLowerCase() === 'fighter';
    if (input !== undefined && input !== null) {
        const parsed = getFightingStyle(input);
        if (!parsed) throw new Error(FIGHTING_STYLE_NOTE);
        return isFighter ? parsed : null;
    }
    if (!isFighter) return null;
    if (input === null) return effectiveFightingStyle(charClass);
    return fallback;
}

/** AC from equipped armor and shield, or class unarmored defense / 10 + DEX when unarmored. */
export function deriveAc(
    stats: CharacterStats,
    inventory: CharacterInventory | null | undefined,
    charClass?: string | null,
    fightingStyle?: FightingStyle | null,
): number {
    const dexMod = abilityModifier(stats.dex);
    const style = effectiveFightingStyle(charClass, fightingStyle);
    if (inventory?.equipped?.armor) {
        const base = calculateArmorAC(getArmor(inventory.equipped.armor), !!inventory.equipped.shield, dexMod);
        return style === 'defense' ? base + 1 : base;
    }
    return unarmoredAc(charClass, stats, !!inventory?.equipped?.shield);
}

export class GameDB {
    private db: Database.Database;
    private readonly ownsConnection: boolean;

    /** Commit related synchronous rules changes together, or roll them all back. */
    transaction<T>(change: () => T): T {
        return this.db.transaction(change)();
    }

    /** Open a database file, or wrap an existing better-sqlite3 connection. */
    constructor(pathOrDb: string | Database.Database) {
        if (typeof pathOrDb === 'string') {
            this.db = new Database(pathOrDb);
            this.db.pragma('journal_mode = WAL');
            this.ownsConnection = true;
        } else {
            this.db = pathOrDb;
            this.ownsConnection = false;
        }
        this.init();
    }

    /** The underlying connection, for hosts that store their own tables in the same file. */
    get connection(): Database.Database {
        return this.db;
    }

    private init(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS campaigns (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                setting TEXT,
                dm_notes TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS characters (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                race TEXT,
                class TEXT,
                level INTEGER NOT NULL DEFAULT 1,
                backstory TEXT,
                stats TEXT,
                hp_max INTEGER,
                ac INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS campaign_characters (
                campaign_id TEXT NOT NULL,
                character_id TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 1,
                joined_at INTEGER NOT NULL,
                PRIMARY KEY (campaign_id, character_id)
            )
        `);

        const columnNames = (table: string) =>
            new Set((this.db.pragma(`table_info(${table})`) as { name: string }[]).map(c => c.name));
        const addColumn = (table: string, existing: Set<string>, column: string, definition: string) => {
            if (!existing.has(column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        };

        const charCols = columnNames('characters');
        addColumn('characters', charCols, 'gender', 'TEXT');
        addColumn('characters', charCols, 'hp_current', 'INTEGER');
        addColumn('characters', charCols, 'appearance', 'TEXT');
        addColumn('characters', charCols, 'portrait', 'TEXT');
        addColumn('characters', charCols, 'appearance_expanded', 'TEXT');
        addColumn('characters', charCols, 'inventory', 'TEXT');
        addColumn('characters', charCols, 'spell_state', 'TEXT');
        addColumn('characters', charCols, 'voice_id', 'TEXT');
        addColumn('characters', charCols, 'dice_appearance', 'TEXT');
        addColumn('characters', charCols, 'died_at', 'INTEGER');
        addColumn('characters', charCols, 'xp', 'INTEGER NOT NULL DEFAULT 0');
        addColumn('characters', charCols, 'fighting_style', 'TEXT');

        const campCols = columnNames('campaigns');
        addColumn('campaigns', campCols, 'game_state', 'TEXT');
        addColumn('campaigns', campCols, 'dm_voice_id', 'TEXT');
        // TTS defaults to on so speech works out of the box.
        addColumn('campaigns', campCols, 'tts_enabled', 'INTEGER NOT NULL DEFAULT 1');
        if (!campCols.has('started_at')) {
            // Existing adventures must never receive a retroactive setup recovery.
            this.db.transaction(() => {
                addColumn('campaigns', campCols, 'started_at', 'INTEGER');
                this.db.exec('UPDATE campaigns SET started_at = created_at');
            })();
        }

        // One-time upgrade from the original schema, which shipped tts_enabled
        // DEFAULT 0. Gated on user_version so a later toggle-off is respected.
        const userVersion = this.db.pragma('user_version', { simple: true }) as number;
        if (userVersion < 1) {
            this.db.exec('UPDATE campaigns SET tts_enabled = 1 WHERE tts_enabled = 0');
            this.db.pragma('user_version = 1');
        }
        // Upgrade existing unarmored Barbarians/Monks whose AC used plain 10 + DEX
        // to Unarmored Defense (10 + DEX + CON / WIS) without overriding manual edits.
        if (userVersion < 2) {
            const rows = this.db.prepare(
                "SELECT id, class, stats, ac, inventory FROM characters WHERE deleted_at IS NULL AND lower(class) IN ('barbarian', 'monk') AND stats IS NOT NULL",
            ).all() as { id: string; class: string; stats: string; ac: number | null; inventory: string | null }[];
            const update = this.db.prepare('UPDATE characters SET ac = ? WHERE id = ?');
            for (const row of rows) {
                const inv: CharacterInventory | null = row.inventory ? JSON.parse(row.inventory) : null;
                if (inv?.equipped?.armor) continue;
                const stats: CharacterStats = JSON.parse(row.stats);
                const hasShield = !!inv?.equipped?.shield;
                const oldDefault = 10 + abilityModifier(stats.dex) + (hasShield ? 2 : 0);
                if (row.ac == null || row.ac === oldDefault) {
                    const nextAc = unarmoredAc(row.class, stats, hasShield);
                    if (nextAc !== row.ac) update.run(nextAc, row.id);
                }
            }
            this.db.pragma('user_version = 2');
        }

        const ccCols = columnNames('campaign_characters');
        addColumn('campaign_characters', ccCols, 'auto_combat', 'INTEGER NOT NULL DEFAULT 0');
        addColumn('campaign_characters', ccCols, 'player', 'TEXT');

        if (userVersion < 3) {
            this.db.transaction(() => {
                this.db.exec(`
                    UPDATE campaign_characters SET is_active = 0
                    WHERE campaign_id NOT IN (SELECT id FROM campaigns WHERE deleted_at IS NULL);
                `);
                this.db.pragma('user_version = 3');
            })();
        }

        if (userVersion < 4) {
            this.db.transaction(() => {
                // Characters are portable across campaigns (can join any open lobby):
                // drop the legacy single-active-campaign unique index while preserving history.
                this.db.exec('DROP INDEX IF EXISTS idx_character_active_campaign;');
                this.db.pragma('user_version = 4');
            })();
        }

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS dm_voice_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                voice_id TEXT,
                speed REAL,
                style TEXT
            )
        `);
        // Seed once from the most recently updated campaign with saved DM tuning.
        // Keep legacy campaign data intact; future edits use this shared row.
        if (!this.db.prepare('SELECT id FROM dm_voice_settings WHERE id = 1').get()) {
            let settings: VoiceProfile & { voice?: string | null } = {};
            for (const campaign of this.listCampaigns()) {
                const voice = this.getCampaignDmVoice(campaign.id);
                const profile = this.loadGameState(campaign.id).voiceProfiles?.__dm__;
                if (voice || profile) {
                    settings = { voice, ...profile };
                    break;
                }
            }
            // Save even the defaults so a later reset never reimports legacy settings.
            this.setDmVoiceSettings(settings);
        }
    }

    // ── Campaign CRUD ────────────────────────────────────────────

    createCampaign(data: { name: string; setting?: string; dm_notes?: string }): Campaign {
        const id = randomUUID();
        const now = Date.now();
        this.db.prepare(`
            INSERT INTO campaigns (id, name, setting, dm_notes, tts_enabled, created_at, updated_at)
            VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(id, data.name, data.setting || null, data.dm_notes || null, now, now);

        return {
            id, name: data.name,
            setting: data.setting || null,
            dm_notes: data.dm_notes || null,
            created_at: now, updated_at: now,
        };
    }

    getCampaign(id: string): Campaign | null {
        const row = this.db.prepare(
            'SELECT id, name, setting, dm_notes, created_at, updated_at FROM campaigns WHERE id = ? AND deleted_at IS NULL'
        ).get(id) as Campaign | undefined;
        return row || null;
    }

    listCampaigns(): Campaign[] {
        return this.db.prepare(
            'SELECT id, name, setting, dm_notes, created_at, updated_at FROM campaigns WHERE deleted_at IS NULL ORDER BY updated_at DESC'
        ).all() as Campaign[];
    }

    /** List campaigns with their characters included (avoids N+1 queries) */
    listCampaignsWithCharacters(): (Campaign & { characters: CampaignCharacter[] })[] {
        const campaigns = this.listCampaigns();
        if (campaigns.length === 0) return [];

        const ids = campaigns.map(c => c.id);
        const placeholders = ids.map(() => '?').join(',');
        const rows = this.db.prepare(`
            SELECT c.*, cc.campaign_id, cc.is_active, cc.joined_at, cc.auto_combat, cc.player
            FROM characters c
            JOIN campaign_characters cc ON c.id = cc.character_id
            WHERE cc.campaign_id IN (${placeholders}) AND cc.is_active = 1 AND c.deleted_at IS NULL
            ORDER BY cc.joined_at ASC, cc.rowid ASC
        `).all(...ids) as any[];

        const charsByCampaign = new Map<string, CampaignCharacter[]>();
        for (const row of rows) {
            const list = charsByCampaign.get(row.campaign_id) ?? [];
            list.push(this.parseCampaignCharacterRow(row));
            charsByCampaign.set(row.campaign_id, list);
        }

        return campaigns.map(c => ({ ...c, characters: charsByCampaign.get(c.id) || [] }));
    }

    updateCampaign(id: string, data: { name?: string; setting?: string; dm_notes?: string }): Campaign | null {
        const existing = this.getCampaign(id);
        if (!existing) return null;

        const now = Date.now();
        const name = data.name ?? existing.name;
        const setting = data.setting !== undefined ? data.setting : existing.setting;
        const dm_notes = data.dm_notes !== undefined ? data.dm_notes : existing.dm_notes;

        this.db.prepare(
            'UPDATE campaigns SET name = ?, setting = ?, dm_notes = ?, updated_at = ? WHERE id = ?'
        ).run(name, setting, dm_notes, now, id);

        return { ...existing, name, setting, dm_notes, updated_at: now };
    }

    /** Soft delete. */
    deleteCampaign(id: string): boolean {
        return this.db.transaction(() => {
            const result = this.db.prepare(
                'UPDATE campaigns SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL'
            ).run(Date.now(), id);
            if (result.changes) this.db.prepare('UPDATE campaign_characters SET is_active = 0 WHERE campaign_id = ?').run(id);
            return result.changes > 0;
        })();
    }

    /** Close setup and assign unstyled AI companions. Returns IDs whose styles changed. */
    startCampaign(campaignId: string): string[] {
        return this.db.transaction(() => {
            this.db.prepare('UPDATE campaigns SET started_at = ? WHERE id = ? AND started_at IS NULL AND deleted_at IS NULL')
                .run(Date.now(), campaignId);
            // Also covers old campaigns and companions added after play began.
            const assigned: string[] = [];
            for (const character of this.getCampaignCharacters(campaignId)) {
                if (!character.auto_combat || character.dice_appearance) continue;
                this.setCharacterDiceAppearance(character.id, assignedDiceAppearance(character.id));
                assigned.push(character.id);
            }
            return assigned;
        })();
    }

    // ── Character CRUD ───────────────────────────────────────────

    createCharacter(data: CreateCharacterInput): Character {
        const id = randomUUID();
        const now = Date.now();
        const level = data.level ?? 1;

        // Auto-calculate HP if not explicitly provided; start at full health.
        const hp_max = data.hp_max ?? (data.class ? calculateHpMax(data.class, level, data.stats || null) : null);
        const hp_current = hp_max;

        // Starting equipment when a class is set and no inventory was given.
        const inventory = data.inventory ?? (data.class ? getStartingEquipment(data.class) : null);

        const fighting_style = normalizeFightingStyle(
            data.class,
            data.fighting_style,
            effectiveFightingStyle(data.class),
        );

        // AC from equipped armor (or Unarmored Defense / 10 + DEX when unarmored).
        let ac = data.ac ?? null;
        if (ac == null && data.stats) ac = deriveAc(data.stats, inventory, data.class, fighting_style);

        const spell_state = data.class ? getDefaultSpellState(data.class, level, data.stats ?? null) : null;

        const gender = data.gender?.trim() || null;
        const xp = Math.max(0, Math.floor(data.xp ?? xpForLevel(level)));

        this.db.prepare(`
            INSERT INTO characters (id, name, gender, race, class, level, backstory, appearance, appearance_expanded, stats, hp_max, hp_current, ac, inventory, spell_state, xp, fighting_style, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id, data.name, gender, data.race || null, data.class || null, level,
            data.backstory || null, data.appearance || null, null,
            data.stats ? JSON.stringify(data.stats) : null,
            hp_max, hp_current, ac,
            inventory ? JSON.stringify(inventory) : null,
            spell_state ? JSON.stringify(spell_state) : null,
            xp,
            fighting_style ?? null,
            now, now,
        );

        return {
            id, name: data.name, gender,
            race: data.race || null, class: data.class || null,
            level, backstory: data.backstory || null,
            appearance: data.appearance || null, appearance_expanded: null, portrait: null,
            stats: data.stats || null, hp_max, hp_current, ac,
            inventory, spell_state, voice_id: null, dice_appearance: null, xp, fighting_style: fighting_style ?? null, died_at: null,
            created_at: now, updated_at: now,
        };
    }

    private parseCharacterRow(row: any): Character {
        const { deleted_at: _deleted, campaign_id: _campaign, is_active: _active, joined_at: _joined, auto_combat: _auto, player: _player, ...rest } = row;
        return {
            ...rest,
            gender: row.gender ?? null,
            dice_appearance: this.parseDiceAppearance(row.dice_appearance),
            xp: row.xp ?? 0,
            fighting_style: row.fighting_style ?? null,
            stats: row.stats ? JSON.parse(row.stats) : null,
            inventory: row.inventory ? JSON.parse(row.inventory) : null,
            spell_state: row.spell_state ? JSON.parse(row.spell_state) : null,
        };
    }

    private parseCampaignCharacterRow(row: any): CampaignCharacter {
        return {
            ...this.parseCharacterRow(row),
            is_active: !!row.is_active,
            auto_combat: !!row.auto_combat,
            player: row.player ?? null,
            joined_at: row.joined_at,
        };
    }

    getCharacter(id: string): Character | null {
        const row = this.db.prepare('SELECT * FROM characters WHERE id = ? AND deleted_at IS NULL').get(id);
        return row ? this.parseCharacterRow(row) : null;
    }

    private parseDiceAppearance(value: string | null): DiceAppearance | null {
        try {
            const parsed: unknown = value ? JSON.parse(value) : null;
            return isDiceAppearance(parsed) ? { color: parsed.color, background: parsed.background } : null;
        } catch { return null; }
    }

    setCharacterDiceAppearance(id: string, appearance: DiceAppearance): Character | null {
        if (!isDiceAppearance(appearance)) throw new Error('Choose a dice color and background from the available styles.');
        this.db.prepare('UPDATE characters SET dice_appearance = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
            .run(JSON.stringify({ color: appearance.color, background: appearance.background }), Date.now(), id);
        return this.getCharacter(id);
    }

    listCharacters(): Character[] {
        const rows = this.db.prepare('SELECT * FROM characters WHERE deleted_at IS NULL ORDER BY updated_at DESC').all();
        return rows.map(row => this.parseCharacterRow(row));
    }

    updateCharacter(id: string, data: UpdateCharacterInput): Character | null {
        const existing = this.getCharacter(id);
        if (!existing) return null;

        const now = Date.now();
        const charClass = data.class !== undefined ? data.class : existing.class;
        const level = data.level ?? existing.level;
        const stats = data.stats !== undefined ? data.stats : existing.stats;

        const levelOrClassChanged = (data.level !== undefined && data.level !== existing.level)
            || (data.class !== undefined && data.class !== existing.class);

        let hp_max = data.hp_max !== undefined ? data.hp_max : existing.hp_max;
        if (charClass && (hp_max == null || (data.hp_max === undefined && levelOrClassChanged))) {
            hp_max = calculateHpMax(charClass, level, stats);
        }

        // Respect explicit hp_current when provided; otherwise heal to full when hp_max changes (e.g. manual edit).
        let hp_current = existing.hp_current;
        if (data.hp_current !== undefined) {
            hp_current = hp_max != null ? Math.max(0, Math.min(hp_max, data.hp_current)) : Math.max(0, data.hp_current);
        } else if (hp_max != null && (existing.hp_max == null || hp_max !== existing.hp_max)) {
            hp_current = hp_max;
        }

        const inventory = data.inventory !== undefined ? data.inventory : existing.inventory;
        const classChanged = data.class !== undefined
            && (data.class ?? '').trim().toLowerCase() !== (existing.class ?? '').trim().toLowerCase();
        const fighting_style = normalizeFightingStyle(
            charClass,
            data.fighting_style,
            classChanged ? effectiveFightingStyle(charClass) : (existing.fighting_style ?? null),
        );

        let ac = data.ac !== undefined ? data.ac : existing.ac;
        if (ac == null && stats) {
            ac = deriveAc(stats, inventory, charClass, fighting_style);
        } else if (data.ac === undefined && stats && existing.stats && (data.stats !== undefined || data.class !== undefined || data.fighting_style !== undefined)) {
            const oldDerived = deriveAc(existing.stats, existing.inventory, existing.class, existing.fighting_style);
            if (existing.ac === oldDerived) ac = deriveAc(stats, inventory, charClass, fighting_style);
        }

        const spell_state = data.spell_state !== undefined ? data.spell_state : existing.spell_state;
        const xp = data.xp !== undefined ? Math.max(0, Math.floor(data.xp)) : (existing.xp ?? 0);

        const updated = {
            name: data.name ?? existing.name,
            gender: data.gender !== undefined ? (data.gender?.trim() || null) : existing.gender,
            race: data.race !== undefined ? data.race : existing.race,
            class: charClass,
            level,
            backstory: data.backstory !== undefined ? data.backstory : existing.backstory,
            appearance: data.appearance !== undefined ? data.appearance : existing.appearance,
            appearance_expanded: data.appearance_expanded !== undefined ? data.appearance_expanded : existing.appearance_expanded,
            portrait: data.portrait !== undefined ? data.portrait : existing.portrait,
            stats,
            hp_max,
            hp_current,
            ac,
            inventory,
            spell_state,
            xp,
            fighting_style,
        };

        this.db.prepare(`
            UPDATE characters SET name = ?, gender = ?, race = ?, class = ?, level = ?, backstory = ?,
                appearance = ?, appearance_expanded = ?, portrait = ?, stats = ?, hp_max = ?, hp_current = ?, ac = ?,
                inventory = ?, spell_state = ?, xp = ?, fighting_style = ?, updated_at = ?
            WHERE id = ?
        `).run(
            updated.name, updated.gender, updated.race, updated.class, updated.level, updated.backstory,
            updated.appearance, updated.appearance_expanded, updated.portrait,
            updated.stats ? JSON.stringify(updated.stats) : null,
            updated.hp_max, updated.hp_current, updated.ac,
            updated.inventory ? JSON.stringify(updated.inventory) : null,
            updated.spell_state ? JSON.stringify(updated.spell_state) : null,
            updated.xp,
            updated.fighting_style ?? null,
            now, id,
        );

        return {
            id, ...updated,
            voice_id: existing.voice_id ?? null,
            dice_appearance: existing.dice_appearance ?? null,
            died_at: existing.died_at ?? null,
            created_at: existing.created_at,
            updated_at: now,
        };
    }

    /** Soft delete. */
    deleteCharacter(id: string): boolean {
        const result = this.db.prepare(
            'UPDATE characters SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL'
        ).run(Date.now(), id);
        return result.changes > 0;
    }

    // ── Campaign-Character membership ────────────────────────────

    getCharacterCampaigns(characterId: string): Campaign[] {
        const rows = this.db.prepare(`
            SELECT cc.campaign_id FROM campaign_characters cc
            JOIN campaigns c ON c.id = cc.campaign_id
            WHERE cc.character_id = ? AND cc.is_active = 1 AND c.deleted_at IS NULL
            ORDER BY cc.joined_at DESC, cc.rowid DESC
        `).all(characterId) as { campaign_id: string }[];
        return rows.map(r => this.getCampaign(r.campaign_id)).filter((c): c is Campaign => c !== null);
    }

    getCharacterCampaign(characterId: string): Campaign | null {
        const row = this.db.prepare(`
            SELECT cc.campaign_id FROM campaign_characters cc
            JOIN campaigns c ON c.id = cc.campaign_id
            WHERE cc.character_id = ? AND cc.is_active = 1 AND c.deleted_at IS NULL
            ORDER BY cc.joined_at DESC, cc.rowid DESC
            LIMIT 1
        `).get(characterId) as { campaign_id: string } | undefined;
        return row ? this.getCampaign(row.campaign_id) : null;
    }

    addCharacterToCampaign(campaignId: string, characterId: string): boolean {
        return this.db.transaction(() => {
            const campaign = this.getCampaign(campaignId);
            const character = this.getCharacter(characterId);
            if (!campaign) throw new PartyMembershipError('That campaign no longer exists. Choose another campaign.');
            if (!character) throw new PartyMembershipError('That character no longer exists. Choose another character.');
            const member = this.db.prepare('SELECT is_active FROM campaign_characters WHERE campaign_id = ? AND character_id = ?')
                .get(campaignId, characterId) as { is_active: number } | undefined;
            if (member?.is_active) return true;
            if (character.died_at != null) throw new PartyMembershipError(`${character.name} has died. Choose another character (or make a new one).`);

            const now = Date.now();
            this.db.prepare(`
                INSERT INTO campaign_characters (campaign_id, character_id, is_active, joined_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(campaign_id, character_id) DO UPDATE SET is_active = 1
            `).run(campaignId, characterId, now);
            const { started_at } = this.db.prepare('SELECT started_at FROM campaigns WHERE id = ?').get(campaignId) as { started_at: number | null };
            if (!member && started_at == null) {
                if (character.hp_max != null) this.setHpCurrent(characterId, character.hp_max);
                this.restoreSpellSlots(characterId);
                const state = this.loadGameState(campaignId);
                delete state.hitDiceUsed?.[characterId];
                delete state.featureUses?.[characterId];
                delete state.dyingPCs?.[characterId];
                if (state.raging) state.raging = state.raging.filter(id => id !== characterId);
                this.saveGameState(campaignId, state);
            }
            this.db.prepare('UPDATE campaigns SET updated_at = ? WHERE id = ?').run(now, campaignId);
            return true;
        }).immediate();
    }

    removeCharacterFromCampaign(campaignId: string, characterId: string): boolean {
        return this.db.transaction(() => {
            if (this.loadGameState(campaignId).combat?.active) {
                throw new PartyMembershipError('Cannot leave a party during combat. Finish the encounter before moving to another campaign.');
            }
            // Retain the row so leaving and rejoining cannot repeat setup recovery.
            const result = this.db.prepare(`
                UPDATE campaign_characters SET is_active = 0, player = NULL, auto_combat = 0
                WHERE campaign_id = ? AND character_id = ? AND is_active = 1
            `).run(campaignId, characterId);
            return result.changes > 0;
        }).immediate();
    }

    /** Mark a party member as AI-controlled (an "ally") in combat. */
    setAutoCombat(campaignId: string, characterId: string, enabled: boolean): void {
        this.db.prepare(
            'UPDATE campaign_characters SET auto_combat = ? WHERE campaign_id = ? AND character_id = ?'
        ).run(enabled ? 1 : 0, campaignId, characterId);
    }

    /** Record who plays a party member (a player's name), or null for nobody. */
    setCharacterPlayer(campaignId: string, characterId: string, player: string | null): void {
        this.db.prepare(
            'UPDATE campaign_characters SET player = ? WHERE campaign_id = ? AND character_id = ?'
        ).run(player, campaignId, characterId);
    }

    getCampaignCharacters(campaignId: string): CampaignCharacter[] {
        const rows = this.db.prepare(`
            SELECT c.*, cc.is_active, cc.joined_at, cc.auto_combat, cc.player
            FROM characters c
            JOIN campaign_characters cc ON c.id = cc.character_id
            WHERE cc.campaign_id = ? AND cc.is_active = 1 AND c.deleted_at IS NULL
            ORDER BY cc.joined_at ASC, cc.rowid ASC
        `).all(campaignId);
        return rows.map(row => this.parseCampaignCharacterRow(row));
    }

    // ── Game State ──────────────────────────────────────────────

    /** The saved game state, or null if none has been saved yet. */
    getGameState(campaignId: string): GameState | null {
        const row = this.db.prepare(
            'SELECT game_state FROM campaigns WHERE id = ? AND deleted_at IS NULL'
        ).get(campaignId) as { game_state: string | null } | undefined;
        if (!row?.game_state) return null;
        return JSON.parse(row.game_state);
    }

    /** The saved game state, or a fresh empty state. */
    loadGameState(campaignId: string): GameState {
        return this.getGameState(campaignId) ?? emptyGameState();
    }

    saveGameState(campaignId: string, state: GameState): void {
        this.db.prepare(
            'UPDATE campaigns SET game_state = ?, updated_at = ? WHERE id = ?'
        ).run(JSON.stringify(state), Date.now(), campaignId);
    }

    clearGameState(campaignId: string): void {
        this.db.prepare(
            'UPDATE campaigns SET game_state = NULL, updated_at = ? WHERE id = ?'
        ).run(Date.now(), campaignId);
    }

    // ── HP ──────────────────────────────────────────────────────

    getHpCurrent(characterId: string): number | null {
        const row = this.db.prepare(
            'SELECT hp_current, hp_max FROM characters WHERE id = ? AND deleted_at IS NULL'
        ).get(characterId) as { hp_current: number | null; hp_max: number | null } | undefined;
        if (!row) return null;
        return row.hp_current ?? row.hp_max ?? null;
    }

    setHpCurrent(characterId: string, hp: number): void {
        this.db.prepare(
            'UPDATE characters SET hp_current = ?, updated_at = ? WHERE id = ?'
        ).run(hp, Date.now(), characterId);
    }

    /** Mark a character as permanently dead (tombstone). Record and all data are preserved. */
    markCharacterDead(characterId: string): void {
        const now = Date.now();
        this.db.prepare('UPDATE characters SET died_at = ?, updated_at = ? WHERE id = ?').run(now, now, characterId);
    }

    /** Revive a dead character (clear tombstone). Used by revivify etc. */
    reviveCharacter(characterId: string): void {
        this.db.prepare('UPDATE characters SET died_at = NULL, updated_at = ? WHERE id = ?').run(Date.now(), characterId);
    }

    /** Modify HP by delta, clamped to [0, hp_max]. Returns new HP. */
    modifyHp(characterId: string, delta: number): { hp: number; hp_max: number } | null {
        const row = this.db.prepare(
            'SELECT hp_current, hp_max FROM characters WHERE id = ? AND deleted_at IS NULL'
        ).get(characterId) as { hp_current: number | null; hp_max: number | null } | undefined;
        if (!row || row.hp_max == null) return null;
        const current = row.hp_current ?? row.hp_max;
        const newHp = Math.max(0, Math.min(row.hp_max, current + delta));
        this.db.prepare(
            'UPDATE characters SET hp_current = ?, updated_at = ? WHERE id = ?'
        ).run(newHp, Date.now(), characterId);
        return { hp: newHp, hp_max: row.hp_max };
    }

    /** Add experience points to a character. Returns the updated XP total. */
    addXp(characterId: string, amount: number): number | null {
        const row = this.db.prepare(
            'SELECT xp FROM characters WHERE id = ? AND deleted_at IS NULL'
        ).get(characterId) as { xp: number | null } | undefined;
        if (!row) return null;
        const newXp = Math.max(0, (row.xp ?? 0) + Math.floor(amount));
        this.db.prepare('UPDATE characters SET xp = ?, updated_at = ? WHERE id = ?').run(newXp, Date.now(), characterId);
        return newXp;
    }

    // ── Spell Slots ─────────────────────────────────────────────

    getSpellState(characterId: string): SpellSlotState | null {
        const row = this.db.prepare(
            'SELECT spell_state FROM characters WHERE id = ? AND deleted_at IS NULL'
        ).get(characterId) as { spell_state: string | null } | undefined;
        if (!row?.spell_state) return null;
        return JSON.parse(row.spell_state);
    }

    saveSpellState(characterId: string, state: SpellSlotState): void {
        this.db.prepare(
            'UPDATE characters SET spell_state = ?, updated_at = ? WHERE id = ?'
        ).run(JSON.stringify(state), Date.now(), characterId);
    }

    /** Use a spell slot at the given level. Returns false if none available. */
    useSpellSlot(characterId: string, level: number): boolean {
        const state = this.getSpellState(characterId);
        if (!state) return false;
        const slot = state.slots[level];
        if (!slot || slot.used >= slot.max) return false;
        slot.used++;
        this.saveSpellState(characterId, state);
        return true;
    }

    /** Use the lowest available spell slot at or above `minLevel` (supports upcasting). Returns the level used, or null. */
    useSpellSlotAtLeast(characterId: string, minLevel: number): number | null {
        const state = this.getSpellState(characterId);
        if (!state) return null;
        const levels = Object.keys(state.slots)
            .map(Number)
            .filter(lvl => Number.isFinite(lvl) && lvl >= minLevel)
            .sort((a, b) => a - b);
        for (const lvl of levels) {
            const slot = state.slots[lvl];
            if (slot && slot.used < slot.max) {
                slot.used++;
                this.saveSpellState(characterId, state);
                return lvl;
            }
        }
        return null;
    }

    /** Update a character's prepared spell list. */
    setPreparedSpells(characterId: string, preparedSpells: string[]): SpellSlotState | null {
        const state = this.getSpellState(characterId);
        if (!state) return null;
        state.preparedSpells = [...preparedSpells];
        this.saveSpellState(characterId, state);
        return state;
    }

    /** Restore all spell slots (long rest). */
    restoreSpellSlots(characterId: string): void {
        const state = this.getSpellState(characterId);
        if (!state) return;
        for (const slot of Object.values(state.slots)) slot.used = 0;
        this.saveSpellState(characterId, state);
    }

    /**
     * Restore expended spell slots up to `maxLevels` combined slot levels (Wizard Arcane Recovery).
     * Prefers higher-level slots (≤ 5th level) first. Returns the list of recovered slot levels.
     */
    recoverSpellSlots(characterId: string, maxLevels: number): number[] {
        const state = this.getSpellState(characterId);
        if (!state || maxLevels <= 0) return [];
        let budget = maxLevels;
        const recovered: number[] = [];
        const levels = Object.keys(state.slots)
            .map(Number)
            .filter(lvl => Number.isFinite(lvl) && lvl >= 1 && lvl <= 5)
            .sort((a, b) => b - a);
        for (const lvl of levels) {
            const slot = state.slots[lvl];
            while (slot && slot.used > 0 && lvl <= budget) {
                slot.used--;
                budget -= lvl;
                recovered.push(lvl);
            }
        }
        if (recovered.length > 0) this.saveSpellState(characterId, state);
        return recovered;
    }

    // ── Voice & TTS settings ────────────────────────────────────

    /** Shared narrator settings for every campaign on this server. */
    getDmVoiceSettings(): VoiceProfile & { voice: string | null } {
        const row = this.db.prepare('SELECT voice_id, speed, style FROM dm_voice_settings WHERE id = 1').get() as
            { voice_id: string | null; speed: number | null; style: string | null };
        return {
            voice: row.voice_id,
            ...(row.speed !== null ? { speed: row.speed } : {}),
            ...(row.style !== null ? { style: row.style } : {}),
        };
    }

    /** Replace shared narrator settings; omitted fields use provider/application defaults. */
    setDmVoiceSettings(settings: VoiceProfile & { voice?: string | null }): void {
        const speed = typeof settings.speed === 'number' && Number.isFinite(settings.speed)
            ? Math.round(Math.max(0.5, Math.min(2, settings.speed)) * 100) / 100
            : null;
        this.db.prepare(`
            INSERT INTO dm_voice_settings (id, voice_id, speed, style) VALUES (1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET voice_id = excluded.voice_id, speed = excluded.speed, style = excluded.style
        `).run(settings.voice?.trim() || null, speed, settings.style?.trim() ?? null);
    }

    setCharacterVoice(characterId: string, voiceId: string | null): void {
        this.db.prepare('UPDATE characters SET voice_id = ?, updated_at = ? WHERE id = ?')
            .run(voiceId, Date.now(), characterId);
    }

    /** Legacy campaign override, retained for database compatibility. Use setDmVoiceSettings for new edits. */
    setCampaignDmVoice(campaignId: string, voiceId: string | null): void {
        this.db.prepare('UPDATE campaigns SET dm_voice_id = ?, updated_at = ? WHERE id = ?')
            .run(voiceId, Date.now(), campaignId);
    }

    /** Legacy value used only when migrating to shared narrator settings. */
    getCampaignDmVoice(campaignId: string): string | null {
        const row = this.db.prepare('SELECT dm_voice_id FROM campaigns WHERE id = ?').get(campaignId) as { dm_voice_id: string | null } | undefined;
        return row?.dm_voice_id ?? null;
    }

    isTtsEnabled(campaignId: string): boolean {
        const row = this.db.prepare('SELECT tts_enabled FROM campaigns WHERE id = ?').get(campaignId) as { tts_enabled: number } | undefined;
        return row?.tts_enabled === 1;
    }

    setTtsEnabled(campaignId: string, enabled: boolean): void {
        this.db.prepare('UPDATE campaigns SET tts_enabled = ?, updated_at = ? WHERE id = ?')
            .run(enabled ? 1 : 0, Date.now(), campaignId);
    }

    /** Atomically record a cast TTS voice for an NPC in this campaign's game state. */
    setNpcVoice(campaignId: string, npcKey: string, voiceId: string): void {
        const state = this.loadGameState(campaignId);
        if (state.npcVoices?.[npcKey] === voiceId) return;
        this.saveGameState(campaignId, {
            ...state,
            npcVoices: { ...(state.npcVoices ?? {}), [npcKey]: voiceId },
        });
    }

    /** Atomically update (or clear) a speaker's saved voice tuning (speed, baseline style, manual voice lock). */
    setVoiceProfile(campaignId: string, key: string, profile: { speed?: number; style?: string; manualVoice?: boolean } | null): void {
        const state = this.loadGameState(campaignId);
        const existing = state.voiceProfiles ?? {};
        const next = { ...existing };
        if (!profile) {
            delete next[key];
        } else {
            const clean: { speed?: number; style?: string; manualVoice?: boolean } = {};
            if (typeof profile.speed === 'number' && Number.isFinite(profile.speed)) {
                const clamped = Math.round(Math.max(0.5, Math.min(2.0, profile.speed)) * 100) / 100;
                if (clamped !== 1) clean.speed = clamped;
            }
            if (typeof profile.style === 'string') {
                clean.style = profile.style.trim();
            }
            if (profile.manualVoice === true) {
                clean.manualVoice = true;
            }
            if (clean.speed === undefined && clean.style === undefined && clean.manualVoice === undefined) {
                delete next[key];
            } else {
                next[key] = clean;
            }
        }
        this.saveGameState(campaignId, {
            ...state,
            voiceProfiles: Object.keys(next).length > 0 ? next : undefined,
        });
    }

    /** Close the connection if this instance opened it. */
    close(): void {
        if (this.ownsConnection) this.db.close();
    }
}
