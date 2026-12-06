import { createAssistantMessageEventStream, type AssistantMessage, type Context, type Model } from '@mariozechner/pi-ai';
import type { StreamFn } from '@mariozechner/pi-agent-core';
import { WebSocket } from 'ws';
import type { LlmBinding } from '../src/llm';
import type { ClientMessage, ServerMessage } from '../src/protocol';

export interface Reply {
    text?: string;
    thinking?: string;
    toolCalls?: { name: string; args: Record<string, unknown> }[];
}

export const FAKE_MODEL: Model<'openai-completions'> = {
    id: 'scripted',
    name: 'Scripted test model',
    api: 'openai-completions',
    provider: 'scripted',
    baseUrl: 'http://scripted.invalid/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 1000,
};

/**
 * A fake LLM: `route` decides each reply from the request. Every request is
 * recorded in `calls` so tests can check what the model was shown.
 */
export function scriptedLlm(route: (ctx: Context) => Reply, model: Model<'openai-completions'> = FAKE_MODEL) {
    const calls: Context[] = [];
    let n = 0;
    const streamFn: StreamFn = (m, context) => {
        calls.push({ systemPrompt: context.systemPrompt, messages: [...context.messages], tools: context.tools });
        const reply = route(context);
        const content: AssistantMessage['content'] = [];
        if (reply.thinking) content.push({ type: 'thinking', thinking: reply.thinking });
        if (reply.text) content.push({ type: 'text', text: reply.text });
        for (const call of reply.toolCalls ?? []) {
            content.push({ type: 'toolCall', id: `call_${++n}`, name: call.name, arguments: call.args });
        }
        const message: AssistantMessage = {
            role: 'assistant',
            content,
            api: m.api,
            provider: m.provider,
            model: m.id,
            usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: reply.toolCalls?.length ? 'toolUse' : 'stop',
            timestamp: Date.now(),
        };
        const stream = createAssistantMessageEventStream();
        setTimeout(() => {
            stream.push({ type: 'start', partial: { ...message, content: [] } });
            if (reply.thinking) {
                stream.push({ type: 'thinking_start', contentIndex: 0, partial: message });
                stream.push({ type: 'thinking_delta', contentIndex: 0, delta: reply.thinking, partial: message });
                stream.push({ type: 'thinking_end', contentIndex: 0, content: reply.thinking, partial: message });
            }
            if (reply.text) {
                const contentIndex = reply.thinking ? 1 : 0;
                stream.push({ type: 'text_start', contentIndex, partial: message });
                for (const word of reply.text.match(/\S+\s*/g) ?? []) {
                    stream.push({ type: 'text_delta', contentIndex, delta: word, partial: message });
                }
                stream.push({ type: 'text_end', contentIndex, content: reply.text, partial: message });
            }
            stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
        }, 0);
        return stream;
    };
    const binding: LlmBinding = { getModel: () => model, getApiKey: () => 'test-key', streamFn };
    return { binding, calls };
}

/** A WebSocket test client that records everything it receives. */
export class TestClient {
    readonly received: ServerMessage[] = [];
    private waiters: (() => void)[] = [];

    private constructor(private readonly ws: WebSocket) {
        ws.on('message', raw => {
            this.received.push(JSON.parse(raw.toString()));
            for (const w of this.waiters.splice(0)) w();
        });
    }

    static async connect(url: string): Promise<TestClient> {
        const ws = new WebSocket(url);
        await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
        return new TestClient(ws);
    }

    send(msg: ClientMessage | Record<string, unknown>): void {
        this.ws.send(JSON.stringify(msg));
    }

    /** Index to pass as `since` so waitFor only looks at messages after this point. */
    mark(): number {
        return this.received.length;
    }

    /** Resolve with the first message (at index >= since) matching the predicate. */
    async waitFor<T extends ServerMessage['type']>(
        type: T,
        pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true,
        since = 0,
        timeoutMs = 5000,
    ): Promise<Extract<ServerMessage, { type: T }>> {
        const deadline = Date.now() + timeoutMs;
        while (true) {
            const hit = this.received.slice(since).find(
                (m): m is Extract<ServerMessage, { type: T }> => m.type === type && pred(m as Extract<ServerMessage, { type: T }>),
            );
            if (hit) return hit;
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new Error(`Timed out waiting for "${type}". Received: ${this.received.slice(since).map(m => m.type).join(', ')}`);
            }
            await new Promise<void>(resolve => {
                const t = setTimeout(resolve, left);
                this.waiters.push(() => { clearTimeout(t); resolve(); });
            });
        }
    }

    /** Messages of a type received since `since`. */
    all<T extends ServerMessage['type']>(type: T, since = 0): Extract<ServerMessage, { type: T }>[] {
        return this.received.slice(since).filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
    }

    close(): void {
        this.ws.close();
    }
}

/** A real 1×1 PNG. */
export const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);
