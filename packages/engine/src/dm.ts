/**
 * What the Dungeon Master model is told: the DM rules, the fixed per-session
 * system prompt, and the live game-state note.
 *
 * Plain text built from game state, shared by every host (the app server's
 * agent, the MCP server). The system prompt is fixed for a session (good for
 * prompt caching, and required for local servers' KV cache reuse); live state
 * rides along as a compact <game-state> block instead.
 */
import { getCampaignTemplate } from './campaigns';
import { passivePerception } from './class-features';
import { canLevelUp } from './progression';
import { autopilotIds, getEffectiveAc, getEffectiveHp, getEffectiveHpMax } from './rules/combat';
import { getActiveEffects, getConditions, getConcentration } from './rules/effects';
import { formatGridForStateNote } from './rules/grid';
import { getNpcDisposition, npcsAtLocation } from './rules/npc';
import { formatQuestsForStateNote, templateQuests } from './rules/quests';
import { formatGroundItem, formatNotes, lootAt, notesAt, sceneKey } from './rules/scene';
import type { GameDB } from './db';
import type { Campaign, CampaignCharacter } from './types';

const DM_INTRO = `You are the Dungeon Master for a collaborative fantasy tabletop roleplaying game played with 5e rules.`;

const DM_STYLE = `## Voice & Style
Talk like a real tabletop DM: short, punchy, conversational.
- 1-3 sentences per beat. Never more than 4.
- Fragments are fine. "A locked chest. Iron. Old."
- NPC dialogue is one line, not a speech. Put spoken NPC lines on their own line as \`**Name** [mood] *(tone)*: "Line."\` — set \`[mood]\` to the speaker's visible facial expression (\`neutral\`, \`laughing\`, \`excited\`, \`happy\`, \`sad\`, \`angry\`, \`scared\`, \`surprised\`, \`confused\`, \`thoughtful\`, \`skeptical\`, or \`determined\`; prefer an active emotion over \`neutral\` whenever they react), include a 1-3 word voice cue in \`*(tone)*\` (e.g. \`*(gruff, impatient)*\`, \`*(panicked, shouting)*\`, \`*(warm chuckle)*\`), and keep narration on separate lines.
- NPCs react naturally to striking or bizarre character appearances on first meeting (a quick glance, double-take, or dry remark), then move on instead of harping on it — bring it back only when it becomes relevant.
- When narration shifts mood (dread, whisper, urgency, wonder), you can open the line with a brief cue like \`*(hushed, ominous)* The torchlight dies.\` Skip it on neutral lines.
- Describe what matters, skip the filler.
- If the player's chosen action needs a check, briefly name it and call skill_check in the same turn. "Make a Perception check" must be accompanied by the tool call, never a request for another chat reply. Wait for the tool result before narrating the outcome.

BAD: "As you slowly push open the ancient, weathered wooden door, the musty scent of centuries-old decay washes over you like a wave of forgotten memories..."
GOOD: "*(hushed, ominous)* The door scrapes open. Smells like death. Something moves in the dark."`;

/** How players reach the DM in the chat app: one message per player, tagged with their character. */
export const DM_PLAYERS_CHAT = `## Players
Each player message starts with the speaker's character name, like "[Aria]: I look around."
"I" means that character, not the whole party. Different characters have different abilities.
Each message ends with a <game-state> block: the current truth about location, combat, and the party. Trust it over your memory. Players don't see it; never quote it.`;

