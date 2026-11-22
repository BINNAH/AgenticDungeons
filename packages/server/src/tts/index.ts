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
    constructor(private readonly dir: string) {
        mkdirSync(dir, { recursive: true });
    }

    /** Synthesize (or reuse) audio; returns the cached file name. */
    async get(provider: TtsProvider, text: string, voice: string): Promise<string> {
        const hash = createHash('sha1').update(`${provider.name}\n${voice}\n${text}`).digest('hex').slice(0, 20);
        for (const ext of ['wav', 'mp3']) {
            if (existsSync(join(this.dir, `${hash}.${ext}`))) return `${hash}.${ext}`;
        }
        const { data, extension } = await provider.synthesize(text, voice);
        const file = `${hash}.${extension}`;
        writeFileSync(join(this.dir, file), data);
        return file;
    }

    /** Read a cached file by name; null for unknown or unsafe names. */
    read(file: string): { data: Buffer; contentType: string } | null {
        const match = /^([a-f0-9]{20})\.(wav|mp3)$/.exec(file);
        if (!match) return null;
        const path = join(this.dir, file);
        if (!existsSync(path)) return null;
        return { data: readFileSync(path), contentType: match[2] === 'wav' ? 'audio/wav' : 'audio/mpeg' };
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
