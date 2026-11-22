/**
 * Context compaction: when a long session nears the model's context window,
 * summarize the older messages and send [summary, ...recent] instead.
 *
 * The stored transcript is never changed. Only what goes to the model is. The
 * summary is cached (in memory and in the session row) and extended as the
 * session grows, so each compaction only summarizes the new stretch.
 */
import type { Api, Message, Model } from '@mariozechner/pi-ai';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import { assistantText, completeWith, type LlmBinding } from './llm';
import type { CompactionSummary } from './store';

export interface CompactorOptions {
    llm: LlmBinding;
    /** The model currently in use (its context window decides when to compact). */
    getModel(): Model<Api>;
    loadSummary(): CompactionSummary | null;
    saveSummary(summary: CompactionSummary): void;
    /** Compact when estimated context exceeds this fraction of the window. */
    triggerRatio?: number;
    /** Keep roughly this fraction of the window as verbatim recent messages. */
    keepRatio?: number;
}

/** Rough token estimate: ~4 characters per token across text, tool args, and results. */
export function estimateTokens(messages: AgentMessage[]): number {
    let chars = 0;
    for (const m of messages) chars += JSON.stringify((m as Message).content ?? '').length;
    return Math.ceil(chars / 4);
}

const SUMMARY_PROMPT = `You keep the notes for a tabletop roleplaying campaign run by an AI Dungeon Master.
Summarize the session so far so the DM can continue seamlessly. Include: where the party is and how they got there, NPCs met and what was agreed, quests and open threads, combat outcomes, items found or given, and each character's notable choices. Be concrete and brief. Plain prose, no headings. Game mechanics (HP, inventory, location) are tracked separately, so don't list numbers.`;

function transcriptFor(messages: AgentMessage[]): string {
    const lines: string[] = [];
    for (const m of messages as Message[]) {
        if (m.role === 'user') {
            const text = typeof m.content === 'string' ? m.content : m.content.map(c => (c.type === 'text' ? c.text : '')).join('');
            lines.push(`PLAYER ${text.replace(/\n*<game-state>[\s\S]*?<\/game-state>/g, '')}`);
        } else if (m.role === 'assistant') {
            const text = assistantText(m.content);
            if (text) lines.push(`DM: ${text}`);
            for (const c of m.content) if (c.type === 'toolCall') lines.push(`(DM used ${c.name} ${JSON.stringify(c.arguments)})`);
        } else if (m.role === 'toolResult') {
            const text = m.content.map(c => (c.type === 'text' ? c.text : '')).join('');
            lines.push(`(result: ${text.slice(0, 400)})`);
        }
    }
    return lines.join('\n');
}

/** First index of the "recent" tail: start of a player message, so tool calls stay with their results. */
function splitPoint(messages: AgentMessage[], keepTokens: number): number {
    let acc = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        acc += estimateTokens([messages[i]]);
        if (acc >= keepTokens) {
            for (let j = i; j < messages.length; j++) if ((messages[j] as Message).role === 'user') return j;
            return messages.length;
        }
    }
    return 0;
}

/** Build an Agent `transformContext` that compacts long histories. */
export function createCompactor(opts: CompactorOptions) {
    const triggerRatio = opts.triggerRatio ?? 0.7;
    const keepRatio = opts.keepRatio ?? 0.25;
    let cached = opts.loadSummary();

    /** Recent messages with the summary folded into the first one (it starts with a player message). */
    function withSummary(summary: CompactionSummary, messages: AgentMessage[]): AgentMessage[] {
        const note = `[Story so far — summary of the earlier session]\n${summary.text}\n\n[The session continues]\n`;
        const recent = messages.slice(summary.messagesCovered);
        const first = recent[0] as Message | undefined;
        if (first?.role !== 'user') {
            return [{ role: 'user', content: note, timestamp: summary.createdAt } satisfies Message, ...recent];
        }
        const content = typeof first.content === 'string'
            ? note + first.content
            : [{ type: 'text' as const, text: note }, ...first.content];
        return [{ ...first, content }, ...recent.slice(1)];
    }

    return async function transformContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
        const model = opts.getModel();
        const current = cached && cached.messagesCovered <= messages.length ? withSummary(cached, messages) : messages;
        if (estimateTokens(current) < model.contextWindow * triggerRatio) return current;

        const split = splitPoint(messages, model.contextWindow * keepRatio);
        const from = cached?.messagesCovered ?? 0;
        if (split <= from + 2) return current; // nothing worth summarizing

        try {
            const previous = cached ? `Summary so far:\n${cached.text}\n\nWhat happened next:\n` : '';
            const result = await completeWith(
                opts.llm,
                { ...model, reasoning: false },
                {
                    systemPrompt: SUMMARY_PROMPT,
                    messages: [{ role: 'user', content: previous + transcriptFor(messages.slice(from, split)), timestamp: Date.now() }],
                },
                { maxTokens: 1200 },
            );
            const text = assistantText(result.content);
            if (!text) return current;
            cached = { text, messagesCovered: split, createdAt: Date.now() };
            opts.saveSummary(cached);
            return withSummary(cached, messages);
        } catch (err) {
            console.warn(`[compaction] summary failed, sending full history: ${(err as Error).message}`);
            return current;
        }
    };
}
