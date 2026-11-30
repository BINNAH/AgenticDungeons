/**
 * Progression actions: `award_xp` (quest, milestone, and non-combat XP) and
 * `level_up` (advancing a character to the next level once they have enough XP).
 */
import { Type } from '@sinclair/typebox';
import { canLevelUp, xpForNextLevel } from '../progression';
import { applyLevelUp } from '../rules/leveling';
import { findCharacter } from '../util';
import { checkActor } from './gates';
import { defineAction, NO_CAMPAIGN, textResult } from './types';

// ── award_xp ─────────────────────────────────────────────────────────

export const awardXp = defineAction({
    name: 'award_xp',
    label: 'Award XP',
    description: 'Award experience points for quest completion, clever roleplay, disarming traps, negotiating past enemies, or story milestones. (Combat XP is already awarded automatically when a fight ends — don\'t double-award combat kills.) Omit character_name to reward every living party member.',
    parameters: Type.Object({
        amount: Type.Integer({ minimum: 1, description: 'XP to award (positive integer)' }),
        reason: Type.String({ minLength: 1, description: 'Why the XP was earned (e.g. "Completing the Goblin Cave quest", "Negotiating with the goblins")' }),
        character_name: Type.Optional(Type.String({ description: 'Specific party member to reward. Omit to reward all living active party members.' })),
        split: Type.Optional(Type.Boolean({ description: 'When awarding to the whole party: false (default) gives each living member the full amount (e.g. 50 XP quest bonus each); true splits amount evenly among living members (e.g. a non-combat encounter XP pool).' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId, onCharacterUpdated } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const amount = Math.floor(params.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            return textResult('XP amount must be a positive integer.');
        }

        const reason = params.reason.trim();
        const party = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
        if (party.length === 0) return textResult('No active party members to award XP to.');

        let recipients = party;
        if (params.character_name) {
            const char = findCharacter(party, params.character_name);
            if (!char) return textResult(`Character "${params.character_name}" not found in the active party.`);
            if (char.died_at != null) {
                return textResult(`${char.name} is dead and can't gain XP.`);
            }
            recipients = [char];
        } else {
            recipients = party.filter(c => c.died_at == null);
            if (recipients.length === 0) return textResult('No living party members to award XP to.');
        }

        const xpEach = !params.character_name && params.split
            ? Math.floor(amount / recipients.length)
            : amount;

        if (xpEach <= 0) {
            return textResult(`Splitting ${amount} XP across ${recipients.length} characters gives 0 XP each. Increase the amount or set split to false.`);
        }

        const lines: string[] = [];
        const levelUps: string[] = [];

        if (params.character_name) {
            lines.push(`Awarded **+${xpEach} XP** to **${recipients[0].name}**${reason ? ` (${reason})` : ''}.`);
        } else if (params.split) {
            lines.push(`Awarded **${amount} XP** split across ${recipients.length} living party member${recipients.length === 1 ? '' : 's'} (**+${xpEach} XP each**)${reason ? ` (${reason})` : ''}.`);
        } else {
            lines.push(`Awarded **+${xpEach} XP each** to ${recipients.length} living party member${recipients.length === 1 ? '' : 's'}${reason ? ` (${reason})` : ''}.`);
        }

        for (const c of recipients) {
            const newXp = db.addXp(c.id, xpEach) ?? ((c.xp ?? 0) + xpEach);
            onCharacterUpdated?.(c.id);
            const lvl = c.level || 1;
            const next = xpForNextLevel(lvl);
            const progress = next != null ? `${newXp}/${next} XP` : `${newXp} XP (max level)`;
            const ready = canLevelUp(lvl, newXp);
            lines.push(`- ${c.name} (Lv ${lvl}): ${progress}${ready ? ` — **ready for level ${lvl + 1}!**` : ''}`);
            if (ready) levelUps.push(`${c.name} (ready for level ${lvl + 1})`);
        }

        const skippedDead = !params.character_name ? party.filter(c => c.died_at != null) : [];
        if (skippedDead.length > 0) {
            lines.push(`Skipped fallen: ${skippedDead.map(c => c.name).join(', ')}.`);
        }

        if (levelUps.length > 0) {
            lines.push(`Level up ready: ${levelUps.join(', ')}. Ask their player if they want to level up now (and whether to take average HP or roll their hit die).`);
        }

        return textResult(lines.join('\n'), {
            xpEach,
            recipients: recipients.map(c => c.id),
            levelUpReady: levelUps,
        });
    },
});

// ── level_up ─────────────────────────────────────────────────────────

const AsiScore = (label: string) => Type.Optional(Type.Integer({ minimum: 1, maximum: 2, description: `${label} increase (1 or 2)` }));

export const levelUp = defineAction({
    name: 'level_up',
    label: 'Level Up',
    description: 'Advance a character by one level once they have enough XP. Out of combat only. Increases HP (fixed average or rolled hit die + CON), upgrades proficiency bonus, unlocks class features, and updates spell slots/spells. On Ability Score Improvement levels (4, 8, 12, 16, 19; plus 6/14 for Fighter, 10 for Rogue), pass ability_increases (+2 to one ability or +1 to two, max 20).',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Name of the character leveling up' }),
        hp_method: Type.Optional(Type.Union([
            Type.Literal('average'),
            Type.Literal('roll'),
        ], { description: 'How to determine new HP: "average" (5e fixed value, default) or "roll" (engine rolls 1d<hit die> + CON).' })),
        ability_increases: Type.Optional(Type.Object({
            str: AsiScore('STR'),
            dex: AsiScore('DEX'),
            con: AsiScore('CON'),
            int: AsiScore('INT'),
            wis: AsiScore('WIS'),
            cha: AsiScore('CHA'),
        }, { description: 'ASI levels only: allocate +2 total points (+2 to one ability or +1 to two, max score 20).' })),
        new_spells: Type.Optional(Type.Array(Type.String(), { description: 'Optional SRD spell names or slugs to learn (for casters gaining new spells).' })),
        new_cantrips: Type.Optional(Type.Array(Type.String(), { description: 'Optional SRD cantrip names or slugs to learn.' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId, onCharacterUpdated } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) {
            return textResult('Can\'t level up during combat! Finish the fight first, then level up once it\'s safe.');
        }

        const characters = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found in the active party.`);

        // Player characters choose their own level-up options; AI allies can be leveled up by the DM.
        if (!char.auto_combat) {
            const notTheirs = checkActor(ctx, char);
            if (notTheirs) return notTheirs;
        }

        const outcome = applyLevelUp(db, char.id, {
            hpMethod: params.hp_method ?? 'average',
            abilityIncreases: params.ability_increases,
            newSpells: params.new_spells,
            newCantrips: params.new_cantrips,
            autoAsi: char.auto_combat,
        });

        if (!outcome.ok) return textResult(outcome.error);

        onCharacterUpdated?.(char.id);
        return textResult(outcome.text, { levelUp: outcome.summary });
    },
});
