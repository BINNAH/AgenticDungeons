/** Separates explicit inline reasoning before streamed text reaches chat or speech. */
export class ThinkingSplitter {
    private pending = '';
    private thinking = false;

    constructor(private readonly emit: (kind: 'text' | 'thinking', delta: string) => void) {}

    push(delta: string): void {
        this.pending += delta;
        while (this.pending) {
            const tag = /<\/?think>/i.exec(this.pending);
            if (tag) {
                this.send(this.pending.slice(0, tag.index));
                this.thinking = tag[0][1] !== '/';
                this.pending = this.pending.slice(tag.index + tag[0].length);
                continue;
            }
            // Hold just a possible tag prefix; tags can span arbitrary token boundaries.
            const lower = this.pending.toLowerCase();
            let held = 0;
            for (let n = 1; n <= Math.min(7, lower.length); n++) {
                if (['<think>', '</think>'].some(tag => tag.startsWith(lower.slice(-n)))) held = n;
            }
            this.send(this.pending.slice(0, this.pending.length - held));
            this.pending = held ? this.pending.slice(-held) : '';
            break;
        }
    }

    /** A truncated tag/reasoning block must never become spoken text at end of message. */
    finish(): void {
        this.pending = '';
        this.thinking = false;
    }

    private send(text: string): void {
        if (text) this.emit(this.thinking ? 'thinking' : 'text', text);
    }
}

export function splitThinking(raw: string): { text: string; thinking: string } {
    const parts: { kind: 'text' | 'thinking'; value: string }[] = [];
    const split = new ThinkingSplitter((kind, value) => {
        const last = parts.at(-1);
        if (last?.kind === kind) last.value += value;
        else parts.push({ kind, value });
    });
    // Some saved responses omit the opening tag because the chat template supplied it.
    const close = raw.search(/<\/think>/i);
    const open = raw.search(/<think>/i);
    if (close !== -1 && (open === -1 || close < open)) split.push('<think>');
    split.push(raw);
    split.finish();
    return {
        text: parts.filter(p => p.kind === 'text').map(p => p.value).join('').trim(),
        thinking: parts.filter(p => p.kind === 'thinking').map(p => p.value.trim()).filter(Boolean).join('\n\n'),
    };
}
