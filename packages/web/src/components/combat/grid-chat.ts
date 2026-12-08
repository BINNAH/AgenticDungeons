/**
 * Diegetic floating chat helpers for Fullscreen 2D Tactical Combat.
 *
 * Extracts:
 * - Overhead speech bubbles keyed by combatant name (from player messages,
 *   spoken NPC lines parsed out of DM turns, and AI ally combat callouts).
 * - The latest ephemeral DM narration subtitle (stripping stage directions
 *   and markdown syntax so the top subtitle banner reads cleanly at a glance).
 *
 * Pure functions — zero DOM/React dependencies — so they are fast to test.
 */
import { splitDialogueBlocks } from '../../play/dialogue';
import type { Item } from '../../play/transcript';

export interface GridSpeechBubble {
    key: string;
    speaker: string;
    fighterName: string;
    side: 'pc' | 'ally' | 'npc';
    text: string;
    timestamp: number;
}

export interface DmSubtitleNotice {
    key: string;
    text: string;
    streaming: boolean;
    timestamp: number;
}

/** Match a speaker label ("Brin", "Brin the Smith", "Aria") to an on-grid fighter name. */
export function matchFighterName(speaker: string, fighterNames: readonly string[]): string | null {
    const q = speaker.trim().toLowerCase();
    if (!q) return null;
    for (const name of fighterNames) {
        if (name.toLowerCase() === q) return name;
    }
    for (const name of fighterNames) {
        const lower = name.toLowerCase();
        if (lower.startsWith(`${q} `) || q.startsWith(`${lower} `)) return name;
    }
    const qFirst = q.split(/\s+/)[0];
    if (qFirst.length >= 3) {
        const matches = fighterNames.filter(n => n.toLowerCase().split(/\s+/)[0] === qFirst);
        if (matches.length === 1) return matches[0];
    }
    return null;
}

/** Strip stage cues like `*(hushed, ominous)*` and light markdown for crisp subtitle display. */
export function cleanSubtitleText(raw: string): string {
    return raw
        .replace(/^\s*(?:\*\([^)\n]{1,80}\)\*|_\([^)\n]{1,80}\)_)\s*/gm, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\n{2,}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function truncateBubble(text: string, maxLen = 140): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Derive the latest DM narration subtitle and recent overhead speech bubbles
 * from the session transcript items (only considering items after `sinceIndex`,
 * e.g., once the current fullscreen grid combat opened, so old pre-combat lines
 * don't suddenly pop up as bubbles!).
 */
export function extractGridFloatingChat(
    items: readonly Item[],
    fighters: readonly { name: string; side: 'pc' | 'ally' | 'npc' }[],
    sinceIndex: number,
): {
    subtitle: DmSubtitleNotice | null;
    bubbles: GridSpeechBubble[];
} {
    const fighterNames = fighters.map(f => f.name);
    const sideOf = new Map(fighters.map(f => [f.name, f.side]));
    const start = Math.max(0, sinceIndex);

    let subtitle: DmSubtitleNotice | null = null;
    const latestByFighter = new Map<string, GridSpeechBubble>();

    for (let i = start; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'player') {
            const matched = matchFighterName(item.speaker, fighterNames);
            if (matched && item.text.trim()) {
                latestByFighter.set(matched, {
                    key: item.key,
                    speaker: item.speaker,
                    fighterName: matched,
                    side: sideOf.get(matched) ?? 'pc',
                    text: truncateBubble(item.text),
                    timestamp: item.timestamp,
                });
            }
        } else if (item.kind === 'dm') {
            const blocks = splitDialogueBlocks(item.text);
            const narrationParts: string[] = [];
            for (const block of blocks) {
                if (block.kind === 'narration') {
                    const cleaned = cleanSubtitleText(block.text);
                    if (cleaned) narrationParts.push(cleaned);
                } else {
                    const matched = matchFighterName(block.speaker, fighterNames);
                    const spoken = block.beats.map(b => b.text).join(' ').trim();
                    if (matched && spoken) {
                        latestByFighter.set(matched, {
                            key: `${item.key}-${matched}-${spoken.length}`,
                            speaker: block.speaker,
                            fighterName: matched,
                            side: sideOf.get(matched) ?? 'npc',
                            text: truncateBubble(spoken),
                            timestamp: item.timestamp,
                        });
                    } else if (spoken) {
                        // Speaker isn't a token on the grid: include their line in the top subtitle so it's never invisible!
                        narrationParts.push(`${block.speaker}: ${spoken}`);
                    }
                }
            }
            const combined = narrationParts.join(' ').trim();
            if (combined) {
                subtitle = {
                    key: item.key,
                    text: combined,
                    streaming: item.streaming,
                    timestamp: item.timestamp,
                };
            }
        } else if (item.kind === 'tool' && item.events.length) {
            for (const ev of item.events) {
                if (ev.type === 'ally_speech') {
                    const matched = matchFighterName(ev.name, fighterNames);
                    if (matched && ev.text.trim()) {
                        latestByFighter.set(matched, {
                            key: `${item.key}-ally-${matched}`,
                            speaker: ev.name,
                            fighterName: matched,
                            side: 'ally',
                            text: truncateBubble(`“${ev.text}”`),
                            timestamp: item.timestamp,
                        });
                    }
                }
            }
        }
    }

    return { subtitle, bubbles: [...latestByFighter.values()] };
}
