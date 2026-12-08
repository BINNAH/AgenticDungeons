/**
 * Text-to-speech: providers, an on-disk audio cache, and a sentence chunker
 * that turns streamed DM narration into speakable pieces.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitThinking, ThinkingSplitter } from '../thinking';

export interface TtsVoice {
    id: string;
    name: string;
    gender?: string;
    accent?: string;
    description?: string;
}

export interface TtsSynthesizeOptions {
    /** Natural-language delivery/acting direction (e.g. "panicked, shouting", "hushed, ominous"). */
    instructions?: string;
}

/** A live stream of raw signed 16-bit little-endian PCM audio chunks. */
export interface TtsAudioStream {
    /** PCM sample rate in Hz (e.g. 24000). */
    sampleRate: number;
    /** Channel count (1 = mono). */
    channels: number;
    /** Async iterable of raw s16le PCM buffers. */
    chunks: AsyncIterable<Buffer>;
}

export interface TtsProvider {
    readonly name: string;
    /** Voice used when nothing else is set (the narrator). */
    readonly defaultVoice: string;
    /** True when the provider uses natural-language `instructions` (e.g. Qwen3-TTS, OpenAI gpt-4o-mini-tts). */
    readonly supportsInstructions?: boolean;
    listVoices(): Promise<TtsVoice[]>;
    synthesize(text: string, voice: string, options?: TtsSynthesizeOptions): Promise<{ data: Buffer; extension: 'wav' | 'mp3' }>;
    /** Optional streaming synthesis; return null to fall back to `synthesize()`. */
    synthesizeStream?(text: string, voice: string, options?: TtsSynthesizeOptions): Promise<TtsAudioStream | null>;
}

/** Standard 44-byte PCM_16 RIFF/WAVE header. Pass `null` for unknown-length streaming WAV. */
export function buildWavHeader(dataBytes: number | null, sampleRate: number, channels = 1): Buffer {
    const bitsPerSample = 16;
    const blockAlign = channels * (bitsPerSample / 8);
    const byteRate = sampleRate * blockAlign;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(dataBytes === null ? 0xffffffff : 36 + dataBytes, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(dataBytes === null ? 0xffffffff : dataBytes, 40);
    return header;
}

/** Extract sampleRate, channels, and raw PCM bytes from a PCM_16 WAV buffer, or null if invalid. */
export function parseWavPcm(wav: Buffer): { sampleRate: number; channels: number; pcm: Buffer } | null {
    if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
        return null;
    }
    let offset = 12;
    let sampleRate = 24000;
    let channels = 1;
    while (offset + 8 <= wav.length) {
        const id = wav.toString('ascii', offset, offset + 4);
        const size = wav.readUInt32LE(offset + 4);
        const bodyStart = offset + 8;
        if (id === 'fmt ' && bodyStart + 16 <= wav.length) {
            channels = wav.readUInt16LE(bodyStart + 2) || 1;
            sampleRate = wav.readUInt32LE(bodyStart + 4) || 24000;
        } else if (id === 'data') {
            const end = Math.min(wav.length, bodyStart + size);
            return { sampleRate, channels, pcm: wav.subarray(bodyStart, end) };
        }
        offset = bodyStart + size + (size % 2);
    }
    return null;
}

interface LiveSubscriber {
    onChunk(chunk: Buffer): void;
    onEnd(): void;
    onError(err: Error): void;
}

/** Multi-subscriber in-memory PCM stream that replays from byte 0 for late joiners. */
export class LiveAudioStream {
    private chunks: Buffer[] = [];
    private totalBytes = 0;
    private ended = false;
    private error: Error | null = null;
    private listeners = new Set<LiveSubscriber>();

    constructor(
        readonly hash: string,
        readonly sampleRate: number,
        readonly channels: number,
    ) {}

    push(chunk: Buffer): void {
        if (this.ended || this.error || chunk.length === 0) return;
        this.chunks.push(chunk);
        this.totalBytes += chunk.length;
        for (const sub of [...this.listeners]) sub.onChunk(chunk);
    }

    finish(): void {
        if (this.ended || this.error) return;
        this.ended = true;
        for (const sub of [...this.listeners]) sub.onEnd();
        this.listeners.clear();
    }

    fail(err: Error): void {
        if (this.ended || this.error) return;
        this.error = err;
        for (const sub of [...this.listeners]) sub.onError(err);
        this.listeners.clear();
    }

