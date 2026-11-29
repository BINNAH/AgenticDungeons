/**
 * Splits a DM message into alternating narration paragraphs and spoken NPC
 * dialogue blocks (`**Name:** "..."`), matching the server's NarrationChunker.
 *
 * Pure functions only (no React, no DOM), so they are easy to test.
 */

export type DmBlock =
    | { kind: 'narration'; text: string }
    | { kind: 'dialogue'; speaker: string; text: string };

const NARRATOR_NAMES = new Set(['dm', 'dungeon master', 'narrator', 'gm', 'game master']);
const DIALOGUE_LINE_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*([^*\n:!?]{1,48})(?::\*\*|\*\*:)|__([^_\n:!?]{1,48})(?::__|__:))[ \t]*(["“][\s\S]*)$/;

function validSpeaker(raw: string): string | null {
    const name = raw.trim();
    if (!name || name.length > 48 || name.split(/\s+/).length > 6) return null;
    if (NARRATOR_NAMES.has(name.toLowerCase())) return null;
    return name;
}

/** Parse one `**Name:** "..."` dialogue line, or null for normal narration. */
export function parseDialogueLine(line: string): { speaker: string; text: string } | null {
    const match = DIALOGUE_LINE_RE.exec(line);
    if (!match) return null;
    const speaker = validSpeaker(match[1] ?? match[2] ?? '');
    if (!speaker) return null;
    const text = match[3].trim();
    if (!text) return null;
    return { speaker, text };
}

/**
 * Split DM markdown into narration blocks and spoken NPC dialogue callouts.
 * Consecutive lines spoken by the same character merge into one callout.
 */
export function splitDialogueBlocks(raw: string): DmBlock[] {
    if (!raw.trim()) return [];
    const blocks: DmBlock[] = [];
    let narrationLines: string[] = [];
    let inCodeFence = false;

    const flushNarration = () => {
        const text = narrationLines.join('\n').trim();
        narrationLines = [];
        if (text) blocks.push({ kind: 'narration', text });
    };

    for (const line of raw.split('\n')) {
        if (/^[ \t]*```/.test(line)) {
            inCodeFence = !inCodeFence;
            narrationLines.push(line);
            continue;
        }
        if (inCodeFence) {
            narrationLines.push(line);
            continue;
        }
        const dialogue = parseDialogueLine(line);
        if (dialogue) {
            flushNarration();
            const prev = blocks.at(-1);
            if (prev?.kind === 'dialogue' && prev.speaker.toLowerCase() === dialogue.speaker.toLowerCase()) {
                prev.text = `${prev.text}\n\n${dialogue.text}`;
            } else {
                blocks.push({ kind: 'dialogue', speaker: dialogue.speaker, text: dialogue.text });
            }
            continue;
        }
        // Blank lines between two dialogue lines from the same speaker stay quiet
        // instead of creating an empty narration block that splits the callout.
        if (!line.trim() && narrationLines.length === 0 && blocks.at(-1)?.kind === 'dialogue') {
            continue;
        }
        narrationLines.push(line);
    }
    flushNarration();
    return blocks;
}

/**
 * Rebuild `**Speaker:** "..."` lines for one dialogue block so replaying a
 * single character card routes through the server's NarrationChunker with
 * that character's voice (and hits the audio cache).
 */
export function dialogueVoiceText(speaker: string, text: string): string {
    return text
        .split(/\n{2,}/)
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => `**${speaker}:** ${part}`)
        .join('\n');
}
