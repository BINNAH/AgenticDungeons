import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindPushToTalk, Dictation, dictationSupport, MicPress, type DictationState, type SpeechRecognizer } from '../src/audio/dictation';

class FakeRecognition implements SpeechRecognizer {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 0;
    onstart: SpeechRecognizer['onstart'] = null;
    onresult: SpeechRecognizer['onresult'] = null;
    onerror: SpeechRecognizer['onerror'] = null;
    onend: SpeechRecognizer['onend'] = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();

    result(...parts: [string, boolean][]) {
        this.onresult?.({ results: parts.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })) });
    }
}

function setup() {
    const recognizers: FakeRecognition[] = [];
    const states: DictationState[] = [];
    const active = vi.fn();
    const dictation = new Dictation({
        create: () => { const r = new FakeRecognition(); recognizers.push(r); return r; },
        lang: 'en-GB', onChange: state => states.push(state), onActiveChange: active,
    });
    return { dictation, recognizers, states, active };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('browser dictation support', () => {
    it('accepts standard and prefixed implementations and explains unavailable contexts', () => {
        expect(dictationSupport({ isSecureContext: true, SpeechRecognition: FakeRecognition }).create?.()).toBeInstanceOf(FakeRecognition);
        expect(dictationSupport({ isSecureContext: true, webkitSpeechRecognition: FakeRecognition }).create?.()).toBeInstanceOf(FakeRecognition);
        expect(dictationSupport({ isSecureContext: false, SpeechRecognition: FakeRecognition })).toMatchObject({ create: null, hint: expect.stringContaining('HTTPS') });
        expect(dictationSupport({ isSecureContext: true })).toMatchObject({ create: null, hint: expect.stringContaining('keyboard') });
    });
});

describe('Dictation', () => {
    it('completes once, only after final words and end, and can request silence detection', () => {
        const r = new FakeRecognition();
        const complete = vi.fn();
        const d = new Dictation({ create: () => r, lang: 'en', onChange: vi.fn(), onActiveChange: vi.fn(), onComplete: complete });
        d.start('I prepare.', true);
        expect(r.continuous).toBe(false);
        r.result(['Shillelagh', false]);
        expect(complete).not.toHaveBeenCalled();
        d.stop();
        r.result(['Shillelagh.', true]);
        const end = r.onend;
        end?.(); end?.();
        expect(complete.mock.calls).toEqual([['I prepare. Shillelagh.']]);
    });

    it.each(['interim', 'silence', 'cancel', 'interrupt', 'error', 'timeout', 'dispose'])('never completes on %s', mode => {
        const r = new FakeRecognition();
        const complete = vi.fn();
        const d = new Dictation({ create: () => r, lang: 'en', onChange: vi.fn(), onActiveChange: vi.fn(), onComplete: complete });
        d.start('Existing draft', true);
        if (mode !== 'silence') r.result(['new words', mode !== 'interim']);
        if (mode === 'cancel') d.cancel();
        else if (mode === 'interrupt') d.interrupt();
        else if (mode === 'dispose') d.dispose();
        else if (mode === 'error') r.onerror?.({ error: 'network' });
        else if (mode === 'timeout') { d.stop(); vi.advanceTimersByTime(5000); }
        else r.onend?.();
        expect(complete).not.toHaveBeenCalled();
    });
    it('replaces interim hypotheses without duplicating cumulative results or the existing draft', () => {
        const { dictation: d, recognizers } = setup();
        d.start('I draw my bow.');
        const r = recognizers[0];
        expect(r).toMatchObject({ lang: 'en-GB', continuous: true, interimResults: true, maxAlternatives: 1 });
        r.onstart?.();
        r.result(['I aim at the door', false]);
        expect(d.state.text).toBe('I draw my bow. I aim at the door');
        r.result(['I aim at the guard.', true], ['And way', false]);
        r.result(['I aim at the guard.', true], ['And wait.', true]);
        expect(d.state.text).toBe('I draw my bow. I aim at the guard. And wait.');
        r.onend?.();
        expect(d.state.phase).toBe('idle');
        expect(d.state.notice).toContain('Review');
    });

    it('handles interim results being removed and preserves draft whitespace', () => {
        const { dictation: d, recognizers } = setup();
        d.start('My plan:\n');
        const r = recognizers[0];
        r.result(['Sneak.', true], ['Extra', false]);
        r.result(['Sneak.', true]);
        expect(d.state.text).toBe('My plan:\nSneak.');
        r.result();
        expect(d.state.text).toBe('My plan:\n');
    });

    it('waits for trailing results after Stop, then releases the mic and narration', () => {
        const { dictation: d, recognizers, active } = setup();
        d.start('');
        const r = recognizers[0];
        r.onstart?.();
        r.result(['I open', false]);
        d.stop();
        expect(d.active).toBe(true);
        expect(d.state.phase).toBe('stopping');
        expect(r.stop).toHaveBeenCalledOnce();
        r.result(['I open the chest.', true]);
        r.onend?.();
        expect(d.active).toBe(false);
        expect(d.state.text).toBe('I open the chest.');
        expect(active.mock.calls).toEqual([[true], [false]]);
        expect(r.abort).toHaveBeenCalledOnce();
    });

    it('Cancel restores the original text and ignores stale callbacks after another recording starts', () => {
        const { dictation: d, recognizers } = setup();
        d.start('Keep this.');
        const old = recognizers[0];
        const lateResult = old.onresult;
        const lateEnd = old.onend;
        const lateError = old.onerror;
        old.result(['Discard this.', true]);
        d.cancel();
        expect(d.state.text).toBe('Keep this.');
        expect(d.state.notice).toBeNull();
        d.start('New draft.');
        lateResult?.({ results: [{ 0: { transcript: 'Stale text' }, isFinal: true }] });
        lateEnd?.();
        lateError?.({ error: 'network' });
        expect(d.state.text).toBe('New draft.');
        expect(d.active).toBe(true);
    });

    it('does not start twice, and stopping before permission/start completes cannot reopen the mic', () => {
        const { dictation: d, recognizers } = setup();
        d.start('draft');
        d.start('replacement');
        expect(recognizers).toHaveLength(1);
        d.stop();
        recognizers[0].onstart?.();
        expect(d.state.phase).toBe('stopping');
        d.stop();
        expect(recognizers[0].stop).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(5000);
        expect(d.active).toBe(false);
        expect(d.state.text).toBe('draft');
    });

    it.each([
        ['not-allowed', 'site settings'], ['audio-capture', 'microphone connection'],
        ['network', 'internet connection'], ['no-speech', 'No speech'],
        ['language-not-supported', 'language'],
    ])('explains %s and preserves the draft', (error, hint) => {
        const { dictation: d, recognizers, active } = setup();
        d.start('Already typed');
        recognizers[0].onerror?.({ error });
        expect(d.state).toMatchObject({ phase: 'idle', text: 'Already typed', notice: expect.stringContaining(hint) });
        expect(d.active).toBe(false);
        expect(active).toHaveBeenLastCalledWith(false);
    });

    it('recovers from a synchronous start failure', () => {
        const r = new FakeRecognition();
        r.start.mockImplementation(() => { throw new DOMException('Denied', 'NotAllowedError'); });
        const active = vi.fn();
        const d = new Dictation({ create: () => r, lang: 'en', onChange: vi.fn(), onActiveChange: active });
        d.start('draft');
        expect(d.state).toMatchObject({ phase: 'idle', text: 'draft', notice: expect.stringContaining('site settings') });
        expect(active.mock.calls).toEqual([[true], [false]]);
    });

    it('ends on browser silence without automatically restarting', () => {
        const { dictation: d, recognizers } = setup();
        d.start('');
        recognizers[0].onstart?.();
        recognizers[0].result(['Look around.', false]);
        recognizers[0].onend?.();
        vi.advanceTimersByTime(120_000);
        expect(recognizers).toHaveLength(1);
        expect(d.state).toMatchObject({ phase: 'idle', text: 'Look around.' });
        d.start(d.state.text);
        recognizers[1].result(['Check the door.', true]);
        expect(d.state.text).toBe('Look around. Check the door.');
    });

    it('limits listening to two minutes and keeps the visible words if the service never ends', () => {
        const { dictation: d, recognizers } = setup();
        d.start('');
        const r = recognizers[0];
        r.onstart?.();
        r.result(['Investigate the altar', false]);
        vi.advanceTimersByTime(120_000);
        expect(r.stop).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(5000);
        expect(d.state).toMatchObject({ phase: 'idle', text: 'Investigate the altar' });
        expect(r.abort).toHaveBeenCalledOnce();
    });

    it('stops immediately on backgrounding, preserving text without accepting late results', () => {
        const { dictation: d, recognizers } = setup();
        d.start('');
        const r = recognizers[0];
        r.result(['Search the room', false]);
        const late = r.onresult;
        d.interrupt();
        late?.({ results: [{ 0: { transcript: 'Overwritten' }, isFinal: true }] });
        expect(d.state).toMatchObject({ phase: 'idle', text: 'Search the room' });
        expect(r.abort).toHaveBeenCalledOnce();
    });

    it('disposes quietly, releases narration, and cannot update an unmounted composer', () => {
        const { dictation: d, recognizers, states, active } = setup();
        d.start('');
        const r = recognizers[0];
        r.onstart?.();
        const lateEnd = r.onend;
        const count = states.length;
        d.dispose();
        lateEnd?.();
        vi.advanceTimersByTime(130_000);
        expect(states).toHaveLength(count);
        expect(active).toHaveBeenLastCalledWith(false);
        expect(r.onresult).toBeNull();
    });
});

describe('Space push-to-talk', () => {
    it('starts once per hold, suppresses repeat scrolling, stops on release and cancels on blur/cleanup', () => {
        const target = new EventTarget();
        const opts = { start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), canStart: () => true };
        const off = bindPushToTalk(target as unknown as Window, opts);
        const key = (type: string, props = {}) => {
            const event = Object.assign(new Event(type, { cancelable: true }), { code: 'Space', ...props });
            target.dispatchEvent(event); return event;
        };
        expect(key('keydown').defaultPrevented).toBe(true);
        expect(key('keydown', { repeat: true }).defaultPrevented).toBe(true);
        expect(opts.start).toHaveBeenCalledOnce();
        key('keyup'); key('keyup');
        expect(opts.stop).toHaveBeenCalledOnce();
        key('keydown'); target.dispatchEvent(new Event('blur')); key('keyup');
        expect(opts.cancel).toHaveBeenCalledOnce();
        key('keydown'); off();
        expect(opts.cancel).toHaveBeenCalledTimes(2);
        key('keydown');
        expect(opts.start).toHaveBeenCalledTimes(3);
    });

    it('ignores typing/controls, modifiers, composition, unavailable microphones and modal gates', () => {
        const target = new EventTarget();
        const start = vi.fn();
        let allowed = true;
        const off = bindPushToTalk(target as unknown as Window, { start, stop: vi.fn(), cancel: vi.fn(), canStart: () => allowed });
        for (const props of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { code: 'Enter' }, { repeat: true }]) {
            target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Space', ...props }));
        }
        const typing = Object.assign(new Event('keydown'), { code: 'Space' });
        Object.defineProperty(typing, 'target', { value: { closest: () => ({}) } });
        target.dispatchEvent(typing);
        allowed = false;
        target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Space' }));
        expect(start).not.toHaveBeenCalled(); off();
    });
});