    toWav(): Buffer {
        return Buffer.concat([buildWavHeader(this.totalBytes, this.sampleRate, this.channels), ...this.chunks]);
    }

    subscribe(sub: LiveSubscriber): () => void {
        for (const chunk of this.chunks) sub.onChunk(chunk);
        if (this.error) {
            sub.onError(this.error);
            return () => {};
        }
        if (this.ended) {
            sub.onEnd();
            return () => {};
        }
        this.listeners.add(sub);
        return () => this.listeners.delete(sub);
    }
}

export type NarratedAudio =
    | { kind: 'file'; file: string }
    | { kind: 'live'; hash: string; done: Promise<string> };

/**
 * Generated audio on disk, keyed by a hash of voice + text (+ optional
 * instructions), so a line is only ever synthesized once and can be served by URL.
 */
export class AudioCache {
    /** Lines being synthesized right now, so a replay of a line still being voiced waits for it instead of doing it twice. */
    private pending = new Map<string, Promise<string>>();
    /** Active (or recently finished) streaming clips, keyed by cache hash. */
    private live = new Map<string, LiveAudioStream>();

    constructor(private readonly dir: string) {
        mkdirSync(dir, { recursive: true });
    }

    private hashKey(provider: TtsProvider, text: string, voice: string, instructions: string): string {
        const key = instructions
            ? `${provider.name}\n${voice}\n${text}\n${instructions}`
            : `${provider.name}\n${voice}\n${text}`;
        return createHash('sha1').update(key).digest('hex').slice(0, 20);
    }

    private existingFile(hash: string): string | null {
        for (const ext of ['wav', 'mp3']) {
            if (existsSync(join(this.dir, `${hash}.${ext}`))) return `${hash}.${ext}`;
        }
        return null;
    }

    /** Synthesize (or reuse) audio; returns the cached file name. */
    async get(provider: TtsProvider, text: string, voice: string, options?: TtsSynthesizeOptions): Promise<string> {
        const instructions = options?.instructions?.trim() || '';
        const hash = this.hashKey(provider, text, voice, instructions);
        const cached = this.existingFile(hash);
        if (cached) return cached;
        const running = this.pending.get(hash);
        if (running) return running;
        const call = instructions
            ? provider.synthesize(text, voice, { instructions })
            : provider.synthesize(text, voice);
        const job = call.then(({ data, extension }) => {
            const file = `${hash}.${extension}`;
            writeFileSync(join(this.dir, file), data);
            return file;
        }).finally(() => this.pending.delete(hash));
        this.pending.set(hash, job);
        return job;
    }

    /** Voice a line of narration. A saved voice the provider doesn't know (set under another provider) falls back to its default. */
    async narrate(provider: TtsProvider, text: string, voice: string, options?: TtsSynthesizeOptions): Promise<string> {
        try {
            return await this.get(provider, text, voice, options);
        } catch (err) {
            if (voice === provider.defaultVoice) throw err;
            return this.get(provider, text, provider.defaultVoice, options);
        }
    }

    /**
     * Start voicing a line with streaming when the provider supports it.
     * Returns immediately once either a cached file is found or the live stream
     * headers/first chunk are ready, while writing the completed WAV to disk in
     * the background for replays.
     */
    async startStream(provider: TtsProvider, text: string, voice: string, options?: TtsSynthesizeOptions): Promise<NarratedAudio> {
        const instructions = options?.instructions?.trim() || '';
        const hash = this.hashKey(provider, text, voice, instructions);
        const cached = this.existingFile(hash);
        if (cached) return { kind: 'file', file: cached };
        if (this.live.has(hash)) {
            return { kind: 'live', hash, done: this.pending.get(hash) ?? Promise.resolve(`${hash}.wav`) };
        }
        const running = this.pending.get(hash);
        if (running) return { kind: 'file', file: await running };
        if (!provider.synthesizeStream) {
            return { kind: 'file', file: await this.get(provider, text, voice, options) };
        }

        const audioStream = await provider.synthesizeStream(
            text,
            voice,
            instructions ? { instructions } : undefined,
        );
        if (!audioStream) {
            return { kind: 'file', file: await this.get(provider, text, voice, options) };
        }

        const live = new LiveAudioStream(hash, audioStream.sampleRate, audioStream.channels);
        this.live.set(hash, live);

        const job = (async () => {
            try {
                for await (const chunk of audioStream.chunks) {
                    live.push(chunk);
                }
                const file = `${hash}.wav`;
                const finalPath = join(this.dir, file);
                const tmpPath = join(this.dir, `${hash}.${process.pid}.${Date.now()}.tmp`);
                try {
                    writeFileSync(tmpPath, live.toWav());
                    renameSync(tmpPath, finalPath);
                } catch (err) {
                    try { unlinkSync(tmpPath); } catch { /* ignore */ }
                    throw err;
                }
                live.finish();
                const timer = setTimeout(() => {
                    if (this.live.get(hash) === live) this.live.delete(hash);
                }, 30_000);
                timer.unref();
                return file;
            } catch (err) {
                const error = err instanceof Error ? err : new Error(String(err));
                live.fail(error);
                if (this.live.get(hash) === live) this.live.delete(hash);
                throw error;
            }
        })().finally(() => this.pending.delete(hash));
        // Prevent unhandled rejections if the caller stops awaiting `done` early.
        job.catch(() => {});
        this.pending.set(hash, job);
        return { kind: 'live', hash, done: job };
    }

