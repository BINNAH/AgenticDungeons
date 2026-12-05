/** Recognition supplies text; only the composer can send a player turn. */
export interface SpeechResult {
    readonly isFinal: boolean;
    readonly [index: number]: { transcript: string };
}

/** The common subset of SpeechRecognition and webkitSpeechRecognition. */
export interface SpeechRecognizer {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    maxAlternatives: number;
    onstart: (() => void) | null;
    onresult: ((event: { results: ArrayLike<SpeechResult> }) => void) | null;
    onerror: ((event: { error: string; message?: string }) => void) | null;
    /** Recording ended; waiting for server transcription. */
    onprocessing?: (() => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
    abort(): void;
}

type RecognitionConstructor = new () => SpeechRecognizer;
interface SpeechWindow {
    isSecureContext: boolean;
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
}

export function dictationSupport(browser: SpeechWindow): { create: (() => SpeechRecognizer) | null; hint: string | null } {
    if (!browser.isSecureContext) return {
        create: null,
        hint: 'Open the game over HTTPS to use the mic on your phone, or use your keyboard’s dictation button. Plain HTTP on a local network is not supported.',
    };
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    return Recognition ? { create: () => new Recognition(), hint: null } : {
        create: null,
        hint: 'This browser does not offer dictation. Use your keyboard’s dictation button or try a browser with speech recognition.',
    };
}

export interface DictationState {
    phase: 'idle' | 'starting' | 'listening' | 'stopping';
    text: string;
    notice: string | null;
}

function errorHint(error: string): string {
    switch (error) {
        case 'not-allowed':
        case 'service-not-allowed':
        case 'NotAllowedError':
            return 'Allow microphone and speech recognition access in your browser’s site settings, then tap the mic again.';
        case 'audio-capture':
        case 'NotFoundError':
            return 'No microphone is available. Check your microphone connection and device permissions, then try again.';
        case 'network':
            return 'The browser’s speech service could not connect. Check your internet connection, or use keyboard dictation.';
        case 'no-speech':
            return 'No speech was heard. Tap the mic and try again.';
        case 'language-not-supported':
            return 'Your browser cannot dictate in this language. Try your keyboard’s dictation button instead.';
        default:
            return 'Dictation stopped. Review the text, then tap the mic to try again or continue typing.';
    }
}

export class Dictation {
    state: DictationState = { phase: 'idle', text: '', notice: null };
    private recognition: SpeechRecognizer | null = null;
    private original = '';
    private heard = false;
    private final = false;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly opts: {
        create: () => SpeechRecognizer;
        lang: string;
        onChange: (state: DictationState) => void;
        onActiveChange: (active: boolean) => void;
        onComplete?: (text: string) => void;
        stopTimeoutMs?: number;
    }) {}

    get active(): boolean { return this.recognition !== null; }

    start(draft: string, stopOnSilence = false): void {
        if (this.active) return;
        this.original = draft;
        this.heard = false;
        this.final = false;
        this.update({ phase: 'starting', text: draft, notice: null });
        try {
            const recognition = this.opts.create();
            this.recognition = recognition;
            recognition.lang = this.opts.lang;
            recognition.continuous = !stopOnSilence;
            recognition.interimResults = true;
            recognition.maxAlternatives = 1;
            recognition.onstart = () => {
                if (this.recognition !== recognition || this.state.phase !== 'starting') return;
                this.update({ phase: 'listening' });
                // A forgotten mic should not keep listening indefinitely.
                this.timer = setTimeout(() => this.stop(), 120_000);
            };
            recognition.onresult = event => {
                if (this.recognition !== recognition) return;
                // Results are cumulative; interim words can change or disappear.
                const spoken = Array.from(event.results, result => result[0]?.transcript.trim() ?? '').filter(Boolean).join(' ');
                this.heard = !!spoken;
                this.final = this.heard && Array.from(event.results).every(result => result.isFinal);
                const separator = draft && !/\s$/.test(draft) ? ' ' : '';
                this.update({ text: spoken ? `${draft}${separator}${spoken}` : draft });
            };
            recognition.onerror = event => {
                if (this.recognition === recognition) this.finish(event.message || errorHint(event.error));
            };
            recognition.onprocessing = () => { if (this.recognition === recognition) this.stopping(); };
            recognition.onend = () => {
                if (this.recognition === recognition) this.finish();
            };
            this.opts.onActiveChange(true);
            recognition.start();
        } catch (error) {
            this.finish(errorHint(error instanceof Error ? error.name : ''));
        }
    }

