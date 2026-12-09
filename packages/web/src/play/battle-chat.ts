/**
 * Pure derivations for the fullscreen Cinema battle screen:
 * - spoiler-safe revealed transcript slice
 * - character-attached speech bubbles (players, AI allies, NPCs, OOC)
 * - current DM subtitle ribbon payload
 * - slim, image-free battle history entries (with All / Chat & DM / Rolls filters)
 *
 * Pure functions only (no React, no DOM), so they are easy to test.
 */
import type { ActiveSpeech } from '../audio/narration';
import { combatLogRows } from '../components/combat/combat-log';
import type { Side } from '../components/combat/battle';
import type { CombatEvent } from '../lib/types';
import type { TableChatMessage } from '../lib/table-chat-types';
import type { DmThinkingMode } from '../store/settings';
import { splitDialogueBlocks, type DmBlock } from './dialogue';
import { revealDmItems, type AllyReveal, type DmReveal } from './dm-reveal';
import { withTableChat } from './table-chat';
import { holdIndex, splitThink, type Item } from './transcript';

export interface BattleUnitBubble {
    key: string;
    fighter: string;
    speaker: string;
    kind: 'pc' | 'ally' | 'npc' | 'ooc';
    tag: string;
    text: string;
    timestamp: number;
    /** True while an active combat animation `ally_speech` beat owns this bubble. */
    liveBeat?: boolean;
}

export interface BattleDmRibbonData {
    key: string;
    text: string;
    streaming: boolean;
    thinking: boolean;
    holding: boolean;
    badge?: string;
    notice?: { tone: 'error' | 'info'; text: string };
    speech?: ActiveSpeech;
}

export type SlimHistoryFilter = 'all' | 'story' | 'rolls';

export interface SlimHistoryEntry {
    key: string;
    kind: 'round' | 'dm' | 'dialogue' | 'pc' | 'ally' | 'ooc' | 'roll' | 'notice';
    speaker?: string;
    text: string;
    direction?: string;
    pill?: string;
    roll?: string;
    tone?: 'damage' | 'heal' | 'crit' | 'muted' | 'error';
}

export interface BattleFighterRef {
    name: string;
    side: Side;
}

const STOP_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'at', 'by', 'to']);