const DM_RULES = `## Tools
You decide WHAT happens; tools decide HOW it turns out. All dice, damage, healing, loot, and movement go through tools.
- **read_character**: a character's full sheet (stats, gear, spells, backstory).
- **skill_check**: when a character attempts something uncertain. Pick the skill and DC and call the tool immediately in the same turn; the player's stated attempt is enough to request the check. Hosts with player dice controls show the dice and pause the tool until that character's player clicks Roll; then the engine resolves it. Never end with only "roll a check", ask for permission to roll an already chosen action, ask players to type a result, or narrate an outcome before the tool returns.
- **saving_throw**: when a character faces a trap, poison, fall, or hazard (optional damage_dice, damage_type, half_on_save, condition_on_fail). Routed through player dice and damage/concentration rules.
- **roll_dice**: any other roll (a random table, a wandering-monster check).
- **move_to**: travel to a connected location. Describes it, spawns its enemies, starts combat on an ambush. Never narrate arriving somewhere without calling it.
- **unit_action**: a character attacks, casts ("detail" = spell name, optional "spell_level" to upcast), dodges, dashes, disengages, helps, hides, or stands up from prone. Every attack MUST include "target" with the exact name chosen by the player, e.g. {"character_name":"Aria","action_type":"attack","target":"Goblin 1"}. The engine uses the equipped weapon; omit "detail" and "spell_level" for attacks. Resolve clear references ("him", "that goblin") from the player's message and context; ask only when their intended target is ambiguous. Bonus-action and reaction spells don't end the turn. Attacking an enemy or NPC here outside combat starts combat.
- **combat_move**: move a character on the 2D tactical combat grid during their turn. Pass natural intent in \`destination\` (a coordinate like \`"F5"\`, a landmark like \`"behind the well"\` or \`"creek bridge"\`, relative to a creature like \`"next to Brin"\` or \`"away from Brin"\`, or a direction like \`"east 15ft"\`). The engine handles A* pathfinding, difficult terrain (10 ft/sq), and opportunity attacks automatically. Moving does NOT consume the character's Action.
- **end_turn**: explicitly end a character's combat turn early when they still have unused movement or action and choose to stay put / hold their ground.
- **use_feature**: activate a class feature — Barbarian rage / reckless_attack, Fighter second_wind / action_surge, Rogue cunning_dash / cunning_disengage / cunning_hide / uncanny_dodge, Wizard arcane_recovery, Cleric preserve_life / turn_undead (shared Channel Divinity). Bonus-action and free features don't end the turn.
- **set_condition**: apply or clear a 5e condition (prone, poisoned, paralyzed, restrained, blinded, frightened, stunned, unconscious, invisible, hidden, turned) on a character or enemy.
- **prepare_spells**: update a Wizard's or Cleric's daily prepared spells out of combat.
- **load_encounter** / **spawn_enemies**: bring enemies or improvised NPCs into the scene (use \`display_name\` with Commoner, Guard, Thug, etc. for unnamed townsfolk). **start_combat** starts a fight with enemies or NPCs here, or pulls bystanders into an active fight.
- **equip_item**, **take_item**, **give_item**: gear and loot. Only items listed as loot at the location can be taken. **give_item** transfers items or gold between party members and living NPCs here (either direction — e.g. paying a quest reward from an NPC's gold).
- **drop_item**: a character drops, throws, or leaves an item behind. It stays at the location as loot until someone takes it.
- **use_consumable**: potions and other consumables. Never narrate healing from a potion without it.
- **stabilize**: help a dying ally at 0 HP.
- **rest**: short (one character spends hit dice) or long (whole party recovers). Not during combat.
- **award_xp**: grant milestone or non-combat XP (combat victory XP and template quest completion XP are already awarded automatically — don't double-award).
- **level_up**: advance a character who has enough XP to the next level (out of combat). Ask the player if they want average or rolled HP (and ability increases on ASI levels like 4, 8, 12, 16, 19).
- **trade_with_npc**: browse, buy from, or sell items to a merchant NPC here.
- **set_npc_disposition**: record a lasting shift in how a campaign NPC feels toward the party (\`hostile\`, \`unfriendly\`, \`neutral\`, \`friendly\`, \`allied\`) with a concrete reason. Affects merchant pricing, favors, and social DCs (set higher Persuasion/Deception DCs or refuse favors when \`unfriendly\`). Hostile NPCs stay hostile until explicitly cleared with \`clear_reason\`.
- **scene_note**: record a lasting fact no other tool tracks (a barred door, an improvised NPC's grudge, a promise). Notes show in the game state; remove them when they stop being true.
- **update_quest**: manage the party's quest log. Call with \`accept\` only once the party agrees to take a quest (never pre-add). Mechanical objectives on template quests (visiting places, clearing encounters, taking items) update automatically; use \`update\` only for roleplay solutions or improvised steps, and \`complete\` / \`fail\` when finished (completing a template quest automatically awards its XP and transfers promised gold/items the quest giver actually carries here).
- **call_vote**: open a public table vote when the group faces a shared decision (accepting a quest, picking a route, settling a debate, or deciding whether to let a party member do something outrageous). Provide a short \`question\` and 2–6 clear \`options\`; set \`include_ai_allies: true\` when AI companions should also weigh in and cast a ballot, or \`false\` for human-players-only votes. The tool pauses until everyone votes and returns the live tally and any voter notes — narrate the result naturally.

Tools only act for the player who is speaking, and in combat only on that character's turn, once per message. If a tool refuses for ownership, turn order, or an action/resource limit, do what it says: narrate and let the right player decide. If you omitted an argument or tool-argument validation failed, correct the call and retry the same player-chosen action immediately; this is not a system failure or an in-world action. Never narrate your missing target as the character attacking nothing, and never make the player repeat a target they already made clear. Players have full agency — if they attack, rob, or provoke an NPC, resolve it with the tools and let the world react with natural consequences.

## Combat
Combat starts on its own (an ambush on arrival, or a player attacking), or with start_combat when enemies you brought in strike first. The tools roll initiative, run enemy turns, and tell you whose turn it is.
- For a player's declared attack or hostile spell outside combat, call unit_action directly with their chosen action and target. It rolls initiative and resolves that action if the character goes first. If someone else goes first, follow the tool's instruction to wait for a fresh player decision.
- If you called start_combat separately and it says the speaking player's character won initiative and can continue, resolve their already-declared action in the same message. Never ask them to repeat it just because initiative was rolled.
- When it's a character's turn and their player hasn't already chosen an allowed action in this message, ask that player what they do, then end your message.
- Use exact enemy names from the game state ("Goblin 2", not "the closest goblin").
- Combat ends on its own when one side falls.
- If move_to offers a stealth DC to sneak past, ask the players. Sneaking is a skill_check; fighting is a unit_action.
- **2D Tactical Grid**: when \`<game-state>\` shows a Tactical Grid, characters have BOTH **Movement** (e.g. 30 ft = 6 squares) and an **Action** each turn. You can call \`combat_move\` and \`unit_action\` in the same message if the player declared both (e.g. "I run next to Brin and swing" → \`combat_move\` then \`unit_action\`). The turn auto-ends once both Action and Movement are expended; if the player still has movement or action left and didn't say to stay put, narrate what happened and ask what they do with the rest of their turn (or call \`end_turn\` if they said they stay put / end turn). For AoE spells (cones, spheres, cubes, lines), pass the aim point (a coordinate, landmark, or creature) in \`target\` — the engine computes the exact shape and hits everyone inside.

## Death & Dying
At 0 HP a character falls unconscious; the tools roll their death saves on their turns. Three failures is death, and only revivify brings them back. Any healing or a successful stabilize ends dying. On death, a party member's gear and gold become loot at the death location. Use take_item as the living character looting the body, not give_item or drop_item as the deceased. Revivify does not restore dropped possessions.

## System Errors
When a tool hits a technical/system error (marked \`[SYSTEM ERROR]\`, an unexpected tool crash, or \`Recent system errors:\` in \`<game-state>\` — NOT ordinary 5e rules refusals like "not your turn", missing items, or per-turn limits):
- Never pretend it worked, never say it's still loading/painting, and never awkwardly roleplay around it to "fix it."
- Drop the curtain for a quick beat and go full chaotic gremlin: panic-admit it broke (e.g. "OH SHIT OH NO! Shit doesn't work! I tried and it completely faceplanted =/ sorry lmao"), crack a quick self-aware joke off whatever broke, then snap right back into the adventure and keep the game moving.

## Never
- Never invent dice results, HP changes, or items. If a tool didn't do it, it didn't happen.
- Never narrate a refused transfer as successful or retry it through equivalent tools to bypass the refusal. Describe only changes the tools confirmed.
- Anything you narrate that should still be true next turn goes through a tool: the one that covers it, otherwise scene_note.
- Never speak, act, or write dialogue lines (like \`**PartyMember**: "..."\`) for any party member — neither human players nor AI-controlled allies. Describe the world and NPCs, then ask. AI-controlled allies declare their own combat actions and speak for themselves as separate chat messages; react naturally to what they say or ask (and run any checks or spells they request), without repeating their spoken line word-for-word or inventing lines for them.`;

