import type { SpeechRecognizer } from './dictation';

export function recordingMimeType(recorder: Pick<typeof MediaRecorder, 'isTypeSupported'>): string | undefined {
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(type => recorder.isTypeSupported(type));
}

/** Same interface as browser recognition, including cancellation during permission/upload. */
export class RecordedRecognizer implements SpeechRecognizer {
    lang = '';
    continuous = true;
    interimResults = false;
    maxAlternatives = 1;
    onstart: SpeechRecognizer['onstart'] = null;
    onresult: SpeechRecognizer['onresult'] = null;
    onerror: SpeechRecognizer['onerror'] = null;
    onend: SpeechRecognizer['onend'] = null;
    onprocessing: SpeechRecognizer['onprocessing'] = null;
    private cancelled = false;
    private stopped = false;
    private stream: MediaStream | null = null;
    private recorder: MediaRecorder | null = null;
    private context: AudioContext | null = null;
    private interval: ReturnType<typeof setInterval> | null = null;
    private aborter = new AbortController();

    constructor(private readonly sessionId: string) {}

    start(): void { void this.record(); }

    private async record() {
        try {
            // Unlock Web Audio within the tap's user activation, before the permission await.
            if (!this.continuous) {
                this.context = new AudioContext();
                void this.context.resume().catch(() => {});
            }
            const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
            if (this.cancelled || this.stopped) { stream.getTracks().forEach(track => track.stop()); return; }
            this.stream = stream;
            const mimeType = recordingMimeType(MediaRecorder);
            const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
            this.recorder = recorder;
            const chunks: Blob[] = [];
            let bytes = 0;
            recorder.ondataavailable = event => {
                if (this.cancelled || !event.data.size) return;
                bytes += event.data.size;
                if (bytes > 16 * 1024 * 1024) { this.fail('Record a shorter message (maximum 16 MiB).'); return; }
                chunks.push(event.data);
            };
            recorder.onerror = () => this.fail('The microphone recording failed. Check microphone permissions and try again.');
            recorder.onstop = () => { void this.transcribe(new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' })); };
            stream.getAudioTracks().forEach(track => { track.onended = () => this.fail('The microphone disconnected. Record your message again.'); });
            recorder.start(1000);
            this.onstart?.();
            if (!this.continuous) this.watchSilence(stream);
        } catch (error) {
            if (!this.cancelled) {
                this.onerror?.({ error: error instanceof Error ? error.name : 'audio-capture' });
                this.abort();
            }
        }
    }

    private watchSilence(stream: MediaStream) {
        // This analyser only measures the microphone; it does not play audio.
        const context = this.context!;
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        context.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let speechFrames = 0;
        let lastSpeech = Date.now();
        const started = Date.now();
        this.interval = setInterval(() => {
            analyser.getFloatTimeDomainData(samples);
            const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
            if (rms > 0.015) { speechFrames++; lastSpeech = Date.now(); }
            if (speechFrames >= 3 && Date.now() - lastSpeech >= 1500) this.stop();
            else if (speechFrames < 3 && Date.now() - started >= 10_000) this.fail('No speech was heard. Tap the mic and try again.');
        }, 100);
    }

    stop(): void {
        if (this.cancelled || this.stopped) return;
        this.stopped = true;
        if (!this.recorder) {
            // Release before permission resolves must not open the microphone later.
            this.onend?.();
            return;
        }
        this.onprocessing?.();
        if (this.recorder.state !== 'inactive') this.recorder.stop();
        this.releaseMic();
    }

    abort(): void {
        this.cancelled = true;
        this.aborter.abort();
        if (this.recorder) {
            this.recorder.ondataavailable = this.recorder.onstop = this.recorder.onerror = null;
            if (this.recorder.state !== 'inactive') this.recorder.stop();
        }
        this.releaseMic();
    }

    private releaseMic() {
        if (this.interval !== null) clearInterval(this.interval);
        this.interval = null;
        if (this.context) void this.context.close().catch(() => {});
        this.context = null;
        this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
        this.stream = null;
    }

    private fail(message: string) {
        if (this.cancelled) return;
        this.onerror?.({ error: 'recording', message });
        this.abort();
    }

    private async transcribe(audio: Blob) {
        this.releaseMic();
        if (this.cancelled) return;
        if (!audio.size) { this.fail('No audio was recorded. Tap the mic and try again.'); return; }
        this.onprocessing?.();
        try {
            const res = await fetch(`/api/sessions/${encodeURIComponent(this.sessionId)}/transcribe`, {
                method: 'POST', headers: { 'Content-Type': audio.type }, body: audio,
                signal: AbortSignal.any([this.aborter.signal, AbortSignal.timeout(120_000)]),
            });
            const body = await res.json() as { text?: unknown; error?: string };
            if (!res.ok) throw new Error(body.error || 'Transcription failed. Check the server’s STT settings and try again.');
            if (typeof body.text !== 'string') throw new Error('Transcription returned no text. Try the mic again.');
            if (this.cancelled) return;
            this.onresult?.({ results: [{ isFinal: true, 0: { transcript: body.text } }] });
            this.onend?.();
        } catch (error) {
            if (!this.cancelled) this.fail(error instanceof TypeError ? 'Could not reach the transcription server. Check your connection and try again.' : (error as Error).message);
        }
    }
}