    /** Wait for the last words before allowing review/send. */
    stop(): void {
        if (!this.recognition || this.state.phase === 'stopping') return;
        this.stopping();
        try { this.recognition.stop(); } catch { this.finish('Dictation stopped. Review your text before sending.'); }
    }

    /** Discard only this dictation, restoring whatever was typed before it. */
    cancel(): void {
        if (!this.active) return;
        this.release();
        this.update({ phase: 'idle', text: this.original, notice: null });
    }

    /** Backgrounding a phone stops the microphone immediately, keeping the visible draft. */
    interrupt(): void {
        if (this.active) this.finish('Dictation stopped when you left the page. Review your text before sending.');
    }

    /** Unmounting must not write late results into a different session’s draft. */
    dispose(): void { this.release(); }

    private finish(notice?: string): void {
        const complete = !notice && this.final;
        this.release();
        this.update({
            phase: 'idle',
            notice: notice ?? (this.heard ? 'Review your words, then tap Send. You can tap the mic to add more.' : errorHint('no-speech')),
        });
        if (complete) this.opts.onComplete?.(this.state.text);
    }

    private stopping(): void {
        this.clearTimer();
        this.update({ phase: 'stopping' });
        this.timer = setTimeout(() => this.finish('Dictation timed out. Review your text and try the mic again.'), this.opts.stopTimeoutMs ?? 5000);
    }

    private release(): void {
        this.clearTimer();
        const recognition = this.recognition;
        this.recognition = null;
        if (!recognition) return;
        recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
        recognition.onprocessing = null;
        try { recognition.abort(); } catch { /* Already stopped. */ }
        this.opts.onActiveChange(false);
    }

    private clearTimer(): void {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
    }

    private update(patch: Partial<DictationState>): void {
        this.state = { ...this.state, ...patch };
        this.opts.onChange(this.state);
    }
}

/** Do not steal Space from editable fields, controls, or a modal. */
export function bindPushToTalk(target: Window, opts: { start(): void; stop(): void; cancel(): void; canStart(): boolean }): () => void {
    let held = false;
    const down = (event: KeyboardEvent) => {
        if (event.code === 'Space' && event.repeat && held) { event.preventDefault(); return; }
        if (event.code !== 'Space' || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const element = event.target as Element | null;
        if (element?.closest?.('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="textbox"], [role="dialog"]') || !opts.canStart()) return;
        event.preventDefault();
        held = true;
        opts.start();
    };
    const up = (event: KeyboardEvent) => {
        if (event.code !== 'Space' || !held) return;
        event.preventDefault();
        held = false;
        opts.stop();
    };
    const blur = () => { if (held) { held = false; opts.cancel(); } };
    target.addEventListener('keydown', down);
    target.addEventListener('keyup', up);
    target.addEventListener('blur', blur);
    return () => {
        target.removeEventListener('keydown', down);
        target.removeEventListener('keyup', up);
        target.removeEventListener('blur', blur);
        blur();
    };
}

/** A tap toggles dictation; a hold consumes the ensuing click so release cannot restart it. */
export class MicPress {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private held = false;
    private suppressClick = false;
    constructor(private readonly opts: { start(): void; stop(): void; cancel(): void }) {}
    down() {
        this.cancel();
        this.suppressClick = false;
        this.timer = setTimeout(() => { this.timer = null; this.held = true; this.opts.start(); }, 250);
    }
    up() {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        if (this.held) { this.held = false; this.suppressClick = true; this.opts.stop(); }
    }
    cancel() {
        if (this.timer !== null) { clearTimeout(this.timer); this.suppressClick = true; }
        this.timer = null;
        if (this.held) { this.held = false; this.suppressClick = true; this.opts.cancel(); }
    }
    consumeClick() {
        const suppressed = this.suppressClick;
        this.suppressClick = false;
        return suppressed;
    }
}
