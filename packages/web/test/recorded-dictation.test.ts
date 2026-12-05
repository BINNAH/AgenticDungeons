import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dictation } from '../src/audio/dictation';
import { RecordedRecognizer, recordingMimeType } from '../src/audio/recorded-dictation';

class FakeRecorder {
    static isTypeSupported = (type: string) => type.startsWith('audio/webm');
    mimeType = 'audio/webm;codecs=opus';
    state = 'inactive';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    start() { this.state = 'recording'; }
    stop() {
        this.state = 'inactive';
        queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['voice']) }); this.onstop?.(); });
    }
}
let level = 0;
const closeContext = vi.fn(async () => {});
class FakeContext {
    createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData: (data: Float32Array) => data.fill(level) }; }
    createMediaStreamSource() { return { connect: () => {} }; }
    resume = async () => {};
    close = closeContext;
}
let track: { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null };
let stream: { getTracks(): typeof track[]; getAudioTracks(): typeof track[] };
const getUserMedia = vi.fn();
const post = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    track = { stop: vi.fn(), onended: null };
    stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    getUserMedia.mockReset().mockResolvedValue(stream);
    post.mockReset().mockResolvedValue(new Response(JSON.stringify({ text: 'Cast Shillelagh.' }), { status: 200 }));
    closeContext.mockClear(); level = 0;
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal('fetch', post);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const flush = () => vi.advanceTimersByTimeAsync(0);
function setup() {
    const completed = vi.fn();
    const active = vi.fn();
    const recognizer = new RecordedRecognizer('session/one');
    const d = new Dictation({ create: () => recognizer, lang: 'en', onChange: vi.fn(), onActiveChange: active, onComplete: completed, stopTimeoutMs: 125_000 });
    return { d, completed, active };
}

describe('recorded server dictation', () => {
    it('records without SpeechRecognition, releases the mic, and appends a single final transcription', async () => {
        const { d, completed, active } = setup();
        d.start('I turn.'); await flush();
        expect(d.state.phase).toBe('listening');
        d.stop();
        expect(track.stop).toHaveBeenCalledOnce();
        expect(d.state.phase).toBe('stopping');
        await flush();
        expect(post).toHaveBeenCalledWith('/api/sessions/session%2Fone/transcribe', expect.objectContaining({ method: 'POST', body: expect.any(Blob), headers: { 'Content-Type': 'audio/webm;codecs=opus' } }));
        expect(d.state.text).toBe('I turn. Cast Shillelagh.');
        expect(completed).toHaveBeenCalledOnce();
        expect(active.mock.calls).toEqual([[true], [false]]);
    });

    it.each(['stop', 'cancel', 'dispose'] as const)('releases late permission results after %s', async action => {
        let allow!: (value: typeof stream) => void;
        getUserMedia.mockReturnValue(new Promise(resolve => { allow = resolve; }));
        const { d, completed } = setup(); d.start('Keep.', true); d[action]();
        allow(stream); await flush();
        expect(track.stop).toHaveBeenCalledOnce();
        expect(post).not.toHaveBeenCalled();
        expect(completed).not.toHaveBeenCalled();
        expect(closeContext).toHaveBeenCalledOnce();
    });

    it('aborts pending transcription and ignores a late server response after cancel', async () => {
        let respond!: (response: Response) => void;
        post.mockReturnValue(new Promise(resolve => { respond = resolve; }));
        const { d, completed } = setup();
        d.start('Keep.'); await flush(); d.stop(); await flush();
        d.cancel();
        expect(post.mock.calls[0][1].signal.aborted).toBe(true);
        respond(new Response(JSON.stringify({ text: 'Late words.' }))); await flush();
        expect(d.state.text).toBe('Keep.'); expect(completed).not.toHaveBeenCalled();
    });

    it('stops after speech followed by silence, but keeps recording while push-to-talk is held', async () => {
        const { d, completed } = setup(); d.start('', true); await flush();
        level = 0.1; await vi.advanceTimersByTimeAsync(400);
        level = 0; await vi.advanceTimersByTimeAsync(1600);
        expect(completed).toHaveBeenCalledWith('Cast Shillelagh.');
        expect(closeContext).toHaveBeenCalledOnce();
        const held = setup(); held.d.start('', false); await flush();
        await vi.advanceTimersByTimeAsync(3000);
        expect(held.d.state.phase).toBe('listening'); held.d.cancel();
    });

    it('never submits silence, permission errors, or failed transcriptions', async () => {
        const silent = setup(); silent.d.start('', true); await flush();
        await vi.advanceTimersByTimeAsync(10_100);
        expect(silent.d.state.notice).toContain('No speech');
        expect(post).not.toHaveBeenCalled();
        getUserMedia.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
        const denied = setup(); denied.d.start('Draft'); await flush();
        expect(denied.d.state.notice).toContain('site settings');
        post.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Check STT_MODEL' }), { status: 502 }));
        const failed = setup(); failed.d.start('Keep'); await flush(); failed.d.stop(); await flush();
        expect(failed.d.state.text).toBe('Keep');
        expect(failed.d.state.notice).toContain('STT_MODEL');
        for (const item of [silent, denied, failed]) expect(item.completed).not.toHaveBeenCalled();
    });

    it('selects supported recorder formats including MP4 fallback', () => {
        expect(recordingMimeType(FakeRecorder)).toBe('audio/webm;codecs=opus');
        expect(recordingMimeType({ isTypeSupported: (type: string) => type === 'audio/mp4' })).toBe('audio/mp4');
    });
});
