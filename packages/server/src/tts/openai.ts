/**
 * TTS through any OpenAI-style /audio/speech endpoint: Kokoro-FastAPI (a GPU
 * Kokoro server, `model: "kokoro"`), OpenAI itself, or compatible services.
 */
import { parseWavPcm, type TtsAudioStream, type TtsProvider, type TtsVoice } from './index';

const OPENAI_VOICES: readonly TtsVoice[] = [
    { id: 'alloy', name: 'alloy' },
    { id: 'ash', name: 'ash', gender: 'Male' },
    { id: 'ballad', name: 'ballad', gender: 'Male', accent: 'British' },
    { id: 'coral', name: 'coral', gender: 'Female' },
    { id: 'echo', name: 'echo', gender: 'Male' },
    { id: 'fable', name: 'fable', accent: 'British' },
    { id: 'nova', name: 'nova', gender: 'Female' },
    { id: 'onyx', name: 'onyx', gender: 'Male' },
    { id: 'sage', name: 'sage', gender: 'Female' },
    { id: 'shimmer', name: 'shimmer', gender: 'Female' },
];

export interface OpenAiTtsOptions {
    baseUrl: string;
    apiKey?: string;
    model?: string;
    voice?: string;
    /** Fixed voice list; otherwise asks the server (Kokoro-FastAPI) or uses OpenAI's voices. */
    voices?: string[];
    /** Audio format to ask for (default mp3). The response's Content-Type decides how it's saved. */
    format?: 'mp3' | 'wav';
    /** Enable raw PCM streaming via `stream: true` on `/audio/speech` (e.g. Qwen3-TTS GPU server). */
    streaming?: boolean;
}

type VoiceEntry = string | { id?: string; name?: string; gender?: string; accent?: string; description?: string };

/** Infer gender/accent from bare Kokoro voice IDs (e.g. `af_heart`, `bm_george`) when an external server omits metadata. */
function inferVoiceMetadata(id: string): Partial<Pick<TtsVoice, 'name' | 'gender' | 'accent'>> {
    const kokoro = /^([ab])([fm])_([a-z0-9_-]+)$/i.exec(id);
    if (kokoro) {
        const accent = kokoro[1].toLowerCase() === 'b' ? 'British' : 'American';
        const gender = kokoro[2].toLowerCase() === 'f' ? 'Female' : 'Male';
        const raw = kokoro[3];
        return { name: raw[0].toUpperCase() + raw.slice(1), gender, accent };
    }
    const openAi = OPENAI_VOICES.find(v => v.id === id.toLowerCase());
    if (openAi) {
        return { ...(openAi.gender ? { gender: openAi.gender } : {}), ...(openAi.accent ? { accent: openAi.accent } : {}) };
    }
    return {};
}

function toVoice(v: VoiceEntry): TtsVoice | null {
    if (typeof v === 'string') {
        if (!v) return null;
        const inferred = inferVoiceMetadata(v);
        return { id: v, name: inferred.name ?? v, ...(inferred.gender ? { gender: inferred.gender } : {}), ...(inferred.accent ? { accent: inferred.accent } : {}) };
    }
    const id = v.id ?? v.name;
    if (!id) return null;
    const inferred = (!v.gender || !v.accent) ? inferVoiceMetadata(id) : {};
    const gender = v.gender ?? inferred.gender;
    const accent = v.accent ?? inferred.accent;
    return {
        id,
        name: v.name ?? inferred.name ?? id,
        ...(gender ? { gender } : {}),
        ...(accent ? { accent } : {}),
        ...(v.description ? { description: v.description } : {}),
    };
}

async function* streamBody(body: ReadableStream<Uint8Array>): AsyncIterable<Buffer> {
    const reader = body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        }
    } finally {
        reader.releaseLock();
    }
}

export function createOpenAiTts(opts: OpenAiTtsOptions): TtsProvider {
    const baseUrl = opts.baseUrl.replace(/\/+$/, '');
    const isOpenAi = /api\.openai\.com/.test(baseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

    const provider: TtsProvider = {
        name: `openai-compatible:${baseUrl}`,
        defaultVoice: opts.voice ?? (isOpenAi ? 'fable' : 'af_heart'),
        supportsInstructions: true,

        async listVoices(): Promise<TtsVoice[]> {
            if (opts.voices?.length) return opts.voices.map(toVoice).filter((v): v is TtsVoice => v !== null);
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
            return OPENAI_VOICES.map(v => ({ ...v }));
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

    if (opts.streaming) {
        provider.synthesizeStream = async (text, voice, options): Promise<TtsAudioStream | null> => {
            const instructions = options?.instructions?.trim();
            const res = await fetch(`${baseUrl}/audio/speech`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    model: opts.model ?? (isOpenAi ? 'gpt-4o-mini-tts' : 'kokoro'),
                    input: text,
                    voice,
                    response_format: 'pcm',
                    stream: true,
                    ...(instructions ? { instructions } : {}),
                }),
                signal: AbortSignal.timeout(120_000),
            });
            if (!res.ok) {
                const detail = await res.text().catch(() => '');
                throw new Error(`TTS ${res.status} from ${baseUrl}/audio/speech: ${detail.slice(0, 200)}`);
            }
            const contentType = res.headers.get('content-type') ?? '';
            if (/pcm/i.test(contentType) && res.body) {
                const sampleRate = Number(res.headers.get('x-sample-rate')) || 24000;
                const channels = Number(res.headers.get('x-channels')) || 1;
                return { sampleRate, channels, chunks: streamBody(res.body) };
            }
            // Compatibility: an older server that ignored `stream: true` answered with a complete WAV.
            if (/wav/i.test(contentType)) {
                const parsed = parseWavPcm(Buffer.from(await res.arrayBuffer()));
                if (parsed) {
                    return {
                        sampleRate: parsed.sampleRate,
                        channels: parsed.channels,
                        chunks: (async function* () { yield parsed.pcm; })(),
                    };
                }
            }
            await res.body?.cancel().catch(() => {});
            return null;
        };
    }

    return provider;
}
