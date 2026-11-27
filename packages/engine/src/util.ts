/** Small shared helpers. */
import type { CampaignCharacter } from './types';

/**
 * Find a character by name: exact match, then prefix, then substring
 * (case-insensitive). An empty query matches nothing.
 */
export function findCharacter<T extends { name: string }>(characters: T[], query: string | undefined | null): T | null {
    const q = (query ?? '').toLowerCase().trim();
    if (!q) return null;
    return characters.find(c => c.name.toLowerCase() === q)
        || characters.find(c => c.name.toLowerCase().startsWith(q))
        || characters.find(c => c.name.toLowerCase().includes(q))
        || null;
}

/** Find a scene or combat enemy by exact or partial name. */
export function findByName<T extends { name: string }>(items: T[], query: string): T | null {
    const q = query.toLowerCase().trim();
    return items.find(e => e.name.toLowerCase() === q || e.name.toLowerCase().includes(q)) || null;
}

/** Whether two player names (CampaignCharacter.player) are the same person: case and spacing don't count. */
export function samePlayer(a: string, b: string): boolean {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function characterNames(characters: CampaignCharacter[]): string {
    return characters.map(c => c.name).join(', ');
}

/** Debug logging, enabled with AGENTIC_DUNGEONS_DEBUG=1. */
export function debug(...args: unknown[]): void {
    // stderr, never stdout: stdout carries the protocol when an MCP host runs over stdio.
    if (process.env.AGENTIC_DUNGEONS_DEBUG) console.error(...args);
}
