/**
 * Session (chat transcript) and portrait storage.
 *
 * Lives in the same SQLite file as the engine's GameDB. The `conversations`
 * table matches the original app's schema, so existing sessions load as-is.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { AgentMessage } from '@mariozechner/pi-agent-core';

export interface SessionSummary {
    id: string;
    campaign_id: string | null;
    title: string;
    created_at: number;
    updated_at: number;
    message_count: number;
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
        db.exec('CREATE INDEX IF NOT EXISTS idx_conversations_campaign ON conversations(campaign_id, updated_at DESC)');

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
    }

    // ── Sessions ──────────────────────────────────────────────

    createSession(campaignId: string, title: string): string {
        const id = randomUUID();
        const now = Date.now();
        this.db.prepare(`
            INSERT INTO conversations (id, title, created_at, updated_at, messages, message_count, campaign_id)
            VALUES (?, ?, ?, ?, '[]', 0, ?)
        `).run(id, title, now, now, campaignId);
        return id;
    }

    getSession(id: string): Session | null {
        const row = this.db.prepare(
            'SELECT id, campaign_id, title, created_at, updated_at, message_count, messages FROM conversations WHERE id = ?'
        ).get(id) as (SessionSummary & { messages: string }) | undefined;
        return row ? { ...row, messages: JSON.parse(row.messages) } : null;
    }

    listSessions(campaignId: string): SessionSummary[] {
        return this.db.prepare(`
            SELECT id, campaign_id, title, created_at, updated_at, message_count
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
        return this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes > 0;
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

    // ── Portraits ─────────────────────────────────────────────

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
