/**
 * Built-in Kokoro TTS via kokoro-js: runs the 82M-parameter Kokoro model on
 * the CPU inside this process, no extra server. Roughly real-time on a modern
 * CPU. The model (~90 MB) downloads from Hugging Face on first use.
 *
 * kokoro-js is an optional dependency; if it isn't installed, creating this
 * provider fails with instructions.
 */
import type { TtsProvider, TtsVoice } from './index';

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

interface KokoroModule {
    KokoroTTS: {
        from_pretrained(id: string, opts: { dtype: string; device: string }): Promise<KokoroInstance>;
    };
}
interface KokoroInstance {
    voices: Record<string, { name: string; language: string; gender: string }>;
    generate(text: string, opts: { voice: string }): Promise<{ toWav(): ArrayBuffer }>;
}

export async function isKokoroAvailable(): Promise<boolean> {
    try {
        await import('kokoro-js');
        return true;
    } catch {
        return false;
    }
}

export function createKokoroTts(opts: { voice?: string } = {}): TtsProvider & { ready(): Promise<void> } {
    const defaultVoice = opts.voice ?? 'af_heart';
    let loading: Promise<KokoroInstance> | null = null;
    // One synthesis at a time: CPU inference doesn't speed up by overlapping.
    let queue: Promise<unknown> = Promise.resolve();

    function load(): Promise<KokoroInstance> {
        if (!loading) {
            loading = (async () => {
                let mod: KokoroModule;
                try {
                    mod = await import('kokoro-js') as unknown as KokoroModule;
                } catch {
                    throw new Error('kokoro-js is not installed. Run `npm install kokoro-js`, or set TTS_PROVIDER=openai-compatible / none.');
                }
                const started = Date.now();
                const tts = await mod.KokoroTTS.from_pretrained(MODEL_ID, { dtype: 'q8', device: 'cpu' });
                console.log(`[tts] Kokoro loaded in ${((Date.now() - started) / 1000).toFixed(1)}s`);
                return tts;
            })();
            loading.catch(() => { loading = null; });
        }
        return loading;
    }

    return {
        name: 'kokoro',
        defaultVoice,
        async ready() { await load(); },

        async listVoices(): Promise<TtsVoice[]> {
            const tts = await load();
            return Object.entries(tts.voices).map(([id, v]) => ({
                id,
                name: v.name,
                gender: v.gender,
                accent: v.language === 'en-gb' ? 'British' : 'American',
            }));
        },

        synthesize(text, voice) {
            const run = queue.then(async () => {
                const tts = await load();
                const audio = await tts.generate(text, { voice: voice in tts.voices ? voice : defaultVoice });
                return { data: Buffer.from(audio.toWav()), extension: 'wav' as const };
            });
            queue = run.catch(() => {});
            return run;
        },
    };
}
