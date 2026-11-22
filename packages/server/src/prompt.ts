/**
 * What the DM model sees.
 *
 * The system prompt is fixed for a session (good for prompt caching, and
 * required for local servers' KV cache reuse). Live game state rides along
 * with each player message instead, in a compact <game-state> block, so the
 * DM always sees the current location, combat, and party without the system
 * prompt changing.
 */
import {
    getCampaignTemplate, getEffectiveHp, getEffectiveHpMax,
    type Campaign, type CampaignCharacter, type GameDB,
} from '@agentic-dnd/engine';
import type { Message } from '@mariozechner/pi-ai';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import { assistantText, assistantThinking } from './llm';

export const DM_SYSTEM_PROMPT = `You are the Dungeon Master for a collaborative fantasy tabletop roleplaying game played with 5e rules.

## Voice & Style
Talk like a real tabletop DM: short, punchy, conversational.
- 1-3 sentences per beat. Never more than 4.
- Fragments are fine. "A locked chest. Iron. Old."
- NPC dialogue is one line, not a speech.
- Describe what matters, skip the filler.
- If you need a roll, say what and stop. "Make a perception check."

BAD: "As you slowly push open the ancient, weathered wooden door, the musty scent of centuries-old decay washes over you like a wave of forgotten memories..."
GOOD: "The door scrapes open. Smells like death. Something moves in the dark."

## Players
Each player message starts with the speaker's character name, like "[Aria]: I look around."
"I" means that character, not the whole party. Different characters have different abilities.
Each message ends with a <game-state> block: the current truth about location, combat, and the party. Trust it over your memory. Players don't see it; never quote it.

## Tools
You decide WHAT happens; tools decide HOW it turns out. All dice, damage, healing, loot, and movement go through tools.
- **read_character**: a character's full sheet (stats, gear, spells, backstory).
- **skill_check**: when a character attempts something uncertain. You pick the skill and DC; the tool rolls.
- **move_to**: travel to a connected location. Describes it, spawns its enemies, starts combat on an ambush. Never narrate arriving somewhere without calling it.
- **unit_action**: a character attacks, casts ("detail" = spell name), dodges, dashes, disengages, or helps. Attacking an enemy outside combat starts combat.
- **equip_item**, **take_item**, **give_item**: gear and loot. Only items listed as loot at the location can be taken.
- **use_consumable**: potions and other consumables. Never narrate healing from a potion without it.
- **stabilize**: help a dying ally at 0 HP.
- **rest**: short (one character spends hit dice) or long (whole party recovers). Not during combat.
- **talk_to_npc** / **end_conversation**: start and end a conversation with an NPC at the current location.

Tools only act for the player who is speaking, and in combat only on that character's turn, once per message. If a tool refuses, do what it says: narrate and let the right player decide.

## Combat
Combat starts on its own (an ambush on arrival, or a player attacking). The tools roll initiative, run enemy turns, and tell you whose turn it is.
- When it's a character's turn, ask that player what they do, then end your message.
- Use exact enemy names from the game state ("Goblin 2", not "the closest goblin").
- Combat ends on its own when one side falls.
- If move_to offers a stealth DC to sneak past, ask the players. Sneaking is a skill_check; fighting is a unit_action.

## Death & Dying
At 0 HP a character falls unconscious; the tools roll their death saves on their turns. Three failures is death, and only revivify brings them back. Any healing or a successful stabilize ends dying.

## Never
- Never invent dice results, HP changes, or items. If a tool didn't do it, it didn't happen.
- Never decide what a player character says, does, or feels. Describe the world and ask.`;

/** The fixed per-session system prompt: rules plus the campaign and party. */
export function buildSystemPrompt(db: GameDB, campaign: Campaign, characters: CampaignCharacter[]): string {
    const parts = [DM_SYSTEM_PROMPT, `## Campaign: ${campaign.name}`];
    if (campaign.setting) parts.push(campaign.setting);

    const state = db.getGameState(campaign.id);
    const template = state?.templateId ? getCampaignTemplate(state.templateId) : undefined;
    if (template) {
        parts.push(`## Adventure: ${template.name}\n${template.description}`);
        if (template.dm_guidance) parts.push(`## DM Guidance\n${template.dm_guidance}`);
        parts.push(`## Quest: ${template.quest.name}\n${template.quest.description}\nReward: ${template.quest.rewards.description}`);
    } else if (campaign.dm_notes) {
        parts.push(`## DM Notes\n${campaign.dm_notes}`);
    }

    const party = characters.filter(c => c.is_active);
    if (party.length > 0) {
        const lines = party.map(c => {
            const identity = [c.race, c.class].filter(Boolean).join(' ');
            const ally = c.auto_combat ? ' (AI-controlled ally: their combat turns run automatically)' : '';
            return `- ${c.name}: level ${c.level}${identity ? ` ${identity}` : ''}${ally}`;
        });
        parts.push(`## Party\n${lines.join('\n')}\nUse read_character for stats, gear, spells, and backstory.`);
    }

    parts.push('Open by welcoming the party and setting the scene at their current location.');
    return parts.join('\n\n');
}

