/**
 * Print saved play sessions as readable text, for debugging what the DM did:
 * player messages (with the <game-state> note the DM saw), the DM's thinking,
 * every tool call and result, and model errors. Opens the database read-only,
 * so it's safe while the server is running.
 *
 *   npm run log                 last 30 messages of the most recent session
 *   npm run log -- 80           last 80 messages
 *   npm run log -- all          the whole session
 *   npm run log -- list         recent sessions
 *   npm run log -- <id> [n|all] a specific session (an id prefix is enough)
 *
 * Reads AGENTIC_DUNGEONS_DB, else <AGENTIC_DUNGEONS_DATA or ./data>/game.db.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';

try { process.loadEnvFile(); } catch { /* no .env file */ }

interface Part { type: string; text?: string; thinking?: string; name?: string; arguments?: unknown }
interface SavedMessage {
    role: string;
    content: string | Part[];
    timestamp?: number;
    toolName?: string;
    isError?: boolean;
    details?: { events?: unknown[] };
    model?: string;
    stopReason?: string;
    errorMessage?: string;
}
interface Row { id: string; title: string; updated_at: number; message_count: number; campaign: string | null }

const env = process.env;
const dbPath = env.AGENTIC_DUNGEONS_DB
    ? resolve(env.AGENTIC_DUNGEONS_DB)
    : join(resolve(env.AGENTIC_DUNGEONS_DATA || 'data'), 'game.db');
if (!existsSync(dbPath)) {
    console.error(`No database at ${dbPath}. Run from the repo root, or set AGENTIC_DUNGEONS_DATA / AGENTIC_DUNGEONS_DB.`);
    process.exit(1);
}
const db = new Database(dbPath, { readonly: true, fileMustExist: true });

const summaries = db.prepare(`
    SELECT c.id, c.title, c.updated_at, c.message_count, ca.name AS campaign
    FROM conversations c LEFT JOIN campaigns ca ON ca.id = c.campaign_id
    ORDER BY c.updated_at DESC
`).all() as Row[];

const time = (ms: number | undefined) => (ms ? new Date(ms).toLocaleString() : '');
const isCount = (s: string | undefined) => s === 'all' || /^\d+$/.test(s ?? '');

const args = process.argv.slice(2);
if (args[0] === 'list') {
    for (const r of summaries.slice(0, 20)) {
        console.log(`${r.id.slice(0, 8)}  ${time(r.updated_at).padEnd(24)} ${String(r.message_count).padStart(4)} msgs  ${r.campaign ?? '(no campaign)'}: ${r.title}`);
    }
    process.exit(0);
}

const idArg = args[0] && !isCount(args[0]) ? args[0] : undefined;
const countArg = idArg ? args[1] : args[0];
const session = idArg ? summaries.find(r => r.id.startsWith(idArg)) : summaries[0];
if (!session) {
    console.error(idArg ? `No session starting with "${idArg}". Try: npm run log -- list` : 'No saved sessions yet.');
    process.exit(1);
}

const raw = db.prepare('SELECT messages, summary FROM conversations WHERE id = ?').get(session.id) as { messages: string; summary: string | null };
const messages = JSON.parse(raw.messages) as SavedMessage[];
const count = countArg === 'all' ? messages.length : Number(countArg ?? 30);
const start = Math.max(0, messages.length - count);

console.log(`# ${session.campaign ?? '(no campaign)'}: ${session.title}`);
console.log(`session ${session.id} · ${messages.length} messages · updated ${time(session.updated_at)}`);
if (raw.summary) {
    const s = JSON.parse(raw.summary) as { messagesCovered?: number };
    console.log(`compacted: the DM sees a summary in place of the first ${s.messagesCovered} messages`);
}
if (start > 0) console.log(`(showing messages ${start + 1}–${messages.length}; \`npm run log -- all\` for everything)`);

const indent = (text: string) => text.trim().replace(/\n/g, '\n    ');
const parts = (m: SavedMessage): Part[] => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content);
let lastModel = '';

messages.slice(start).forEach((m, i) => {
    const n = `#${start + i + 1}`;
    if (m.role === 'user') {
        const text = parts(m).map(p => p.text ?? '').join('');
        console.log(`\n──── ${n} PLAYER  ${time(m.timestamp)}\n    ${indent(text)}`);
    } else if (m.role === 'assistant') {
        if (m.model && m.model !== lastModel) console.log(`\n    (model: ${m.model})`);
        lastModel = m.model ?? lastModel;
        for (const p of parts(m)) {
            if (p.type === 'thinking' && p.thinking?.trim()) console.log(`\n${n} DM thinks:\n    ${indent(p.thinking)}`);
            else if (p.type === 'text' && p.text?.trim()) console.log(`\n${n} DM says:\n    ${indent(p.text)}`);
            else if (p.type === 'toolCall') console.log(`\n${n} DM calls ${p.name} ${JSON.stringify(p.arguments)}`);
        }
        if (m.stopReason === 'error' || m.stopReason === 'aborted') {
            console.log(`\n${n} ✖ DM reply ${m.stopReason}${m.errorMessage ? `: ${m.errorMessage}` : ''}`);
        }
    } else if (m.role === 'toolResult') {
        const full = parts(m).map(p => p.text ?? '').join('');
        const text = full.split('<!--COMBAT_EVENTS-->')[0] ?? full;
        const events = m.details?.events?.length;
        console.log(`\n${n} ${m.isError ? '✖ ' : ''}${m.toolName} →\n    ${indent(text)}${events ? `\n    (+${events} combat events)` : ''}`);
    } else {
        console.log(`\n${n} [${m.role}]`);
    }
});