function distinctiveWords(name: string): string[] {
    return name
        .toLowerCase()
        .split(/[^a-z0-9']+/)
        .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

/**
 * Match a transcript/dialogue speaker label (e.g. "Lyra", "Lyra & Bram",
 * "Goblin Boss", "Goblin") to a fighter currently on the battlefield.
 */
export function matchFighterName(speaker: string, fighters: readonly BattleFighterRef[]): BattleFighterRef | null {
    const raw = speaker.trim();
    if (!raw || !fighters.length) return null;
    const candidates = raw.includes(' & ') ? [raw, ...raw.split(' & ').map(s => s.trim()).filter(Boolean)] : [raw];

    for (const candidate of candidates) {
        const key = candidate.toLowerCase();
        const exact = fighters.find(f => f.name.toLowerCase() === key);
        if (exact) return exact;
    }

    for (const candidate of candidates) {
        const key = candidate.toLowerCase();
        const base = key.replace(/\s+\d+$/, '');
        if (base !== key) {
            const byBase = fighters.filter(f => f.name.toLowerCase().replace(/\s+\d+$/, '') === base);
            if (byBase.length === 1) return byBase[0];
        }
        const words = distinctiveWords(base);
        if (words.length > 0) {
            const matched = fighters.filter(f => {
                const fWords = new Set(distinctiveWords(f.name));
                return words.every(w => fWords.has(w));
            });
            if (matched.length === 1) return matched[0];
        }
    }
    return null;
}

/** Same spoiler-safe revealed transcript slice used by the story view. */
export function revealedBattleItems(
    items: readonly Item[],
    tableChat: readonly TableChatMessage[],
    dmReveal: DmReveal | null,
    allyReveal: readonly AllyReveal[],
    animating: readonly string[],
    dmThinking: DmThinkingMode,
): { revealedGame: Item[]; revealed: Item[]; holdAt: number } {
    const list = items as Item[];
    const holdAt = holdIndex(list, animating);
    const slice = revealDmItems(holdAt === -1 ? list : list.slice(0, holdAt + 1), dmReveal, animating, allyReveal);
    const revealedGame = dmThinking !== 'hidden'
        ? slice
        : slice.filter(item => item.kind !== 'dm' || splitThink(item.text).text.trim().length > 0);
    const revealed = withTableChat(revealedGame, tableChat as TableChatMessage[]);
    return { revealedGame, revealed, holdAt };
}

function stripOuterQuotes(text: string): string {
    const trimmed = text.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('“') && trimmed.endsWith('”'))) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

function cleanBubbleText(text: string): string {
    return stripOuterQuotes(text).replace(/\s+/g, ' ').trim();
}

/**
 * Find the latest speech bubble per fighter from the revealed transcript:
 * - Player messages attach to the speaker's PC token
 * - OOC table chat attaches to the speaker's PC token with an OOC tag
 * - Spoken NPC/Ally dialogue inside DM messages (`**Name:** "..."`) attaches to matching tokens
 * - Active `ally_speech` combat beat overrides its fighter with a live beat bubble
 */
export function extractBattleBubbles(
    revealed: readonly Item[],
    fighters: readonly BattleFighterRef[],
    isMine: (name: string) => boolean,
    activeAllySpeech?: Extract<CombatEvent, { type: 'ally_speech' }> | null,
): Map<string, BattleUnitBubble> {
    const map = new Map<string, BattleUnitBubble>();
    if (!fighters.length) return map;

    const put = (bubble: BattleUnitBubble) => {
        map.set(bubble.fighter.toLowerCase(), bubble);
    };

    // Only scan recent tail so huge sessions stay instant.
    const recent = revealed.length > 40 ? revealed.slice(-40) : revealed;
    for (const item of recent) {
        if (item.kind === 'player') {
            const fighter = matchFighterName(item.speaker, fighters);
            const text = cleanBubbleText(item.text);
            if (!fighter || !text) continue;
            const kind = fighter.side === 'ally' ? 'ally' : fighter.side === 'npc' ? 'npc' : 'pc';
            const tag = kind === 'ally' ? 'AI ally' : isMine(fighter.name) ? 'YOU' : fighter.name;
            put({
                key: item.key,
                fighter: fighter.name,
                speaker: item.speaker,
                kind,
                tag,
                text,
                timestamp: item.timestamp,
            });
        } else if (item.kind === 'table_chat') {
            const fighter = matchFighterName(item.speaker, fighters);
            const text = cleanBubbleText(item.text);
            if (!fighter || !text) continue;
            put({
                key: item.key,
                fighter: fighter.name,
                speaker: item.speaker,
                kind: 'ooc',
                tag: isMine(fighter.name) ? 'YOU · OOC' : `${fighter.name} · OOC`,
                text,
                timestamp: item.timestamp,
            });
        } else if (item.kind === 'dm') {
            const visible = splitThink(item.text).text;
            if (!visible.trim()) continue;
            const blocks = splitDialogueBlocks(visible);
            blocks.forEach((block, blockIndex) => {
                if (block.kind !== 'dialogue') return;
                const fighter = matchFighterName(block.speaker, fighters);
                if (!fighter) return;
                const joined = cleanBubbleText(block.beats.map(b => stripOuterQuotes(b.text)).join(' '));
                if (!joined) return;
                const kind = fighter.side === 'npc' ? 'npc' : fighter.side === 'ally' ? 'ally' : 'pc';
                const tag = kind === 'npc' ? fighter.name : kind === 'ally' ? 'AI ally' : isMine(fighter.name) ? 'YOU' : fighter.name;
                put({
                    key: `${item.key}:d${blockIndex}`,
                    fighter: fighter.name,
                    speaker: block.speaker,
                    kind,
                    tag,
                    text: joined,
                    timestamp: item.timestamp,
                });
            });
        }
    }

    if (activeAllySpeech) {
        const fighter = matchFighterName(activeAllySpeech.name, fighters);
        const targetName = fighter?.name ?? activeAllySpeech.name;
        const text = cleanBubbleText(activeAllySpeech.text);
        if (text) {
            put({
                key: `ally-beat:${targetName}:${text}`,
                fighter: targetName,
                speaker: activeAllySpeech.name,
                kind: 'ally',
                tag: 'AI ally',
                text,
                timestamp: Date.now(),
                liveBeat: true,
            });
        }
    }

    return map;
}

/** Rebuild clean DM ribbon text from blocks, omitting on-board dialogue when narration already exists. */
function ribbonTextFromBlocks(blocks: readonly DmBlock[], fighters: readonly BattleFighterRef[]): string {
    const narration = blocks
        .filter((b): b is Extract<DmBlock, { kind: 'narration' }> => b.kind === 'narration')
        .map(b => b.text.trim())
        .filter(Boolean);
    const offBoardDialogue = blocks
        .filter((b): b is Extract<DmBlock, { kind: 'dialogue' }> => b.kind === 'dialogue' && !matchFighterName(b.speaker, fighters))
        .map(b => `**${b.speaker}:** ${b.beats.map(beat => beat.text.trim()).join(' ')}`);

    const combined = [...narration, ...offBoardDialogue];
    if (combined.length > 0) return combined.join('\n\n');

    // If the entire DM message was spoken dialogue by an on-board fighter, still show a concise line so the ribbon never goes blank.
    return blocks
        .map(b => b.kind === 'narration'
            ? b.text.trim()
            : `**${b.speaker}:** ${b.beats.map(beat => beat.text.trim()).join(' ')}`)
        .filter(Boolean)
        .join('\n\n');
}

/** Derive the latest DM Subtitle Ribbon state from the revealed transcript. */
export function latestBattleDm(options: {
    revealedGame: readonly Item[];
    fighters: readonly BattleFighterRef[];
    busy: boolean;
    dmReveal: DmReveal | null;
    narrationKey: string | null;
    narrationSpeech: ActiveSpeech | null;
    hasPlayerRoll: boolean;
    holdAt: number;
    totalItems: number;
    round?: number;
    turnName?: string;
    isMyTurn?: boolean;
}): BattleDmRibbonData | null {
    const { revealedGame, fighters, busy, dmReveal, narrationKey, narrationSpeech, hasPlayerRoll, holdAt, totalItems, round, turnName, isMyTurn } = options;

    const lastItem = revealedGame.at(-1);
    const streaming = lastItem?.kind === 'dm' && lastItem.streaming;
    const thinking = busy && !dmReveal && !hasPlayerRoll && !streaming && holdAt === -1;
    const holding = holdAt !== -1 && holdAt < totalItems - 1;

    // Check if an error notice is the newest item so it's never hidden from the player.
    const latestNotice = lastItem?.kind === 'notice' ? lastItem : null;

    // Find the latest DM message with visible text.
    let latestDm: Extract<Item, { kind: 'dm' }> | null = null;
    for (let i = revealedGame.length - 1; i >= 0; i--) {
        const it = revealedGame[i];
        if (it.kind === 'dm') {
            const visible = splitThink(it.text).text.trim();
            if (visible) {
                latestDm = it;
                break;
            }
        }
    }

    const badgeParts: string[] = [];
    if (round && round > 0) badgeParts.push(`Round ${round}`);
    if (isMyTurn) badgeParts.push('Your turn');
    else if (turnName) badgeParts.push(`${turnName}'s turn`);
    const defaultBadge = badgeParts.join(' · ') || undefined;

    if (!latestDm && !thinking && !holding && !latestNotice) return null;

    const visible = latestDm ? splitThink(latestDm.text).text : '';
    const blocks = visible ? splitDialogueBlocks(visible) : [];
    const text = blocks.length ? ribbonTextFromBlocks(blocks, fighters) : visible.trim();

    const speech = latestDm
        ? (dmReveal?.key === latestDm.key ? (dmReveal.speech ?? undefined)
            : narrationKey === latestDm.key ? (narrationSpeech ?? undefined)
                : undefined)
        : undefined;

    return {
        key: latestDm?.key ?? latestNotice?.key ?? 'dm-status',
        text,
        streaming: Boolean(latestDm?.streaming),
        thinking,
        holding,
        badge: streaming ? 'Writing…' : thinking ? 'Thinking…' : holding ? 'Resolving dice…' : defaultBadge,
        notice: latestNotice ? { tone: latestNotice.tone, text: latestNotice.text } : undefined,
        speech,
    };
}

/** Compact summary for a non-combat roll tool in the slim history drawer. */
function summarizeStandaloneRoll(item: Extract<Item, { kind: 'tool' }>): SlimHistoryEntry | null {
    if (!item.result) return null;
    if (item.name !== 'skill_check' && item.name !== 'saving_throw' && item.name !== 'roll_dice') return null;
    const firstLine = item.result.split('\n').map(l => l.trim()).find(Boolean);
    if (!firstLine) return null;
    const lower = firstLine.toLowerCase();
    const tone: SlimHistoryEntry['tone'] = lower.includes('success') || lower.includes('passed') || lower.includes('saved')
        ? 'heal'
        : lower.includes('fail')
            ? 'damage'
            : 'muted';
    const label = item.name === 'skill_check' ? 'Skill check' : item.name === 'saving_throw' ? 'Saving throw' : 'Dice roll';
    return {
        key: `${item.key}:roll`,
        kind: 'roll',
        speaker: label,
        text: firstLine,
        tone,
    };
}

/**
 * Build the slimmed-down, image-free battle history entries from the revealed
 * transcript. Strictly omits portraits, scene artwork, location pictures, and
 * story-tile imagery so players can skim recent turns cleanly.
 */
export function buildSlimHistory(
    revealed: readonly Item[],
    sideOf: (name: string) => Side,
    limit = 120,
): SlimHistoryEntry[] {
    const entries: SlimHistoryEntry[] = [];
    const slice = revealed.length > limit ? revealed.slice(-limit) : revealed;

    for (const item of slice) {
        switch (item.kind) {
            case 'player': {
                const text = item.text.trim();
                if (!text) break;
                const side = sideOf(item.speaker.split(' & ')[0] ?? item.speaker);
                entries.push({
                    key: item.key,
                    kind: side === 'ally' ? 'ally' : 'pc',
                    speaker: item.speaker,
                    text,
                });
                break;
            }
            case 'table_chat': {
                const text = item.text.trim();
                if (!text) break;
                entries.push({
                    key: item.key,
                    kind: 'ooc',
                    speaker: `${item.speaker} · OOC`,
                    text,
                });
                break;
            }
            case 'dm': {
                const visible = splitThink(item.text).text.trim();
                if (!visible) break;
                const blocks = splitDialogueBlocks(visible);
                blocks.forEach((block, idx) => {
                    if (block.kind === 'narration') {
                        entries.push({
                            key: `${item.key}:n${idx}`,
                            kind: 'dm',
                            speaker: 'DM',
                            text: block.text,
                        });
                    } else {
                        const joined = block.beats.map(b => b.text.trim()).join(' ');
                        const direction = block.beats.find(b => b.direction)?.direction;
                        entries.push({
                            key: `${item.key}:d${idx}`,
                            kind: 'dialogue',
                            speaker: block.speaker,
                            text: joined,
                            ...(direction ? { direction } : {}),
                        });
                    }
                });
                break;
            }
            case 'tool': {
                if (item.events.length > 0) {
                    const rows = combatLogRows(item.events);
                    for (const row of rows) {
                        if (row.kind === 'round') {
                            entries.push({
                                key: `${item.key}:r${row.key}`,
                                kind: 'round',
                                text: row.action,
                            });
                        } else if (row.kind === 'note' && row.actor && row.action.startsWith('says "')) {
                            entries.push({
                                key: `${item.key}:a${row.key}`,
                                kind: 'ally',
                                speaker: row.actor,
                                text: stripOuterQuotes(row.action.slice('says '.length)),
                            });
                        } else {
                            const summary = [row.actor, row.action, row.target].filter(Boolean).join(' ');
                            entries.push({
                                key: `${item.key}:e${row.key}`,
                                kind: 'roll',
                                speaker: row.actor ?? 'Combat',
                                text: summary || row.action,
                                pill: row.result,
                                roll: row.roll,
                                tone: row.tone ?? 'muted',
                            });
                        }
                    }
                } else {
                    const standalone = summarizeStandaloneRoll(item);
                    if (standalone) entries.push(standalone);
                }
                break;
            }
            case 'notice': {
                entries.push({
                    key: item.key,
                    kind: 'notice',
                    speaker: item.tone === 'error' ? 'Error' : 'Notice',
                    text: item.text,
                    tone: item.tone === 'error' ? 'error' : 'muted',
                });
                break;
            }
        }
    }

    return entries;
}

/** Filter slim history entries and drop empty round headers. */
export function filterSlimHistory(entries: readonly SlimHistoryEntry[], filter: SlimHistoryFilter): SlimHistoryEntry[] {
    if (filter === 'all') return [...entries];
    const matches = (e: SlimHistoryEntry) => {
        if (filter === 'story') return e.kind === 'dm' || e.kind === 'dialogue' || e.kind === 'pc' || e.kind === 'ally' || e.kind === 'ooc' || e.kind === 'notice';
        return e.kind === 'roll';
    };
    const filtered: SlimHistoryEntry[] = [];
    let pendingRound: SlimHistoryEntry | null = null;
    for (const entry of entries) {
        if (entry.kind === 'round') {
            pendingRound = entry;
            continue;
        }
        if (matches(entry)) {
            if (pendingRound) {
                filtered.push(pendingRound);
                pendingRound = null;
            }
            filtered.push(entry);
        }
    }
    return filtered;
}
