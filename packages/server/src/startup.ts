/** Readiness of models the host is actually loading during startup. */
import { assistantText, assistantThinking, completeWith, type LlmBinding } from './llm';

export interface StartupModel {
    id: string;
    label: string;
    model: string;
    state: 'loading' | 'ready' | 'error';
    detail: string;
}

export interface StartupStatus {
    ready: boolean;
    models: StartupModel[];
}

export interface LlmProbeOptions {
    timeoutMs?: number;
    signal?: AbortSignal;
}

/**
 * Send a tiny test message to verify a remote or external DM model responds
 * end-to-end (provider, key, billing, and model ID) during startup.
 */
export async function probeLlmStartup(llm: LlmBinding, opts: LlmProbeOptions = {}): Promise<string> {
    const started = Date.now();
    const timeoutMs = opts.timeoutMs ?? 20_000;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
    const model = { ...llm.getModel(), reasoning: false };

    let result;
    try {
        result = await completeWith(llm, model, {
            systemPrompt: 'Reply with a single word: OK.',
            messages: [{ role: 'user', content: 'OK?', timestamp: Date.now() }],
        }, {
            // 32 tokens satisfies APIs with a minimum max_output_tokens (e.g. 16) while staying tiny.
            maxTokens: 32,
            signal,
        });
    } catch (error) {
        if (timeoutSignal.aborted && !opts.signal?.aborted) {
            throw new Error(`DM startup test timed out after ${Math.round(timeoutMs / 1000)}s.`);
        }
        throw error;
    }

    if (timeoutSignal.aborted && !opts.signal?.aborted) {
        throw new Error(`DM startup test timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    if (result.stopReason === 'error' || result.stopReason === 'aborted') {
        throw new Error(result.errorMessage ?? `model ${result.stopReason}`);
    }
    const hasOutput = assistantText(result.content).trim().length > 0
        || assistantThinking(result.content).trim().length > 0
        || result.content.length > 0;
    if (!hasOutput) {
        throw new Error('Model returned an empty response.');
    }

    const elapsedMs = Math.max(0, Date.now() - started);
    const timing = elapsedMs < 1000 ? `${elapsedMs}ms` : `${(elapsedMs / 1000).toFixed(1)}s`;
    return `Ready · ${timing}`;
}

/** Map a raw DM startup error into a safe, actionable hint without echoing credentials or logs. */
export function llmStartupFailureHint(error: unknown): string {
    const name = error instanceof Error ? error.name : '';
    const message = error instanceof Error ? error.message : String(error);
    if (name === 'TimeoutError' || /timed?\s*out/i.test(message)) {
        return 'The DM model did not answer in time. Check your connection and DM settings, then restart the server.';
    }
    if (/\b(401|403)\b|unauthori[sz]ed|invalid[_\s-]?api[_\s-]?key|authentication|forbidden/i.test(message)) {
        return 'Authentication failed for the DM model. Check your API key in Settings and restart the server.';
    }
    if (/\b(402|429)\b|insufficient|credits?|quota|rate\s*limit|billing/i.test(message)) {
        return 'The DM provider rejected the test (credits or rate limit). Check your account or switch models in Settings, then restart the server.';
    }
    if (/\b404\b|model[_\s-]?not[_\s-]?found|does not exist|not a valid model|unknown model/i.test(message)) {
        return 'The configured DM model was not found. Check the model ID in Settings and restart the server.';
    }
    if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|fetch failed|network|socket/i.test(message)) {
        return 'Could not reach the DM model server. Make sure it is running and reachable, or update DM settings and restart the server.';
    }
    return 'The DM model test failed. Check the server log and DM settings, then restart the server.';
}

export class ModelStartup {
    private models: StartupModel[] = [];

    constructor(private log: (message: string) => void = console.warn) {}

    snapshot = (): StartupStatus => ({
        ready: this.models.every(model => model.state === 'ready'),
        models: this.models.map(model => ({ ...model })),
    });

    /** Register synchronously, then follow the real load/warm-up promise without delaying HTTP startup. */
    async track(
        info: Pick<StartupModel, 'id' | 'label' | 'model'>,
        load: (update: (detail: string) => void) => Promise<string | void>,
        failureHint: string | ((error: unknown) => string),
    ): Promise<void> {
        const entry: StartupModel = { ...info, state: 'loading', detail: 'Loading model…' };
        this.models.push(entry);
        try {
            const detail = await load(detail => { entry.detail = detail; });
            entry.state = 'ready';
            entry.detail = detail ?? 'Ready';
        } catch (error) {
            entry.state = 'error';
            // Child process errors can contain paths, credentials, or long log tails.
            // Keep those in the terminal; send a useful, safe recovery hint to clients.
            entry.detail = typeof failureHint === 'function' ? failureHint(error) : failureHint;
            this.log(`[startup] ${entry.label} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
