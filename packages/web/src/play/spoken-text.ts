import type { Element, Root, Text } from 'hast';
import type { ActiveSpeech } from '../audio/narration';
import type { DmBlock } from './dialogue';

export interface SpokenHighlight {
    text: string;
    occurrence: number;
}

/** Match what is heard while retaining offsets into the original displayed text. */
function normalized(text: string, markdown = false) {
    const offsets: number[] = [];
    let value = '';
    const source = markdown ? text
        .replace(/```[\s\S]*?```/g, match => ' '.repeat(match.length))
        .replace(/(!?\[[^\]]*\])\([^)]*\)/g, (match, label: string) => label + ' '.repeat(match.length - label.length))
        .replace(/[*_`#>~]/g, '') : text;
    for (let index = 0; index < source.length;) {
        const char = String.fromCodePoint(source.codePointAt(index)!);
        if (/[\p{L}\p{N}]/u.test(char)) {
            const lower = char.toLowerCase();
            value += lower;
            for (let i = 0; i < lower.length; i++) offsets.push(index);
        } else if (!/[’'"“”]/u.test(char) && value && !value.endsWith(' ')) {
            value += ' ';
            offsets.push(index);
        }
        index += char.length;
    }
    if (value.endsWith(' ')) { value = value.slice(0, -1); offsets.pop(); }
    return { value, offsets };
}

function findWords(haystack: string, needle: string, from = 0): number {
    if (!needle) return -1;
    let at = haystack.indexOf(needle, from);
    while (at >= 0) {
        const end = at + needle.length;
        if ((at === 0 || haystack[at - 1] === ' ') && (end === haystack.length || haystack[end] === ' ')) return at;
        at = haystack.indexOf(needle, at + 1);
    }
    return -1;
}

export interface SpokenPassage {
    block: number;
    beat?: number;
    highlight: SpokenHighlight;
}

/** Follow previous clips through the blocks; identical dialogue must not light up every speaker. */
export function spokenPassage(blocks: DmBlock[], speech: ActiveSpeech | null, onlyBlock?: number): SpokenPassage | null {
    if (!speech) return null;
    const segments: { block: number; beat?: number; speaker?: string; text: string }[] = [];
    for (let i = 0; i < blocks.length; i++) {
        if (onlyBlock !== undefined && i !== onlyBlock) continue;
        const block = blocks[i];
        if (block.kind === 'narration') {
            segments.push({ block: i, text: normalized(block.text, true).value });
        } else {
            const speaker = block.speaker.toLowerCase();
            for (let b = 0; b < block.beats.length; b++) {
                segments.push({ block: i, beat: b, speaker, text: normalized(block.beats[b].text, true).value });
            }
        }
    }
    let segIndex = 0;
    let from = 0;
    let result: SpokenPassage | null = null;
    for (const clip of [...speech.previous, speech]) {
        result = null;
        const needle = normalized(clip.text).value;
        for (let i = segIndex; i < segments.length; i++) {
            const seg = segments[i];
            if (seg.speaker !== clip.speaker?.toLowerCase()) continue;
            const at = findWords(seg.text, needle, i === segIndex ? from : 0);
            if (at < 0) continue;
            let occurrence = 0;
            for (let earlier = findWords(seg.text, needle); earlier >= 0 && earlier < at; earlier = findWords(seg.text, needle, earlier + needle.length)) occurrence++;
            result = {
                block: seg.block,
                ...(seg.beat !== undefined ? { beat: seg.beat } : {}),
                highlight: { text: clip.text, occurrence },
            };
            segIndex = i;
            from = at + needle.length;
            break;
        }
    }
    return result;
}

export function spokenRange(text: string, highlight: SpokenHighlight): { start: number; end: number } | null {
    const { value, offsets } = normalized(text);
    const needle = normalized(highlight.text).value;
    let at = findWords(value, needle);
    for (let i = 0; i < highlight.occurrence && at >= 0; i++) at = findWords(value, needle, at + needle.length);
    if (at < 0) return null;
    const start = offsets[at];
    const last = offsets[at + needle.length - 1];
    let end = last + String.fromCodePoint(text.codePointAt(last)!).length;
    while (/[.!?,;:]/.test(text[end] ?? '') && end < text.length) end++;
    return { start, end };
}

/** Remove later text from the rendered tree, retaining the current chunk's Markdown. */
export function rehypeSpokenReveal(through?: SpokenHighlight) {
    return (tree: Root) => {
        if (!through) return;
        let text = '';
        const collect = (parent: Root | Element) => {
            for (const node of parent.children) {
                if (node.type === 'text') text += node.value;
                else if (node.type === 'element' && node.tagName !== 'pre') {
                    if (node.tagName === 'br') text += '\n';
                    collect(node);
                }
            }
        };
        collect(tree);
        const range = spokenRange(text, through);
        if (!range) return; // Unusual formatting must never make spoken text unreadable.
        let remaining = range.end;
        while (/["”’')\]]/.test(text[remaining] ?? '') && remaining < text.length) remaining++;
        const trim = (parent: Root | Element) => {
            parent.children = parent.children.filter(node => {
                if (remaining <= 0) return false;
                if (node.type === 'text') {
                    const length = node.value.length;
                    node.value = node.value.slice(0, remaining);
                    remaining -= length;
                } else if (node.type === 'element' && node.tagName !== 'pre') {
                    if (node.tagName === 'br') remaining--;
                    trim(node);
                }
                return true;
            });
        };
        trim(tree);
    };
}

/** Mark rendered text nodes, preserving links, emphasis, and all other Markdown structure. */
export function rehypeSpokenHighlight(highlight: SpokenHighlight) {
    return (tree: Root) => {
        const leaves: { node: Text; parent: Root | Element; start: number }[] = [];
        let text = '';
        const visit = (parent: Root | Element) => {
            for (const node of parent.children) {
                if (node.type === 'text') {
                    leaves.push({ node, parent, start: text.length });
                    text += node.value;
                } else if (node.type === 'element' && node.tagName !== 'pre') {
                    if (node.tagName === 'br') text += '\n';
                    visit(node);
                }
            }
        };
        visit(tree);
        const range = spokenRange(text, highlight);
        if (!range) return;
        for (const { node, parent, start } of leaves) {
            const from = Math.max(0, range.start - start);
            const to = Math.min(node.value.length, range.end - start);
            if (from >= to) continue;
            const marked: Element = {
                type: 'element', tagName: 'mark', properties: { className: ['spoken-text'] },
                children: [{ type: 'text', value: node.value.slice(from, to) }],
            };
            parent.children.splice(parent.children.indexOf(node), 1,
                { type: 'text', value: node.value.slice(0, from) }, marked,
                { type: 'text', value: node.value.slice(to) });
        }
    };
}