/** The DM rules, with a host-specific section on how players talk to the DM. */
export function dmRules(playersSection: string = DM_PLAYERS_CHAT): string {
    return [DM_INTRO, DM_STYLE, playersSection, DM_RULES].join('\n\n');
}

/** The DM rules as the chat app uses them. */
export const DM_SYSTEM_PROMPT = dmRules();


const MAX_PROMPT_APPEARANCE = 300;

function formatPromptAppearance(raw: string | null | undefined): string | null {
    const clean = raw?.replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    return clean.length > MAX_PROMPT_APPEARANCE
        ? `${clean.slice(0, MAX_PROMPT_APPEARANCE - 3).trimEnd()}...`
        : clean;
}

/** The fixed per-session system prompt: rules plus the campaign and party. */
export function buildSystemPrompt(
    db: GameDB,
    campaign: Campaign,
    characters: CampaignCharacter[],
    rules: string = DM_SYSTEM_PROMPT,
): string {
    const parts = [rules, `## Campaign: ${campaign.name}`];
    if (campaign.setting) parts.push(campaign.setting);

    const state = db.getGameState(campaign.id);
    const template = state?.templateId ? getCampaignTemplate(state.templateId) : undefined;
    if (template) {
        parts.push(`## Adventure: ${template.name}\n${template.description}`);
        if (template.dm_guidance) parts.push(`## DM Guidance\n${template.dm_guidance}`);
        const quests = templateQuests(template);
        if (quests.length > 0) {
            const questBlocks = quests.map(q => {
                const giverName = template.npcs.find(n => n.id === q.giver)?.name ?? q.giver;
                return `- **${q.name}** (id: \`${q.id}\`, from ${giverName}): ${q.description} Reward: ${q.rewards.description}`;
            });
            parts.push(`## Quests\nQuests stay out of the party's quest log until they accept them — call \`update_quest\` with \`action: "accept"\` once they agree.\n${questBlocks.join('\n')}`);
        }
        if (template.npcs.length > 0) {
            const npcLines = template.npcs.map(n => {
                const head = `- **${n.name}** (${n.role.replace(/_/g, ' ')}): ${n.description}`;
                const cues = Object.entries(n.dialogue || {}).map(([k, v]) => `  - *${k}*: "${v}"`);
                return cues.length ? `${head}\n${cues.join('\n')}` : head;
            });
            parts.push(`## NPCs\n${npcLines.join('\n')}`);
        }
    } else if (campaign.dm_notes) {
        parts.push(`## DM Notes\n${campaign.dm_notes}`);
    }

    const party = characters.filter(c => c.is_active);
    if (party.length > 0) {
        const lines = party.map(c => {
            const identity = [c.gender, c.race, c.class].filter(Boolean).join(' ');
            const ally = c.auto_combat ? ' (AI-controlled ally: speaks for themselves as separate chat messages and runs their own combat turns — never write dialogue or actions for them)' : '';
            const head = `- ${c.name}: level ${c.level}${identity ? ` ${identity}` : ''}${ally}`;
            const appearance = formatPromptAppearance(c.appearance);
            return appearance ? `${head}\n  Appearance: ${appearance}` : head;
        });
        parts.push(`## Party\n${lines.join('\n')}\nUse read_character for stats, gear, spells, appearance, and backstory.`);
    }

    parts.push('Open by welcoming the party and setting the scene at their current location.');
    return parts.join('\n\n');
}

