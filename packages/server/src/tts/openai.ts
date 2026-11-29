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
    /** Audio format to ask for (default mp3). The response's Content-Type decides how it's saved. */
    format?: 'mp3' | 'wav';
}

type VoiceEntry = string | { id?: string; name?: string; gender?: string; accent?: string };

function toVoice(v: VoiceEntry): TtsVoice | null {
    if (typeof v === 'string') return v ? { id: v, name: v } : null;
    const id = v.id ?? v.name;
    if (!id) return null;
    return { id, name: v.name ?? id, gender: v.gender, accent: v.accent };
}

export function createOpenAiTts(opts: OpenAiTtsOptions): TtsProvider {
    const baseUrl = opts.baseUrl.replace(/\/+$/, '');
    const isOpenAi = /api\.openai\.com/.test(baseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

    return {
        name: `openai-compatible:${baseUrl}`,
        defaultVoice: opts.voice ?? (isOpenAi ? 'fable' : 'af_heart'),
        supportsInstructions: true,

        async listVoices(): Promise<TtsVoice[]> {
            if (opts.voices?.length) return opts.voices.map(id => ({ id, name: id }));
            if (!isOpenAi) {
                try {
                    const res = await fetch(`${baseUrl}/audio/voices`, { headers, signal: AbortSignal.timeout(5000) });
                    if (res.ok) {
                        const body = await res.json() as { voices?: VoiceEntry[] };
                        const voices = (body.voices ?? []).map(toVoice).filter((v): v is TtsVoice => v !== null);
                        if (voices.length) return voices;
                    }
                } catch { /* fall through to defaults */ }
            }
            return OPENAI_VOICES.map(id => ({ id, name: id }));
        },

        async synthesize(text, voice, options) {
            const instructions = options?.instructions?.trim();
            const res = await fetch(`${baseUrl}/audio/speech`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    model: opts.model ?? (isOpenAi ? 'gpt-4o-mini-tts' : 'kokoro'),
                    input: text,
                    voice,
                    response_format: opts.format ?? 'mp3',
                    ...(instructions ? { instructions } : {}),
                }),
                signal: AbortSignal.timeout(60_000),
            });
            if (!res.ok) {
                const detail = await res.text().catch(() => '');
                throw new Error(`TTS ${res.status} from ${baseUrl}/audio/speech: ${detail.slice(0, 200)}`);
            }
            const wav = /wav/i.test(res.headers.get('content-type') ?? '');
            return { data: Buffer.from(await res.arrayBuffer()), extension: wav ? 'wav' : 'mp3' };
        },
    };
}
