/**
 * Session (chat transcript) and portrait storage.
 *
 * Lives in the same SQLite file as the engine's GameDB. The `conversations`
 * table matches the original app's schema, so existing sessions load as-is.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import type { CharacterInventory, CharacterStats, FightingStyle, GameState, SpellSlotState } from '@agentic-dungeons/engine';
import type { ArenaBackground, CombatPicture, ScenePicture, TableChatMessage, TurnCheckpointSummary } from './protocol';
import type { SavedPlayerSpeech } from './tts/player-speech';

export type { TurnCheckpointSummary };

export interface CharacterSnapshot {
    id: string;
    level: number;
    xp: number;
    hp_current: number | null;
    hp_max: number | null;
    ac: number | null;
    stats: CharacterStats | null;
    inventory: CharacterInventory | null;
    spell_state: SpellSlotState | null;
    died_at: number | null;
    fighting_style: FightingStyle | null;
}

export interface TurnCheckpoint extends TurnCheckpointSummary {
    sessionId: string;
    gameState: GameState;
    partySnapshot: CharacterSnapshot[];
    summary: CompactionSummary | null;
}

export interface SaveTurnCheckpointInput {
    id?: string;
    sessionId: string;
    messageIndex: number;
    speaker: string;
    playerText: string;
    gameState: GameState;
    partySnapshot: CharacterSnapshot[];
    summary: CompactionSummary | null;
    createdAt?: number;
}

export interface SavedCombatPicture extends Omit<CombatPicture, 'url'> {
    sessionId: string;
    encounterId: string;
    round: number;
    file: string;
}

export interface SavedScenePicture extends Omit<ScenePicture, 'url'> {
    sessionId: string;
    file: string;
}

export interface SavedArenaBackground extends Omit<ArenaBackground, 'url'> {
    sessionId: string;
    file: string;
}

export interface SessionSummary {
    id: string;
    campaign_id: string | null;
    title: string;
    created_at: number;
    updated_at: number;
    message_count: number;
    /** Campaign template location ID where the party started this session, if any. */
    start_location?: string | null;
}

export interface Session extends SessionSummary {
    messages: AgentMessage[];
}

/** A compaction summary: `text` stands in for the first `messagesCovered` messages. */
export interface CompactionSummary {
    text: string;
    messagesCovered: number;
    createdAt: number;
}

export interface PortraitVariant {
    character_id: string;
    variant_key: string;
    description: string;
    file_path: string;
    created_at: number;
}