    /** Voice a line using streaming when available, falling back to the provider's default voice on unknown voices. */
    async narrateStream(provider: TtsProvider, text: string, voice: string, options?: TtsSynthesizeOptions): Promise<NarratedAudio> {
        try {
            return await this.startStream(provider, text, voice, options);
        } catch (err) {
            if (voice === provider.defaultVoice) throw err;
            return this.startStream(provider, text, provider.defaultVoice, options);
        }
    }

    /** Resolve an active live stream (or its completed cached WAV) by hash. */
    resolveLive(hash: string): { kind: 'live'; stream: LiveAudioStream } | { kind: 'wav'; path: string } | null {
        if (!/^[a-f0-9]{20}$/.test(hash)) return null;
        const active = this.live.get(hash);
        if (active) return { kind: 'live', stream: active };
        const wavPath = join(this.dir, `${hash}.wav`);
        if (existsSync(wavPath)) return { kind: 'wav', path: wavPath };
        return null;
    }

    /** Resolve a cached file to an absolute path and MIME type; null for unknown or unsafe names. */
    resolveFile(file: string): { path: string; contentType: string } | null {
        const match = /^([a-f0-9]{20})\.(wav|mp3)$/.exec(file);
        if (!match) return null;
        const path = join(this.dir, file);
        if (!existsSync(path)) return null;
        return { path, contentType: match[2] === 'wav' ? 'audio/wav' : 'audio/mpeg' };
    }

    /** Read a cached file by name; null for unknown or unsafe names. */
    read(file: string): { data: Buffer; contentType: string } | null {
        const hit = this.resolveFile(file);
        if (!hit) return null;
        return { data: readFileSync(hit.path), contentType: hit.contentType };
    }
}

/**
 * Splits streamed text into speakable chunks at sentence boundaries. The
 * first chunk is short (and may break a long opening sentence at a clause
 * boundary) so audio starts quickly; later chunks are longer so the voice
 * doesn't sound choppy.
 */
export class SentenceChunker {
    private buffer = '';
    private emitted = 0;

    constructor(
        private readonly onChunk: (text: string) => void,
        private readonly firstMinWords = 3,
        private readonly minWords = 25,
        private readonly firstClauseMinWords = 10,
    ) {}

    push(delta: string): void {
        this.buffer += delta;
        while (true) {
            const cut = this.nextCut();
            if (cut <= 0) break;
            this.emit(this.buffer.slice(0, cut));
            this.buffer = this.buffer.slice(cut);
        }
    }

