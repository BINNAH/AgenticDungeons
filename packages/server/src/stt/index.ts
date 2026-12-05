/** Speech recognition supplies text only; sending a player turn remains a client action. */
export interface TranscriptionRequest {
    audio: Buffer;
    mimeType: string;
    prompt: string;
    signal?: AbortSignal;
}

export interface SttProvider {
    name: string;
    transcribe(request: TranscriptionRequest): Promise<string>;
}

export function createOpenAiStt(opts: { baseUrl: string; apiKey?: string; model?: string; timeoutMs?: number }): SttProvider {
    return {
        name: 'openai-compatible',
        async transcribe({ audio, mimeType, prompt, signal }) {
            const form = new FormData();
            const extension = mimeType.includes('wav') ? 'wav' : mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm';
            form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `speech.${extension}`);
            form.set('model', opts.model ?? 'whisper-1');
            // OpenAI calls this "prompt"; the local sidecar passes it as initial_prompt.
            form.set('prompt', prompt);
            form.set('response_format', 'json');
            const timeout = AbortSignal.timeout(opts.timeoutMs ?? 120_000);
            const res = await fetch(`${opts.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`, {
                method: 'POST', body: form,
                headers: opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {},
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            });
            if (!res.ok) throw new Error(`Transcription service returned HTTP ${res.status}. Check STT_MODEL, STT_BASE_URL, and STT_API_KEY on the server.`);
            const body = await res.json() as { text?: unknown };
            if (typeof body.text !== 'string') throw new Error('Transcription service returned no text. Check that STT_BASE_URL supports /audio/transcriptions.');
            return body.text.trim();
        },
    };
}
