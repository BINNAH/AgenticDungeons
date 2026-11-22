/**
 * TTS through any OpenAI-style /audio/speech endpoint: Kokoro-FastAPI (a GPU
 * Kokoro server, `model: "kokoro"`), OpenAI itself, or compatible services.
 */
import type { TtsProvider, TtsVoice } from './index';

const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];

export interface OpenAiTtsOptions {
    baseUrl: string;
    apiKey?: string;
    model?: string;
    voice?: string;
    /** Fixed voice list; otherwise asks the server (Kokoro-FastAPI) or uses OpenAI's voices. */
    voices?: string[];
}

export function createOpenAiTts(opts: OpenAiTtsOptions): TtsProvider {
    const baseUrl = opts.baseUrl.replace(/\/+$/, '');
    const isOpenAi = /api\.openai\.com/.test(baseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

    return {
        name: `openai-compatible:${baseUrl}`,
        defaultVoice: opts.voice ?? (isOpenAi ? 'fable' : 'af_heart'),

        async listVoices(): Promise<TtsVoice[]> {
            let ids = opts.voices;
            if (!ids && !isOpenAi) {
                try {
                    const res = await fetch(`${baseUrl}/audio/voices`, { headers, signal: AbortSignal.timeout(5000) });
                    if (res.ok) {
                        const body = await res.json() as { voices?: (string | { id?: string; name?: string })[] };
                        ids = (body.voices ?? []).map(v => (typeof v === 'string' ? v : v.id ?? v.name ?? '')).filter(Boolean);
                    }
                } catch { /* fall through to defaults */ }
            }
            return (ids?.length ? ids : OPENAI_VOICES).map(id => ({ id, name: id }));
        },

        async synthesize(text, voice) {
            const res = await fetch(`${baseUrl}/audio/speech`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    model: opts.model ?? (isOpenAi ? 'gpt-4o-mini-tts' : 'kokoro'),
                    input: text,
                    voice,
                    response_format: 'mp3',
                }),
                signal: AbortSignal.timeout(60_000),
            });
            if (!res.ok) {
                const detail = await res.text().catch(() => '');
                throw new Error(`TTS ${res.status} from ${baseUrl}/audio/speech: ${detail.slice(0, 200)}`);
            }
            return { data: Buffer.from(await res.arrayBuffer()), extension: 'mp3' };
        },
    };
}