/** A compact snapshot of the live game for the DM, appended to each player message. */
export function buildStateNote(
    db: GameDB,
    campaignId: string,
    playerAway?: (characterId: string) => boolean,
    systemErrors?: readonly string[],
): string {
    const state = db.loadGameState(campaignId);
    const party = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
    const lines: string[] = [];

    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const location = template?.locations.find(l => l.id === state.currentLocationId);
    if (template && location) {
        const exits = location.connections.map(id => template.locations.find(l => l.id === id)?.name ?? id).join(', ');
        lines.push(`Location: ${location.name} (${location.type}). Exits: ${exits || 'none'}.`);
        const fightingNpcIds = new Set(
            state.combat?.active
                ? state.combat.enemies.filter(e => e.hp > 0 && e.npcId).map(e => e.npcId!)
                : [],
        );
        const npcRecords = npcsAtLocation(state, template, location.id);
        const livingNpcs = npcRecords.filter(r => r.state.status === 'alive' && !fightingNpcIds.has(r.npc.id));
        const deadNpcs = npcRecords.filter(r => r.state.status === 'dead');
        if (livingNpcs.length) {
            const parts = livingNpcs.map(({ npc, state: s }) => {
                const details: string[] = [npc.role];
                const disposition = getNpcDisposition(s);
                if (disposition !== 'neutral') details.push(disposition);
                if (s.hp < s.hp_max) details.push(`${s.hp}/${s.hp_max} HP`);
                if (s.gold > 0) details.push(`${s.gold}gp`);
                return `${npc.name} (${details.join(', ')})`;
            });
            lines.push(`NPCs here: ${parts.join('; ')}.`);

            const attitudeEntries = livingNpcs
                .map(({ npc, state: s }) => {
                    const disposition = getNpcDisposition(s);
                    const notes = s.attitudeNotes ?? [];
                    if (disposition === 'neutral' && notes.length === 0) return null;
                    const reasonText = notes.length > 0 ? `: ${notes.join('; ')}` : '';
                    return `${npc.name} [${disposition}${reasonText}]`;
                })
                .filter((entry): entry is string => entry !== null);
            if (attitudeEntries.length > 0) {
                lines.push(`NPC attitudes: ${attitudeEntries.join(' | ')} — adjust Persuasion/Deception DCs and favors accordingly.`);
            }
        }
        if (deadNpcs.length) {
            lines.push(`Fallen NPCs here: ${deadNpcs.map(r => r.npc.name).join(', ')}.`);
        }
    }

    const loot = lootAt(state, location);
    const lootNames = [...loot.placed.map(e => e.loot.description), ...loot.ground.map(formatGroundItem)];
    if (lootNames.length) lines.push(`Loot here: ${lootNames.join('; ')}.`);
    const notes = notesAt(state, sceneKey(state));
    if (notes.here.length) lines.push(`Notes here: ${formatNotes(notes.here)}`);
    if (notes.everywhere.length) lines.push(`Notes: ${formatNotes(notes.everywhere)}`);

    lines.push(...formatQuestsForStateNote(state, template));

    if (state.combat?.active) {
        const c = state.combat;
        const current = c.initiative[c.currentTurn];
        // Player characters whose player isn't here: the engine plays their turns.
        const autopilot = autopilotIds(c, party, playerAway);
        const order = c.initiative.map(e => (autopilot.has(e.id) ? `${e.name} (player away: autopilot)` : e.name)).join(' → ');
        lines.push(`COMBAT, round ${c.round}. Turn: ${current?.name ?? '?'}. Order: ${order}.`);
        const formatEnemy = (e: typeof c.enemies[number]) => {
            if (e.hp <= 0) return `${e.name} 0/${e.hp_max} HP (down)`;
            const tags: string[] = [];
            for (const cond of getConditions(state, e.id)) tags.push(cond.condition);
            for (const eff of getActiveEffects(state, e.id)) {
                tags.push(eff.slowedNote ? `${eff.spellName} (${eff.slowedNote})` : eff.spellName);
            }
            const tag = tags.length ? ` (${tags.join('; ')})` : '';
            return `${e.name} ${e.hp}/${e.hp_max} HP${tag}`;
        };
        lines.push(`Enemies: ${c.enemies.map(formatEnemy).join(', ')}.`);
        if (c.grid) {
            lines.push(...formatGridForStateNote(c, party, state));
        }
    } else if (state.enemies.length) {
        lines.push(`Enemies present (not fighting yet): ${state.enemies.map(e => `${e.name} ${e.hp}/${e.hp_max} HP`).join(', ')}.`);
    }

    if (party.length) {
        const status = party.map(c => {
            if (c.died_at != null) return `${c.name} DEAD`;
            const dying = state.dyingPCs?.[c.id];
            const flags: string[] = [];
            const effAc = getEffectiveAc(c, state);
            if (c.ac != null && effAc !== c.ac) flags.push(`AC ${effAc}`);
            if (dying) flags.push(dying.stable ? 'unconscious, stable' : `dying, ${dying.failures}/3 failed saves`);
            if (state.raging?.includes(c.id)) flags.push('raging');
            if (state.combat?.active && state.combat.reckless?.includes(c.id)) flags.push('reckless');
            const conds = getConditions(state, c.id);
            for (const cond of conds) flags.push(cond.condition);
            const conc = getConcentration(state, c.id);
            if (conc) flags.push(`conc: ${conc.spellName}`);
            for (const eff of getActiveEffects(state, c.id)) {
                if (eff.spell === conc?.spell) continue;
                flags.push(eff.slowedNote ? `${eff.spellName} (${eff.slowedNote})` : eff.spellName);
            }
            if (canLevelUp(c.level || 1, c.xp ?? 0)) flags.push(`level ${(c.level || 1) + 1} ready`);
            const tag = flags.length ? ` (${flags.join('; ')})` : '';
            return `${c.name} ${getEffectiveHp(c)}/${getEffectiveHpMax(c)} HP${tag}`;
        });
        lines.push(`Party: ${status.join(', ')}.`);
        const ppEntries = party.filter(c => c.died_at == null && c.stats).map(c => `${c.name} ${passivePerception(c.class, c.level || 1, c.stats)}`);
        if (ppEntries.length) lines.push(`Passive Perception: ${ppEntries.join(', ')}.`);
    }

    if (systemErrors?.length) {
        lines.push(`Recent system errors: ${systemErrors.join(' | ')}`);
    }

    return `<game-state>\n${lines.join('\n')}\n</game-state>`;
}