describe('mic touch gestures', () => {
    it('leaves short taps to the toggle and stops a hold on release without toggling again', () => {
        const opts = { start: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
        const press = new MicPress(opts);
        press.down(); vi.advanceTimersByTime(100); press.up(); press.cancel();
        expect(press.consumeClick()).toBe(false);
        expect(opts.start).not.toHaveBeenCalled();
        press.down(); vi.advanceTimersByTime(250);
        expect(opts.start).toHaveBeenCalledOnce();
        press.up(); press.cancel();
        expect(opts.stop).toHaveBeenCalledOnce();
        expect(press.consumeClick()).toBe(true);
        expect(press.consumeClick()).toBe(false);
        expect(opts.cancel).not.toHaveBeenCalled();
    });

    it('cancels pending/held touches on pointer loss, backgrounding or unmount', () => {
        const opts = { start: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
        const press = new MicPress(opts);
        press.down(); press.cancel(); vi.advanceTimersByTime(300);
        expect(opts.start).not.toHaveBeenCalled();
        expect(press.consumeClick()).toBe(true);
        press.down(); vi.advanceTimersByTime(250); press.cancel(); press.up();
        expect(opts.cancel).toHaveBeenCalledOnce();
        expect(opts.stop).not.toHaveBeenCalled();
        expect(press.consumeClick()).toBe(true);
    });
});