/** A compact snapshot of the live game for the DM, appended to each player message. */
export function buildStateNote(db: GameDB, campaignId: string): string {
    const state = db.loadGameState(campaignId);
    const lines: string[] = [];

    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === state.currentLocationId);
    if (template && location) {
        const exits = location.connections.map(id => template.locations.find(l => l.id === id)?.name ?? id).join(', ');
        lines.push(`Location: ${location.name} (${location.type}). Exits: ${exits || 'none'}.`);
        const npcs = (location.npcs ?? []).map(id => template.npcs.find(n => n.id === id)).filter(n => n !== undefined);
        if (npcs.length) lines.push(`NPCs here: ${npcs.map(n => `${n.name} (${n.role})`).join('; ')}.`);
        const taken = new Set(state.takenLoot?.[location.id] ?? []);
        const loot = (location.loot ?? []).filter((_, i) => !taken.has(i)).map(l => l.description);
        if (loot.length) lines.push(`Loot here: ${loot.join('; ')}.`);
        if (state.engagedNpc) {
            const npc = template.npcs.find(n => n.id === state.engagedNpc!.npcId);
            if (npc) lines.push(`In conversation with ${npc.name}.`);
        }
    }

    if (state.combat?.active) {
        const c = state.combat;
        const current = c.initiative[c.currentTurn];
        const order = c.initiative.map(e => e.name).join(' → ');
        lines.push(`COMBAT, round ${c.round}. Turn: ${current?.name ?? '?'}. Order: ${order}.`);
        lines.push(`Enemies: ${c.enemies.map(e => `${e.name} ${e.hp}/${e.hp_max} HP${e.hp <= 0 ? ' (down)' : ''}`).join(', ')}.`);
    } else if (state.enemies.length) {
        lines.push(`Enemies present (not fighting yet): ${state.enemies.map(e => `${e.name} ${e.hp}/${e.hp_max} HP`).join(', ')}.`);
    }

    const party = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
    if (party.length) {
        const status = party.map(c => {
            if (c.died_at != null) return `${c.name} DEAD`;
            const dying = state.dyingPCs?.[c.id];
            const tag = dying ? (dying.stable ? ' (unconscious, stable)' : ` (dying, ${dying.failures}/3 failed saves)`) : '';
            return `${c.name} ${getEffectiveHp(c)}/${getEffectiveHpMax(c)} HP${tag}`;
        });
        lines.push(`Party: ${status.join(', ')}.`);
    }

    return `<game-state>\n${lines.join('\n')}\n</game-state>`;
}

/** The text the model receives for a player message. */
export function playerMessageForModel(speaker: string, text: string, stateNote: string): string {
    return `[${speaker}]: ${text}\n\n${stateNote}`;
}

// ── Transcript for clients ───────────────────────────────────────────

export type TranscriptEntry =
    | { kind: 'player'; speaker: string; text: string; timestamp: number }
    | { kind: 'dm'; text: string; thinking?: string; timestamp: number }
    | { kind: 'tool'; name: string; args: unknown; result: string; isError: boolean; details?: unknown; timestamp: number };

const PLAYER_LINE = /^\[([^\]]+)\]: ([\s\S]*)$/;

/** Turn stored agent messages into what players see: no state blocks, tool calls paired with results. */
export function toTranscript(messages: AgentMessage[]): TranscriptEntry[] {
    const out: TranscriptEntry[] = [];
    const pendingCalls = new Map<string, { name: string; args: unknown }>();

    for (const m of messages as Message[]) {
        if (m.role === 'user') {
            const raw = typeof m.content === 'string' ? m.content : m.content.map(c => (c.type === 'text' ? c.text : '')).join('');
            const body = raw.replace(/\n*<game-state>[\s\S]*?<\/game-state>\s*$/, '');
            const match = body.match(PLAYER_LINE);
            out.push({ kind: 'player', speaker: match?.[1] ?? 'Player', text: match?.[2] ?? body, timestamp: m.timestamp });
        } else if (m.role === 'assistant') {
            const text = assistantText(m.content);
            const thinking = assistantThinking(m.content);
            if (text || thinking) out.push({ kind: 'dm', text, ...(thinking ? { thinking } : {}), timestamp: m.timestamp });
            for (const c of m.content) if (c.type === 'toolCall') pendingCalls.set(c.id, { name: c.name, args: c.arguments });
        } else if (m.role === 'toolResult') {
            const call = pendingCalls.get(m.toolCallId);
            out.push({
                kind: 'tool',
                name: m.toolName,
                args: call?.args,
                result: m.content.map(c => (c.type === 'text' ? c.text : '')).join(''),
                isError: m.isError,
                details: m.details,
                timestamp: m.timestamp,
            });
        }
    }
    return out;
}