    private nextCut(): number {
        const min = this.emitted === 0 ? this.firstMinWords : this.minWords;
        // Earliest sentence end (., !, ? optionally followed by a closing quote/bracket) followed by whitespace.
        const sentenceRe = /[.!?]["'”’)\]]?\s+/g;
        let sentenceCut = -1;
        let m: RegExpExecArray | null;
        while ((m = sentenceRe.exec(this.buffer)) !== null) {
            const end = m.index + m[0].length;
            if (wordCount(this.buffer.slice(0, end)) >= min) {
                sentenceCut = end;
                break;
            }
        }

        // For the very first chunk, also allow breaking a long opening sentence on a
        // clause boundary (comma, semicolon, colon, em/en dash) so TTS starts quickly.
        if (this.emitted === 0 && this.firstClauseMinWords > 0) {
            const clauseRe = /[,;:—–]["'”’)\]]?\s+/g;
            while ((m = clauseRe.exec(this.buffer)) !== null) {
                const end = m.index + m[0].length;
                if (sentenceCut > 0 && end >= sentenceCut) break;
                if (wordCount(this.buffer.slice(0, end)) >= this.firstClauseMinWords) {
                    return end;
                }
            }
        }

        return sentenceCut;
    }

    /** Emit whatever is left (end of message, or before a tool call). */
    flush(): void {
        this.emit(this.buffer);
        this.buffer = '';
    }

    /** Reset chunk pacing so the next segment starts with a fast first chunk. */
    resetPacing(): void {
        this.emitted = 0;
    }

    private emit(text: string): void {
        const clean = speakable(text);
        if (clean.length < 2) return;
        this.emitted++;
        this.onChunk(clean);
    }
}

const PARAGRAPH_MAX_WORDS = 120;
const PARAGRAPH_MAX_CHARS = 1000;

/**
 * Streaming audio can start before a whole clip is synthesized, so keep the
 * paragraph's context together. Bound unusually long paragraphs for Qwen's
 * finite text + audio KV cache, preferring a sentence end over a word boundary.
 */
class ParagraphChunker {
    private buffer = '';

    constructor(private readonly onChunk: (text: string) => void) {}

    push(delta: string): void {
        this.buffer += delta;
        while (true) {
            const cut = this.nextCut();
            if (cut <= 0) break;
            this.emit(this.buffer.slice(0, cut));
            this.buffer = this.buffer.slice(cut);
        }
    }

    private nextCut(): number {
        const paragraph = /\r?\n[ \t]*\r?\n/.exec(this.buffer);
        const paragraphCut = paragraph ? paragraph.index + paragraph[0].length : -1;
        // Examine a fixed prefix so token-sized deltas and replay split alike.
        const prefix = this.buffer.slice(0, PARAGRAPH_MAX_CHARS);
        const words = [...prefix.matchAll(/\S+\s/g)];
        const wordLimit = words[PARAGRAPH_MAX_WORDS - 1];
        const limitReachedAt = wordLimit ? wordLimit.index + wordLimit[0].length
            : this.buffer.length >= PARAGRAPH_MAX_CHARS ? PARAGRAPH_MAX_CHARS : -1;
        if (paragraphCut > 0 && (limitReachedAt < 0 || paragraphCut <= limitReachedAt)) return paragraphCut;
        if (limitReachedAt < 0) return -1;
        const lastWord = words.at(-1);
        const limit = wordLimit ? limitReachedAt : lastWord ? lastWord.index + lastWord[0].length : limitReachedAt;
        const sentences = [...this.buffer.slice(0, limit).matchAll(/[.!?]["'”’)\]]?\s/g)];
        const lastSentence = sentences.at(-1);
        return lastSentence ? lastSentence.index + lastSentence[0].length : limit;
    }

    flush(): void {
        this.emit(this.buffer);
        this.buffer = '';
    }

    private emit(text: string): void {
        const clean = speakable(text);
        if (clean.length >= 2) this.onChunk(clean);
    }
}

export type NarrationChunking = 'sentence' | 'paragraph';

/** A chunk of text to synthesize, attributed to an NPC speaker or null for the DM narrator. */
export interface VoicedChunk {
    text: string;
    speaker: string | null;
    /** Optional delivery/acting cue parsed from `*(direction)*`, stripped from spoken text. */
    direction?: string;
}

const NARRATOR_NAMES = new Set(['dm', 'dungeon master', 'narrator', 'gm', 'game master']);
const SPEAKER_PREFIX_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*([^*\n:!?]{1,48})(:)?\*\*|__([^_\n:!?]{1,48})(:)?__)/;
const MOOD_TAG_RE = /^\[([a-zA-Z]{2,20})\]/;
const DIR_TAG_RE = /^(?:\*\(([^*\n()]{1,80})(\)\*|\):\*)|_\(([^_\n()]{1,80})(\)_|\):_))/;
/** Leading stage direction on a narration line: `*(hushed, ominous)* The door creaks.` */
const NARRATION_DIRECTION_RE =
    /^[ \t]*(?:>[ \t]*)?(?:\*\(([^*\n()]{1,80})\)\*|_\(([^_\n()]{1,80})\)_)[ \t]+/;

function validSpeaker(raw: string): string | null {
    const name = raw.trim();
    if (!name || name.length > 48 || name.split(/\s+/).length > 6) return null;
    if (NARRATOR_NAMES.has(name.toLowerCase())) return null;
    return name;
}

function validDirection(raw: string | undefined): string | null {
    if (!raw) return null;
    const dir = raw.replace(/\s+/g, ' ').trim();
    if (!dir || dir.length > 80 || !/[a-zA-Z0-9]/.test(dir)) return null;
    return dir;
}

function matchDialogueHeader(buf: string): { speaker: string | null; direction: string | null; openingQuote: string } | null {
    const start = SPEAKER_PREFIX_RE.exec(buf);
    if (!start) return null;
    let hasColon = Boolean(start[2] ?? start[4]);
    let direction: string | null = null;
    let seenMood = false;
    let rest = buf.slice(start[0].length);

    while (true) {
        rest = rest.replace(/^[ \t]+/, '');
        if (!hasColon && rest[0] === ':') {
            hasColon = true;
            rest = rest.slice(1);
            continue;
        }
        if (!seenMood) {
            const mood = MOOD_TAG_RE.exec(rest);
            if (mood) {
                seenMood = true;
                rest = rest.slice(mood[0].length);
                continue;
            }
        }
        if (direction === null) {
            const dir = DIR_TAG_RE.exec(rest);
            if (dir) {
                const closing = dir[2] ?? dir[4] ?? '';
                if (closing.startsWith('):')) {
                    if (hasColon) return null;
                    hasColon = true;
                }
                direction = validDirection(dir[1] ?? dir[3]);
                rest = rest.slice(dir[0].length);
                continue;
            }
        }
        break;
    }

    if (!hasColon || rest.length !== 1 || (rest[0] !== '"' && rest[0] !== '“')) return null;
    return {
        speaker: validSpeaker(start[1] ?? start[3] ?? ''),
        direction,
        openingQuote: rest[0],
    };
}

/** True while `tail` after `**Name**` (or `**Name:**`) could still complete optional `[mood]`, `*(direction)*`, and `:` before `"`. */
function couldBeDirectionTail(tail: string, hasColon: boolean, seenMood = false, seenDir = false): boolean {
    const trimmed = tail.replace(/^[ \t]+/, '');
    if (trimmed.length === 0) return true;
    if (!hasColon && trimmed[0] === ':') {
        return couldBeDirectionTail(trimmed.slice(1), true, seenMood, seenDir);
    }
    if (!seenMood && trimmed[0] === '[') {
        const closeBracket = trimmed.indexOf(']', 1);
        if (closeBracket === -1) {
            const inner = trimmed.slice(1);
            return inner.length <= 20 && /^[a-zA-Z]*$/.test(inner);
        }
        const inner = trimmed.slice(1, closeBracket);
        if (inner.length < 2 || inner.length > 20 || !/^[a-zA-Z]+$/.test(inner)) return false;
        return couldBeDirectionTail(trimmed.slice(closeBracket + 1), hasColon, true, seenDir);
    }
    if (seenDir) return false;
    const ch = trimmed[0];
    if (ch !== '*' && ch !== '_') return false;
    if (trimmed.length === 1) return true;
    if (trimmed[1] !== '(') return false;
    const closeParen = trimmed.indexOf(')', 2);
    if (closeParen === -1) {
        const inner = trimmed.slice(2);
        return inner.length <= 80 && !inner.includes(ch) && !inner.includes('(');
    }
    const inner = trimmed.slice(2, closeParen);
    if (!inner.trim() || inner.length > 80 || inner.includes(ch) || inner.includes('(')) return false;
    const afterParen = trimmed.slice(closeParen + 1);
    if (afterParen.length === 0) return true;
    // `*(dir):* `
    if (!hasColon && afterParen[0] === ':') {
        const rest = afterParen.slice(1);
        if (rest.length === 0) return true;
        if (rest[0] !== ch) return false;
        return couldBeDirectionTail(rest.slice(1), true, seenMood, true);
    }
    if (afterParen[0] !== ch) return false;
    return couldBeDirectionTail(afterParen.slice(1), hasColon, seenMood, true);
}

/** True while a line prefix could still turn into `**Name:** "..."`, `**Name** *(tone)*: "..."`, or `**Name** [mood] *(tone)*: "..."`. */
function couldBeDialogueHeader(buf: string): boolean {
    if (buf.includes('\n') || buf.length > 200) return false;
    const rest = buf.replace(/^[ \t]*(?:>[ \t]*)?/, '');
    if (rest.length === 0) return true;
    const ch = rest[0];
    if (ch !== '*' && ch !== '_') return false;
    if (rest.length === 1) return true;
    if (rest[1] !== ch) return false;
    const body = rest.slice(2);
    const delim = ch + ch;
    const closeIdx = body.indexOf(delim);
    if (closeIdx === -1) {
        const trimmed = body.endsWith(ch) ? body.slice(0, -1) : body;
        const namePart = trimmed.endsWith(':') ? trimmed.slice(0, -1) : trimmed;
        return namePart.length <= 48 && !/[!?:]/.test(namePart) && !namePart.includes(ch);
    }
    const beforeClose = body.slice(0, closeIdx);
    const afterClose = body.slice(closeIdx + 2);
    const colonInside = beforeClose.endsWith(':');
    const namePart = colonInside ? beforeClose.slice(0, -1) : beforeClose;
    if (!namePart.trim() || namePart.length > 48 || /[!?:]/.test(namePart)) return false;
    return couldBeDirectionTail(afterClose, colonInside);
}

/** True while a line prefix could still turn into `*(direction)* Narration...`. */
function couldBeNarrationDirection(buf: string): boolean {
    if (buf.includes('\n') || buf.length > 96) return false;
    const rest = buf.replace(/^[ \t]*(?:>[ \t]*)?/, '');
    if (rest.length === 0) return true;
    const ch = rest[0];
    if (ch !== '*' && ch !== '_') return false;
    if (rest.length === 1) return true;
    if (rest[1] !== '(') return false;
    const closeParen = rest.indexOf(')', 2);
    if (closeParen === -1) {
        const inner = rest.slice(2);
        return inner.length <= 80 && !inner.includes(ch) && !inner.includes('(');
    }
    const inner = rest.slice(2, closeParen);
    if (!inner.trim() || inner.length > 80 || inner.includes(ch) || inner.includes('(')) return false;
    const afterParen = rest.slice(closeParen + 1);
    return afterParen.length === 0 || afterParen === ch;
}

/**
 * Splits streamed DM output into speakable chunks while tracking `**Name:** "..."`,
 * `**Name** *(tone)*: "..."`, and `*(mood)* Narration...` lines. Narration uses
 * `speaker: null`; spoken NPC lines strip the speaker label and stage direction
 * and emit under that speaker's name, flushing cleanly at every speaker or mood
 * transition so different voices/deliveries never share one audio clip. Use
 * paragraph chunking for streaming audio, sentence chunking for buffered audio.
 */
export class NarrationChunker {
    private mode: 'line_start' | 'narration' | 'dialogue' = 'line_start';
    private headerBuf = '';
    private speaker: string | null = null;
    private direction: string | null = null;
    private inCodeFence = false;
    private inner: SentenceChunker | ParagraphChunker;
    private readonly thinking = new ThinkingSplitter((kind, delta) => {
        if (kind === 'text') this.pushVisible(delta);
    });

    constructor(
        private readonly onChunk: (chunk: VoicedChunk) => void,
        chunking: NarrationChunking = 'sentence',
    ) {
        const emit = (text: string) => this.onChunk({
            text,
            speaker: this.speaker,
            ...(this.direction ? { direction: this.direction } : {}),
        });
        this.inner = chunking === 'paragraph' ? new ParagraphChunker(emit) : new SentenceChunker(emit);
    }

    push(delta: string): void {
        this.thinking.push(delta);
    }

    private pushVisible(delta: string): void {
        let i = 0;
        while (i < delta.length) {
            if (this.mode === 'line_start') {
                const nl = delta.indexOf('\n', i);
                if (this.inCodeFence) {
                    const end = nl === -1 ? delta.length : nl + 1;
                    const piece = delta.slice(i, end);
                    this.headerBuf += piece;
                    if (nl !== -1) {
                        if (/^[ \t]*```/.test(this.headerBuf)) this.inCodeFence = false;
                        this.inner.push(this.headerBuf);
                        this.headerBuf = '';
                    }
                    i = end;
                    continue;
                }
                const ch = delta[i++];
                if (ch === '\n') {
                    this.inner.push(`${this.headerBuf}\n`);
                    this.headerBuf = '';
                    continue;
                }
                this.headerBuf += ch;
                if (/^[ \t]*`{1,2}$/.test(this.headerBuf)) continue;
                if (/^[ \t]*```/.test(this.headerBuf)) {
                    this.inCodeFence = true;
                    this.inner.push(this.headerBuf);
                    this.headerBuf = '';
                    this.mode = 'narration';
                    continue;
                }
                const dialogue = matchDialogueHeader(this.headerBuf);
                if (dialogue) {
                    if (dialogue.speaker) {
                        this.inner.flush();
                        this.speaker = dialogue.speaker;
                        this.direction = dialogue.direction;
                        this.mode = 'dialogue';
                        this.headerBuf = '';
                        this.inner.push(dialogue.openingQuote);
                        continue;
                    }
                    // Narrator label (e.g. **DM:**) — treat as normal narration.
                    this.inner.push(this.headerBuf);
                    this.headerBuf = '';
                    this.mode = 'narration';
                    continue;
                }
                const narrDir = NARRATION_DIRECTION_RE.exec(this.headerBuf);
                if (narrDir) {
                    const dir = validDirection(narrDir[1] ?? narrDir[2]);
                    if (dir) {
                        this.inner.flush();
                        this.speaker = null;
                        this.direction = dir;
                        this.headerBuf = '';
                        this.mode = 'narration';
                        continue;
                    }
                }
                if (!couldBeDialogueHeader(this.headerBuf) && !couldBeNarrationDirection(this.headerBuf)) {
                    this.inner.push(this.headerBuf);
                    this.headerBuf = '';
                    this.mode = 'narration';
                }
            } else {
                const nl = delta.indexOf('\n', i);
                const end = nl === -1 ? delta.length : nl + 1;
                const piece = delta.slice(i, end);
                if (this.mode === 'dialogue') {
                    if (nl === -1) {
                        this.inner.push(piece);
                    } else {
                        this.inner.push(piece.slice(0, -1));
                        this.inner.flush();
                        this.speaker = null;
                        this.direction = null;
                        this.mode = 'line_start';
                    }
                } else {
                    if (nl === -1) {
                        this.inner.push(piece);
                    } else if (this.direction) {
                        this.inner.push(piece.slice(0, -1));
                        this.inner.flush();
                        this.direction = null;
                        this.mode = 'line_start';
                    } else {
                        this.inner.push(piece);
                        this.mode = 'line_start';
                    }
                }
                i = end;
            }
        }
    }

    /** Emit whatever is left (end of message, or before a tool call). */
    flush(): void {
        this.thinking.finish();
        if (this.headerBuf) {
            this.inner.push(this.headerBuf);
            this.headerBuf = '';
        }
        this.inner.flush();
        this.speaker = null;
        this.direction = null;
        this.mode = 'line_start';
    }

    /** Flush current text and reset first-chunk pacing for a new narration segment (e.g. after a tool call). */
    resetSegment(): void {
        this.flush();
        if (this.inner instanceof SentenceChunker) this.inner.resetPacing();
    }
}

/**
 * A finished message cut into the same speaker-attributed chunks live narration
 * made while it streamed, so replaying it reuses the cached audio.
 */
export function voicedChunks(text: string, chunking: NarrationChunking = 'sentence'): VoicedChunk[] {
    const chunks: VoicedChunk[] = [];
    const chunker = new NarrationChunker(chunk => chunks.push(chunk), chunking);
    for (const piece of splitThinking(text).text.match(/\S+\s*|\s+/g) ?? []) chunker.push(piece);
    chunker.flush();
    return chunks;
}

/**
 * A finished message cut into the same chunks live narration made of it while
 * it streamed, so replaying it reuses the cached audio. The text goes in a
 * word at a time, the way a model's deltas arrive.
 */
export function narrationChunks(text: string): string[] {
    const chunks: string[] = [];
    const chunker = new SentenceChunker(chunk => chunks.push(chunk));
    for (const piece of splitThinking(text).text.match(/\S+\s*|\s+/g) ?? []) chunker.push(piece);
    chunker.flush();
    return chunks;
}

function wordCount(s: string): number {
    return s.trim().split(/\s+/).filter(Boolean).length;
}

/** Strip markdown and leftovers that TTS would read aloud. */
export function speakable(text: string): string {
    return splitThinking(text).text
        .replace(/```[\s\S]*?```/g, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`#>~|]/g, '')
        .replace(/^\s*[-•]\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
}
