/**
 * Text-to-speech: providers, an on-disk audio cache, and a sentence chunker
 * that turns streamed DM narration into speakable pieces.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TtsVoice {
    id: string;
    name: string;
    gender?: string;
    accent?: string;
}

export interface TtsProvider {
    readonly name: string;
    /** Voice used when nothing else is set (the narrator). */
    readonly defaultVoice: string;
    listVoices(): Promise<TtsVoice[]>;
    synthesize(text: string, voice: string): Promise<{ data: Buffer; extension: 'wav' | 'mp3' }>;
}

/**
 * Generated audio on disk, keyed by a hash of voice + text, so a line is only
 * ever synthesized once and can be served by URL.
 */
export class AudioCache {
    /** Lines being synthesized right now, so a replay of a line still being voiced waits for it instead of doing it twice. */
    private pending = new Map<string, Promise<string>>();

    constructor(private readonly dir: string) {
        mkdirSync(dir, { recursive: true });
    }

    /** Synthesize (or reuse) audio; returns the cached file name. */
    async get(provider: TtsProvider, text: string, voice: string): Promise<string> {
        const hash = createHash('sha1').update(`${provider.name}\n${voice}\n${text}`).digest('hex').slice(0, 20);
        for (const ext of ['wav', 'mp3']) {
            if (existsSync(join(this.dir, `${hash}.${ext}`))) return `${hash}.${ext}`;
        }
        const running = this.pending.get(hash);
        if (running) return running;
        const job = provider.synthesize(text, voice).then(({ data, extension }) => {
            const file = `${hash}.${extension}`;
            writeFileSync(join(this.dir, file), data);
            return file;
        }).finally(() => this.pending.delete(hash));
        this.pending.set(hash, job);
        return job;
    }

    /** Voice a line of narration. A saved voice the provider doesn't know (set under another provider) falls back to its default. */
    async narrate(provider: TtsProvider, text: string, voice: string): Promise<string> {
        try {
            return await this.get(provider, text, voice);
        } catch (err) {
            if (voice === provider.defaultVoice) throw err;
            return this.get(provider, text, provider.defaultVoice);
        }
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
 * first chunk is short so audio starts quickly; later chunks are longer so
 * the voice doesn't sound choppy.
 */
export class SentenceChunker {
    private buffer = '';
    private emitted = 0;

    constructor(
        private readonly onChunk: (text: string) => void,
        private readonly firstMinWords = 6,
        private readonly minWords = 25,
    ) {}

    push(delta: string): void {
        this.buffer += delta;
        const min = this.emitted === 0 ? this.firstMinWords : this.minWords;
        // Last sentence end (., !, ? optionally followed by a closing quote/bracket) followed by whitespace.
        const re = /[.!?]["'”’)\]]?\s+/g;
        let cut = -1;
        let m: RegExpExecArray | null;
        while ((m = re.exec(this.buffer)) !== null) {
            const candidate = this.buffer.slice(0, m.index + m[0].length);
            if (wordCount(candidate) >= min) cut = m.index + m[0].length;
        }
        if (cut > 0) {
            this.emit(this.buffer.slice(0, cut));
            this.buffer = this.buffer.slice(cut);
        }
    }

    /** Emit whatever is left (end of message, or before a tool call). */
    flush(): void {
        this.emit(this.buffer);
        this.buffer = '';
    }

    private emit(text: string): void {
        const clean = speakable(text);
        if (clean.length < 2) return;
        this.emitted++;
        this.onChunk(clean);
    }
}

/** A chunk of text to synthesize, attributed to an NPC speaker or null for the DM narrator. */
export interface VoicedChunk {
    text: string;
    speaker: string | null;
}

const NARRATOR_NAMES = new Set(['dm', 'dungeon master', 'narrator', 'gm', 'game master']);
const DIALOGUE_HEADER_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*([^*\n:!?]{1,48})(?::\*\*|\*\*:)|__([^_\n:!?]{1,48})(?::__|__:))[ \t]*(["“])/;

function validSpeaker(raw: string): string | null {
    const name = raw.trim();
    if (!name || name.length > 48 || name.split(/\s+/).length > 6) return null;
    if (NARRATOR_NAMES.has(name.toLowerCase())) return null;
    return name;
}

/** True while a line prefix could still turn into `**Name:** "..."` as more characters stream in. */
function couldBeDialogueHeader(buf: string): boolean {
    if (buf.includes('\n') || buf.length > 72) return false;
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
    if (colonInside) return /^[ \t]*$/.test(afterClose);
    return afterClose.length === 0 || /^:[ \t]*$/.test(afterClose);
}

/**
 * Splits streamed DM output into speakable chunks while tracking `**Name:** "..."`
 * dialogue lines. Narration uses `speaker: null`; spoken NPC lines strip the
 * speaker prefix and emit under that speaker's name, flushing cleanly at every
 * speaker transition so DM prose and NPC speech never share one audio clip.
 */
export class NarrationChunker {
    private mode: 'line_start' | 'narration' | 'dialogue' = 'line_start';
    private headerBuf = '';
    private speaker: string | null = null;
    private inCodeFence = false;
    private inner: SentenceChunker;

    constructor(
        private readonly onChunk: (chunk: VoicedChunk) => void,
        firstMinWords = 6,
        minWords = 25,
    ) {
        this.inner = new SentenceChunker(
            text => this.onChunk({ text, speaker: this.speaker }),
            firstMinWords,
            minWords,
        );
    }

    push(delta: string): void {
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
                const match = DIALOGUE_HEADER_RE.exec(this.headerBuf);
                if (match) {
                    const name = validSpeaker(match[1] ?? match[2] ?? '');
                    if (name) {
                        this.inner.flush();
                        this.speaker = name;
                        this.mode = 'dialogue';
                        const openingQuote = match[3];
                        this.headerBuf = '';
                        this.inner.push(openingQuote);
                        continue;
                    }
                    // Narrator label (e.g. **DM:**) — treat as normal narration.
                    this.inner.push(this.headerBuf);
                    this.headerBuf = '';
                    this.mode = 'narration';
                    continue;
                }
                if (!couldBeDialogueHeader(this.headerBuf)) {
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
                        this.mode = 'line_start';
                    }
                } else {
                    this.inner.push(piece);
                    if (nl !== -1) this.mode = 'line_start';
                }
                i = end;
            }
        }
    }

    /** Emit whatever is left (end of message, or before a tool call). */
    flush(): void {
        if (this.headerBuf) {
            this.inner.push(this.headerBuf);
            this.headerBuf = '';
        }
        this.inner.flush();
        this.speaker = null;
        this.mode = 'line_start';
    }
}

/**
 * A finished message cut into the same speaker-attributed chunks live narration
 * made while it streamed, so replaying it reuses the cached audio.
 */
export function voicedChunks(text: string): VoicedChunk[] {
    const chunks: VoicedChunk[] = [];
    const chunker = new NarrationChunker(chunk => chunks.push(chunk));
    for (const piece of text.match(/\S+\s*|\s+/g) ?? []) chunker.push(piece);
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
    for (const piece of text.match(/\S+\s*|\s+/g) ?? []) chunker.push(piece);
    chunker.flush();
    return chunks;
}

function wordCount(s: string): number {
    return s.trim().split(/\s+/).filter(Boolean).length;
}

/** Strip markdown and leftovers that TTS would read aloud. */
export function speakable(text: string): string {
    return text
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`#>~|]/g, '')
        .replace(/^\s*[-•]\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
}
