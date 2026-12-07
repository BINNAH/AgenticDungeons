/**
 * Splits a DM message into alternating narration paragraphs and spoken NPC
 * dialogue blocks (`**Name:** "..."`), matching the server's NarrationChunker.
 *
 * Pure functions only (no React, no DOM), so they are easy to test.
 */

export interface DialogueBeat {
    text: string;
    direction?: string;
    /** Optional explicit portrait expression parsed from `[mood]`, hidden from rendered text and TTS. */
    expression?: string;
}

export type DmBlock =
    | { kind: 'narration'; text: string }
    | { kind: 'dialogue'; speaker: string; beats: DialogueBeat[] };

const NARRATOR_NAMES = new Set(['dm', 'dungeon master', 'narrator', 'gm', 'game master']);
const SPEAKER_PREFIX_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*([^*\n:!?]{1,48})(:)?\*\*|__([^_\n:!?]{1,48})(:)?__)/;
const MOOD_TAG_RE = /^\[([a-zA-Z]{2,20})\]/;
const DIR_TAG_RE = /^(?:\*\(([^*\n()]{1,80})(\)\*|\):\*)|_\(([^_\n()]{1,80})(\)_|\):_))/;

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

/** Parse one `**Name:** "..."`, `**Name** *(tone)*: "..."`, or `**Name** [mood] *(tone)*: "..."` line, or null for normal narration. */
export function parseDialogueLine(line: string): { speaker: string; text: string; direction?: string; expression?: string } | null {
    const start = SPEAKER_PREFIX_RE.exec(line);
    if (!start) return null;
    const speaker = validSpeaker(start[1] ?? start[3] ?? '');
    if (!speaker) return null;

    let hasColon = Boolean(start[2] ?? start[4]);
    let direction: string | undefined;
    let expression: string | undefined;
    let rest = line.slice(start[0].length);

    while (true) {
        rest = rest.replace(/^[ \t]+/, '');
        if (!hasColon && rest[0] === ':') {
            hasColon = true;
            rest = rest.slice(1);
            continue;
        }
        if (!expression) {
            const mood = MOOD_TAG_RE.exec(rest);
            if (mood) {
                expression = mood[1].toLowerCase();
                rest = rest.slice(mood[0].length);
                continue;
            }
        }
        if (!direction) {
            const dir = DIR_TAG_RE.exec(rest);
            if (dir) {
                const closing = dir[2] ?? dir[4] ?? '';
                if (closing.startsWith('):')) {
                    if (hasColon) return null;
                    hasColon = true;
                }
                direction = validDirection(dir[1] ?? dir[3]) ?? undefined;
                rest = rest.slice(dir[0].length);
                continue;
            }
        }
        break;
    }

    if (!hasColon) return null;
    if (!rest.startsWith('"') && !rest.startsWith('“')) return null;
    const text = rest.trim();
    if (!text) return null;
    return {
        speaker,
        text,
        ...(direction ? { direction } : {}),
        ...(expression ? { expression } : {}),
    };
}

/**
 * Split DM markdown into narration blocks and spoken NPC dialogue callouts.
 * Consecutive lines spoken by the same character merge into one callout,
 * preserving each distinct stage direction as its own beat inside the card.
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
                const lastBeat = prev.beats.at(-1);
                if (lastBeat && lastBeat.direction === dialogue.direction && lastBeat.expression === dialogue.expression) {
                    lastBeat.text = `${lastBeat.text}\n\n${dialogue.text}`;
                } else {
                    prev.beats.push({
                        text: dialogue.text,
                        ...(dialogue.direction ? { direction: dialogue.direction } : {}),
                        ...(dialogue.expression ? { expression: dialogue.expression } : {}),
                    });
                }
            } else {
                blocks.push({
                    kind: 'dialogue',
                    speaker: dialogue.speaker,
                    beats: [{
                        text: dialogue.text,
                        ...(dialogue.direction ? { direction: dialogue.direction } : {}),
                        ...(dialogue.expression ? { expression: dialogue.expression } : {}),
                    }],
                });
            }
            continue;
        }
        // Blank lines between two dialogue lines from the same speaker stay quiet
        // instead of creating an empty narration block that splits the callout.
        if (!line.trim() && narrationLines.length === 0 && blocks.at(-1)?.kind === 'dialogue') {
            continue;
        }
        // A new narration acting cue starts a new visual beat as well as a voice beat.
        const cue = /^[ \t]*(?:\*\([^*\n()]+\)\*|_\([^_\n()]+\)_)/.exec(line)?.[0];
        if (cue) flushNarration();
        // Keep the aside above the prose with a Markdown hard break, including
        // saved messages where the model put both on the same line.
        const prose = cue ? line.slice(cue.length).trimStart() : '';
        narrationLines.push(cue && prose ? `${cue}  \n${prose}` : line);
    }
    flushNarration();
    return blocks;
}

/**
 * Rebuild `**Speaker:** "..."` (or `**Speaker** *(direction)*: "..."`) lines for
 * one dialogue block so replaying a single character card routes through the
 * server's NarrationChunker with that character's voice and per-beat directions
 * (and hits the audio cache).
 */
export function dialogueVoiceText(speaker: string, beats: DialogueBeat[]): string {
    return beats
        .flatMap(({ text, direction }) => {
            const prefix = direction ? `**${speaker}** *(${direction})*:` : `**${speaker}:**`;
            return text
                .split(/\n{2,}/)
                .map(part => part.trim())
                .filter(Boolean)
                .map(part => `${prefix} ${part}`);
        })
        .join('\n');
}