export class SessionStore {
    constructor(private readonly db: Database.Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                messages TEXT NOT NULL
            )
        `);
        const cols = new Set((db.pragma('table_info(conversations)') as { name: string }[]).map(c => c.name));
        const add = (name: string, def: string) => { if (!cols.has(name)) db.exec(`ALTER TABLE conversations ADD COLUMN ${name} ${def}`); };
        add('summary', 'TEXT');
        add('tool_summary', 'TEXT');
        add('message_count', 'INTEGER NOT NULL DEFAULT 0');
        add('user_id', "TEXT NOT NULL DEFAULT 'default'");
        add('campaign_id', 'TEXT');
        add('start_location', 'TEXT');
        add('campaign_conversation', 'INTEGER NOT NULL DEFAULT 0');
        db.exec('CREATE INDEX IF NOT EXISTS idx_conversations_campaign ON conversations(campaign_id, updated_at DESC)');
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_campaign_conversation ON conversations(campaign_id) WHERE campaign_conversation = 1');
        db.exec(`CREATE TABLE IF NOT EXISTS player_speech (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_index INTEGER NOT NULL, data TEXT NOT NULL,
            UNIQUE(session_id, message_index)
        )`);
        db.exec(`CREATE TABLE IF NOT EXISTS table_chat (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL
        )`);
        db.exec('CREATE INDEX IF NOT EXISTS idx_table_chat_session ON table_chat(session_id)');

        db.exec(`
            CREATE TABLE IF NOT EXISTS character_portraits (
                id TEXT PRIMARY KEY,
                character_id TEXT NOT NULL,
                variant_key TEXT NOT NULL,
                description TEXT NOT NULL,
                file_path TEXT NOT NULL,
                embedding BLOB,
                created_at INTEGER NOT NULL
            )
        `);
        db.exec(`CREATE TABLE IF NOT EXISTS campaign_portrait_settings (
            campaign_id TEXT NOT NULL, subject TEXT NOT NULL, appearance TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (campaign_id, subject)
        )`);
        const portraitSettingsCols = new Set((db.pragma('table_info(campaign_portrait_settings)') as { name: string }[]).map(c => c.name));
        if (!portraitSettingsCols.has('name')) db.exec('ALTER TABLE campaign_portrait_settings ADD COLUMN name TEXT');
        db.exec(`
            CREATE TABLE IF NOT EXISTS combat_pictures (
                session_id TEXT NOT NULL,
                tool_call_id TEXT NOT NULL,
                event_index INTEGER NOT NULL,
                data TEXT NOT NULL,
                PRIMARY KEY (session_id, tool_call_id, event_index)
            )
        `);
        // A process restart cannot resume an in-flight provider request.
        for (const row of db.prepare('SELECT data FROM combat_pictures').all() as { data: string }[]) {
            const picture = JSON.parse(row.data) as SavedCombatPicture;
            if (picture.status === 'pending') this.saveCombatPicture({ ...picture, status: 'failed' });
        }

        db.exec(`
            CREATE TABLE IF NOT EXISTS scene_pictures (
                session_id TEXT NOT NULL,
                tool_call_id TEXT NOT NULL,
                data TEXT NOT NULL,
                PRIMARY KEY (session_id, tool_call_id)
            )
        `);
        for (const row of db.prepare('SELECT data FROM scene_pictures').all() as { data: string }[]) {
            const picture = JSON.parse(row.data) as SavedScenePicture;
            if (picture.status === 'pending') this.saveScenePicture({ ...picture, status: 'failed', error: 'Server restarted before this illustration finished.' });
        }
        db.exec(`CREATE TABLE IF NOT EXISTS arena_backgrounds (
            session_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY (session_id, tool_call_id)
        )`);
        for (const row of db.prepare('SELECT data FROM arena_backgrounds').all() as { data: string }[]) {
            const background = JSON.parse(row.data) as SavedArenaBackground;
            if (background.status === 'pending') this.saveArenaBackground({ ...background, status: 'failed' });
        }
        db.exec(`
            CREATE TABLE IF NOT EXISTS turn_checkpoints (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                message_index INTEGER NOT NULL,
                speaker TEXT NOT NULL,
                player_text TEXT NOT NULL,
                game_state TEXT NOT NULL,
                party_snapshot TEXT NOT NULL,
                summary TEXT,
                created_at INTEGER NOT NULL
            )
        `);
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_turn_checkpoints_session_message ON turn_checkpoints(session_id, message_index)');
    }

    // ── Sessions ──────────────────────────────────────────────

    /** The ongoing conversation, or the latest legacy session until first resumed. */
    getCampaignConversation(campaignId: string): SessionSummary | null {
        return this.db.prepare(`
            SELECT id, campaign_id, title, created_at, updated_at, message_count, start_location
            FROM conversations WHERE campaign_id = ?
            ORDER BY campaign_conversation DESC, updated_at DESC, created_at DESC, rowid DESC LIMIT 1
        `).get(campaignId) as SessionSummary | undefined ?? null;
    }

    /** Opening a campaign always resumes the same history, including across restarts. */
    openCampaignConversation(campaignId: string, title: string, startLocation: string | null = null): { session: SessionSummary; created: boolean } {
        return this.db.transaction(() => {
            const existing = this.getCampaignConversation(campaignId);
            const id = existing?.id ?? this.createSession(campaignId, title, startLocation);
            this.db.prepare('UPDATE conversations SET campaign_conversation = 1 WHERE id = ?').run(id);
            return { session: this.getCampaignConversation(campaignId)!, created: !existing };
        }).immediate();
    }

    /** Low-level insertion retained for importing older sessions. Web play uses openCampaignConversation. */
    createSession(campaignId: string, title: string, startLocation: string | null = null): string {
        const id = randomUUID();
        const now = Date.now();
        this.db.prepare(`
            INSERT INTO conversations (id, title, created_at, updated_at, messages, message_count, campaign_id, start_location)
            VALUES (?, ?, ?, ?, '[]', 0, ?, ?)
        `).run(id, title, now, now, campaignId, startLocation);
        return id;
    }

    getSession(id: string): Session | null {
        const row = this.db.prepare(
            'SELECT id, campaign_id, title, created_at, updated_at, message_count, start_location, messages FROM conversations WHERE id = ?'
        ).get(id) as (SessionSummary & { messages: string }) | undefined;
        return row ? { ...row, messages: JSON.parse(row.messages) } : null;
    }

    listSessions(campaignId: string): SessionSummary[] {
        return this.db.prepare(`
            SELECT id, campaign_id, title, created_at, updated_at, message_count, start_location
            FROM conversations WHERE campaign_id = ? ORDER BY updated_at DESC
        `).all(campaignId) as SessionSummary[];
    }

    saveMessages(id: string, messages: AgentMessage[]): void {
        this.db.prepare('UPDATE conversations SET messages = ?, message_count = ?, updated_at = ? WHERE id = ?')
            .run(JSON.stringify(messages), messages.length, Date.now(), id);
    }

    renameSession(id: string, title: string): void {
        this.db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
    }

    deleteSession(id: string): boolean {
        this.db.prepare('DELETE FROM table_chat WHERE session_id = ?').run(id);
        this.db.prepare('DELETE FROM turn_checkpoints WHERE session_id = ?').run(id);
        this.db.prepare('DELETE FROM arena_backgrounds WHERE session_id = ?').run(id);
        this.db.prepare('DELETE FROM player_speech WHERE session_id = ?').run(id);
        this.db.prepare('DELETE FROM combat_pictures WHERE session_id = ?').run(id);
        this.db.prepare('DELETE FROM scene_pictures WHERE session_id = ?').run(id);
        return this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes > 0;
    }

    /** Keep the last 200 human messages separately from all model history and checkpoints. */
    saveTableChat(sessionId: string, message: TableChatMessage): void {
        this.db.transaction(() => {
            this.db.prepare('INSERT INTO table_chat (id, session_id, data) VALUES (?, ?, ?)')
                .run(message.id, sessionId, JSON.stringify(message));
            this.db.prepare(`DELETE FROM table_chat WHERE session_id = ? AND rowid NOT IN (
                SELECT rowid FROM table_chat WHERE session_id = ? ORDER BY rowid DESC LIMIT 200
            )`).run(sessionId, sessionId);
        })();
    }

    listTableChat(sessionId: string): TableChatMessage[] {
        return (this.db.prepare('SELECT data FROM table_chat WHERE session_id = ? ORDER BY rowid').all(sessionId) as { data: string }[])
            .map(row => JSON.parse(row.data) as TableChatMessage);
    }

    savePlayerSpeech(speech: SavedPlayerSpeech): void {
        this.db.prepare(`INSERT INTO player_speech (id, session_id, message_index, data) VALUES (?, ?, ?, ?)
            ON CONFLICT(session_id, message_index) DO UPDATE SET id = excluded.id, data = excluded.data`)
            .run(speech.id, speech.sessionId, speech.messageIndex, JSON.stringify(speech));
    }

    getPlayerSpeech(id: string): SavedPlayerSpeech | null {
        const row = this.db.prepare('SELECT data FROM player_speech WHERE id = ?').get(id) as { data: string } | undefined;
        return row ? JSON.parse(row.data) as SavedPlayerSpeech : null;
    }

    listPlayerSpeech(sessionId: string): SavedPlayerSpeech[] {
        return (this.db.prepare('SELECT data FROM player_speech WHERE session_id = ? ORDER BY message_index').all(sessionId) as { data: string }[])
            .map(row => JSON.parse(row.data) as SavedPlayerSpeech);
    }

    saveArenaBackground(background: SavedArenaBackground): void {
        this.db.prepare(`INSERT INTO arena_backgrounds (session_id, tool_call_id, data)
            VALUES (?, ?, ?) ON CONFLICT (session_id, tool_call_id) DO UPDATE SET data = excluded.data`)
            .run(background.sessionId, background.toolCallId, JSON.stringify(background));
    }

    listArenaBackgrounds(sessionId: string): SavedArenaBackground[] {
        return (this.db.prepare('SELECT data FROM arena_backgrounds WHERE session_id = ? ORDER BY rowid').all(sessionId) as { data: string }[])
            .map(row => JSON.parse(row.data) as SavedArenaBackground);
    }

    saveCombatPicture(picture: SavedCombatPicture): void {
        this.db.prepare(`INSERT INTO combat_pictures (session_id, tool_call_id, event_index, data)
            VALUES (?, ?, ?, ?) ON CONFLICT (session_id, tool_call_id, event_index) DO UPDATE SET data = excluded.data`)
            .run(picture.sessionId, picture.toolCallId, picture.eventIndex, JSON.stringify(picture));
    }

    listCombatPictures(sessionId: string): SavedCombatPicture[] {
        return (this.db.prepare('SELECT data FROM combat_pictures WHERE session_id = ? ORDER BY rowid').all(sessionId) as { data: string }[])
            .map(row => JSON.parse(row.data) as SavedCombatPicture);
    }

    saveScenePicture(picture: SavedScenePicture): void {
        this.db.prepare(`INSERT INTO scene_pictures (session_id, tool_call_id, data)
            VALUES (?, ?, ?) ON CONFLICT (session_id, tool_call_id) DO UPDATE SET data = excluded.data`)
            .run(picture.sessionId, picture.toolCallId, JSON.stringify(picture));
    }

    listScenePictures(sessionId: string): SavedScenePicture[] {
        return (this.db.prepare('SELECT data FROM scene_pictures WHERE session_id = ? ORDER BY rowid').all(sessionId) as { data: string }[])
            .map(row => JSON.parse(row.data) as SavedScenePicture);
    }

    loadSummary(id: string): CompactionSummary | null {
        const row = this.db.prepare('SELECT summary FROM conversations WHERE id = ?').get(id) as { summary: string | null } | undefined;
        if (!row?.summary) return null;
        const parsed = JSON.parse(row.summary);
        return typeof parsed?.text === 'string' && typeof parsed?.messagesCovered === 'number' ? parsed : null;
    }

    saveSummary(id: string, summary: CompactionSummary): void {
        this.db.prepare('UPDATE conversations SET summary = ? WHERE id = ?').run(JSON.stringify(summary), id);
    }

    clearSummary(id: string): void {
        this.db.prepare('UPDATE conversations SET summary = NULL WHERE id = ?').run(id);
    }

    // ── Turn Checkpoints ──────────────────────────────────────

    saveCheckpoint(cp: SaveTurnCheckpointInput): TurnCheckpoint {
        const saved: TurnCheckpoint = {
            id: cp.id ?? randomUUID(),
            sessionId: cp.sessionId,
            messageIndex: cp.messageIndex,
            speaker: cp.speaker,
            playerText: cp.playerText,
            gameState: cp.gameState,
            partySnapshot: cp.partySnapshot,
            summary: cp.summary,
            createdAt: cp.createdAt ?? Date.now(),
        };
        this.db.prepare(`
            INSERT INTO turn_checkpoints (id, session_id, message_index, speaker, player_text, game_state, party_snapshot, summary, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(session_id, message_index) DO UPDATE SET
                id = excluded.id,
                speaker = excluded.speaker,
                player_text = excluded.player_text,
                game_state = excluded.game_state,
                party_snapshot = excluded.party_snapshot,
                summary = excluded.summary,
                created_at = excluded.created_at
        `).run(
            saved.id,
            saved.sessionId,
            saved.messageIndex,
            saved.speaker,
            saved.playerText,
            JSON.stringify(saved.gameState),
            JSON.stringify(saved.partySnapshot),
            saved.summary ? JSON.stringify(saved.summary) : null,
            saved.createdAt,
        );
        return saved;
    }

    listCheckpoints(sessionId: string): TurnCheckpointSummary[] {
        const rows = this.db.prepare(`
            SELECT id, message_index, speaker, player_text, created_at
            FROM turn_checkpoints
            WHERE session_id = ?
            ORDER BY message_index ASC
        `).all(sessionId) as { id: string; message_index: number; speaker: string; player_text: string; created_at: number }[];
        return rows.map(r => ({
            id: r.id,
            messageIndex: r.message_index,
            speaker: r.speaker,
            playerText: r.player_text,
            createdAt: r.created_at,
        }));
    }

    private parseCheckpointRow(row: {
        id: string;
        session_id: string;
        message_index: number;
        speaker: string;
        player_text: string;
        game_state: string;
        party_snapshot: string;
        summary: string | null;
        created_at: number;
    }): TurnCheckpoint {
        return {
            id: row.id,
            sessionId: row.session_id,
            messageIndex: row.message_index,
            speaker: row.speaker,
            playerText: row.player_text,
            gameState: JSON.parse(row.game_state) as GameState,
            partySnapshot: JSON.parse(row.party_snapshot) as CharacterSnapshot[],
            summary: row.summary ? (JSON.parse(row.summary) as CompactionSummary) : null,
            createdAt: row.created_at,
        };
    }

    getCheckpoint(sessionId: string, id: string): TurnCheckpoint | null {
        const row = this.db.prepare(`
            SELECT id, session_id, message_index, speaker, player_text, game_state, party_snapshot, summary, created_at
            FROM turn_checkpoints
            WHERE session_id = ? AND id = ?
        `).get(sessionId, id) as Parameters<SessionStore['parseCheckpointRow']>[0] | undefined;
        return row ? this.parseCheckpointRow(row) : null;
    }

    getLatestCheckpoint(sessionId: string): TurnCheckpoint | null {
        const row = this.db.prepare(`
            SELECT id, session_id, message_index, speaker, player_text, game_state, party_snapshot, summary, created_at
            FROM turn_checkpoints
            WHERE session_id = ?
            ORDER BY message_index DESC
            LIMIT 1
        `).get(sessionId) as Parameters<SessionStore['parseCheckpointRow']>[0] | undefined;
        return row ? this.parseCheckpointRow(row) : null;
    }

    deleteCheckpointsFrom(sessionId: string, messageIndex: number): void {
        this.db.prepare('DELETE FROM turn_checkpoints WHERE session_id = ? AND message_index >= ?').run(sessionId, messageIndex);
    }

    truncateSessionMedia(sessionId: string, remainingToolCallIds: Set<string>, messageCount: number): void {
        this.db.transaction(() => {
            this.db.prepare('DELETE FROM player_speech WHERE session_id = ? AND message_index >= ?').run(sessionId, messageCount);
            for (const table of ['combat_pictures', 'arena_backgrounds'] as const) {
                if (remainingToolCallIds.size === 0) {
                    this.db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
                    continue;
                }
                const rows = this.db.prepare(`SELECT DISTINCT tool_call_id FROM ${table} WHERE session_id = ?`).all(sessionId) as { tool_call_id: string }[];
                const del = this.db.prepare(`DELETE FROM ${table} WHERE session_id = ? AND tool_call_id = ?`);
                for (const row of rows) {
                    if (!remainingToolCallIds.has(row.tool_call_id)) del.run(sessionId, row.tool_call_id);
                }
            }
            const sceneRows = this.db.prepare('SELECT tool_call_id, data FROM scene_pictures WHERE session_id = ?').all(sessionId) as { tool_call_id: string; data: string }[];
            const delScene = this.db.prepare('DELETE FROM scene_pictures WHERE session_id = ? AND tool_call_id = ?');
            for (const row of sceneRows) {
                const pic = JSON.parse(row.data) as SavedScenePicture;
                const keep = pic.messageIndex !== undefined
                    ? pic.messageIndex < messageCount
                    : remainingToolCallIds.has(row.tool_call_id);
                if (!keep) delScene.run(sessionId, row.tool_call_id);
            }
        })();
    }

    // ── Portraits ─────────────────────────────────────────────

    getCampaignPortraitSettings(campaignId: string, subject: string): { appearance: string; enabled: boolean; name?: string } | null {
        const row = this.db.prepare('SELECT appearance, enabled, name FROM campaign_portrait_settings WHERE campaign_id = ? AND subject = ?')
            .get(campaignId, subject) as { appearance: string; enabled: number; name: string | null } | undefined;
        if (!row) return null;
        return { appearance: row.appearance, enabled: !!row.enabled, ...(row.name ? { name: row.name } : {}) };
    }

    setCampaignPortraitSettings(campaignId: string, subject: string, settings: { appearance: string; enabled: boolean; name?: string | null }): void {
        this.db.prepare(`INSERT INTO campaign_portrait_settings (campaign_id, subject, appearance, enabled, name) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(campaign_id, subject) DO UPDATE SET
                appearance = excluded.appearance,
                enabled = excluded.enabled,
                name = COALESCE(excluded.name, campaign_portrait_settings.name)`)
            .run(campaignId, subject, settings.appearance, settings.enabled ? 1 : 0, settings.name ?? null);
    }

    listCustomCampaignPortraits(campaignId: string): { subject: string; name: string; appearance: string; enabled: boolean }[] {
        const rows = this.db.prepare(
            `SELECT subject, name, appearance, enabled FROM campaign_portrait_settings
             WHERE campaign_id = ? AND subject LIKE 'custom:%' AND name IS NOT NULL AND name != ''
             ORDER BY rowid ASC`
        ).all(campaignId) as { subject: string; name: string; appearance: string; enabled: number }[];
        return rows.map(r => ({ subject: r.subject, name: r.name, appearance: r.appearance, enabled: !!r.enabled }));
    }

    upsertPortrait(v: Omit<PortraitVariant, 'created_at'>): void {
        this.db.prepare('DELETE FROM character_portraits WHERE character_id = ? AND variant_key = ?').run(v.character_id, v.variant_key);
        this.db.prepare(`
            INSERT INTO character_portraits (id, character_id, variant_key, description, file_path, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(randomUUID(), v.character_id, v.variant_key, v.description, v.file_path, Date.now());
    }

    listPortraits(characterId: string): PortraitVariant[] {
        return this.db.prepare(
            'SELECT character_id, variant_key, description, file_path, created_at FROM character_portraits WHERE character_id = ? ORDER BY variant_key'
        ).all(characterId) as PortraitVariant[];
    }

    deletePortraits(characterId: string): void {
        this.db.prepare('DELETE FROM character_portraits WHERE character_id = ?').run(characterId);
    }
}
