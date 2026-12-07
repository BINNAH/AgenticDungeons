/**
 * Automatic non-combat moment detector & art director: inspects finished
 * non-combat turns in the background and decides when something genuinely
 * funny, chaotic, dramatic, or visually iconic deserves an inline illustration.
 */
import { getCampaignTemplate, npcsAtLocation, type CampaignCharacter, type GameState } from '@agentic-dungeons/engine';
import { assistantText, completeWith, type LlmBinding } from '../llm';

export const NON_COMBAT_MOMENT_PROMPT = `You are the visual moment director for a collaborative fantasy tabletop RPG.
Your job is to decide whether what JUST happened in a non-combat turn is visually memorable enough to paint an inline storybook illustration for the players.

Say "illustrate": true ONLY for genuinely memorable moments:
- Hilarious, chaotic, absurd, or outrageous player antics & shenanigans (e.g. vandalizing or defiling a town landmark, absurd disguises, chaotic pranks, disastrous tavern stunts, ridiculous schemes).
- Dramatic natural 1 fumbles or glorious natural 20 triumphs with vivid physical/social consequences.
- Major story reveals, eerie magical phenomena, hidden doors opening, striking creatures, or unforgettable eccentric NPCs.
- High-tension confrontations, shocked crowds, or iconic emotional beats.

Say "illustrate": false for ordinary turns:
- Routine chatting, asking basic questions, casual shopping/browsing, checking gear, quiet planning, or plain transitions with no standout visual gag or reveal.
- Most routine turns should be false — reserve true for moments players will laugh at or remember!

When "illustrate": true, write the visual brief directly:
- "caption": short, punchy 3-7 word title (funny or dramatic to match the moment).
- "description": 2-4 concrete visual sentences (60-110 words) opening with explicit camera framing and focal prop/action (e.g. "Medium three-quarter shot centered on a mossy stone village well..."), describing ONLY what is physically visible right now (poses, expressions, action, props, lighting, environment).
  - Ground relative scale explicitly for non-humanoid or whimsical heroes (e.g. "human-sized", "waist-high stone well") so nobody balloons out of proportion, and spotlight the 1-3 central characters with at most 2-3 reacting bystanders rather than a huge mob.
  - For gross-out or chaotic humor, frame it as hilarious PG-13 fantasy slapstick (e.g. absurd perched posture, shocked gasping villagers, dropped buckets, comedic timing) — unmistakable and funny, never explicit or graphic.
  - Keep non-humanoid or whimsical hero appearances faithful; never include character names, proper place names, game numbers, or negative "do not" phrasing in "description".
- "characters": array of 1-3 exact names of the key PCs or known NPCs driving the moment (most central subject first, so their saved portraits are used cleanly without crowding the shot).
- "includeLocation": true if set in the current location's surroundings, false for an isolated close-up of a small object/clue.

Respond with ONLY valid JSON:
{"illustrate": false}
or
{"illustrate": true, "caption": "...", "description": "...", "characters": ["..."], "includeLocation": true}`;

export interface MomentTurnContext {
    speaker: string;
    playerText: string;
    dmText: string;
    toolNotes: string[];
    state: GameState;
    party: CampaignCharacter[];
}

export interface MomentDecision {
    caption: string;
    description: string;
    characters: string[];
    includeLocation: boolean;
}

const MAX_SNIPPET_CHARS = 700;

function trimText(raw: string, max: number): string {
    const clean = raw.replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export function buildMomentDirectorInput(ctx: MomentTurnContext): string {
    const template = ctx.state.templateId ? getCampaignTemplate(ctx.state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === ctx.state.currentLocationId);
    const lines: string[] = [];

    if (location) {
        lines.push(`Location: ${location.name} (${location.type}) — ${trimText(location.description, 260)}`);
    }

    const activeParty = ctx.party.filter(c => c.is_active && c.died_at == null);
    if (activeParty.length) {
        const cast = activeParty.map(c => {
            const look = trimText(c.appearance_expanded || c.appearance || [c.gender, c.race, c.class].filter(Boolean).join(' '), 140);
            return `- ${c.name}: ${look || 'adventurer'}`;
        });
        lines.push(`Party:\n${cast.join('\n')}`);
    }

    if (template && location) {
        const npcs = npcsAtLocation(ctx.state, template, location.id)
            .filter(r => r.state.status === 'alive')
            .map(r => `- ${r.npc.name}: ${trimText(r.npc.description, 120)}`);
        if (npcs.length) lines.push(`NPCs present:\n${npcs.join('\n')}`);
    }

    lines.push(`Player action:\n[${ctx.speaker}]: ${trimText(ctx.playerText, MAX_SNIPPET_CHARS)}`);
    if (ctx.toolNotes.length) {
        lines.push(`Resolved outcomes:\n${ctx.toolNotes.map(n => `- ${trimText(n, 200)}`).join('\n')}`);
    }
    lines.push(`DM narration:\n${trimText(ctx.dmText, MAX_SNIPPET_CHARS)}`);
    return lines.join('\n\n');
}

export function parseMomentDecision(raw: string): MomentDecision | null {
    const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const match = stripped.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
        const parsed = JSON.parse(match[0]) as Record<string, unknown>;
        if (parsed.illustrate !== true) return null;
        const caption = typeof parsed.caption === 'string' ? parsed.caption.trim() : '';
        const description = typeof parsed.description === 'string' ? parsed.description.trim() : '';
        if (!caption || !description) return null;
        const characters = Array.isArray(parsed.characters)
            ? parsed.characters.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map(c => c.trim())
            : [];
        const includeLocation = parsed.includeLocation !== false;
        return { caption, description, characters, includeLocation };
    } catch {
        return null;
    }
}

export async function evaluateNonCombatMoment(llm: LlmBinding, ctx: MomentTurnContext): Promise<MomentDecision | null> {
    const model = { ...llm.getModel(), reasoning: false };
    const result = await completeWith(
        llm,
        model,
        {
            systemPrompt: NON_COMBAT_MOMENT_PROMPT,
            messages: [{ role: 'user', content: buildMomentDirectorInput(ctx), timestamp: Date.now() }],
        },
        // Room for models that emit reasoning before the short JSON reply.
        { maxTokens: 2500 },
    );
    const text = assistantText(result.content).trim();
    if (!text) return null;
    return parseMomentDecision(text);
}
