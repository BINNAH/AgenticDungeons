/**
 * Saving throw, condition management, and prepared spell management actions:
 * - saving_throw: out-of-combat (or hazard) saving throws with optional damage & condition
 * - set_condition: apply or clear a condition on a character or enemy
 * - prepare_spells: manage daily prepared spells for Wizards, Clerics, Druids, and Paladins
 */
import { Type } from '@sinclair/typebox';
import {
    isPreparedCaster, isProficientInSave, lifeDomainAlwaysPrepared, maxPreparedSpells,
} from '../class-features';
import { roll } from '../dice';
import { CombatEventCollector } from '../events';
import { requestPlayerRoll } from '../player-roll';
import { maxSpellLevelForClass } from '../progression';
import { getMod } from '../rules/character';
import { checkConcentration, damagePC, getEffectiveHp, isAlive, pcSaveCheck, rollPcSave } from '../rules/combat';
import {
    addCondition, dropConcentration, getConditionDescription, normalizeConditionName,
    removeCondition, VALID_CONDITIONS,
} from '../rules/effects';
import { findSpellByName, getMonster, getProficiencyBonus, getSpell } from '../srd';
import type { Ability, Enemy } from '../types';
import { characterNames, findByName, findCharacter } from '../util';
import { checkActor, checkCanAct } from './gates';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult } from './types';

const ABILITY_MAP: Record<string, Ability> = {
    str: 'str', strength: 'str',
    dex: 'dex', dexterity: 'dex',
    con: 'con', constitution: 'con',
    int: 'int', intelligence: 'int',
    wis: 'wis', wisdom: 'wis',
    cha: 'cha', charisma: 'cha',
};

const PHYSICAL_TYPES = new Set(['bludgeoning', 'piercing', 'slashing']);

function signed(n: number): string {
    return n >= 0 ? `+${n}` : `${n}`;
}

// ── saving_throw ─────────────────────────────────────────────────────

export const savingThrow = defineAction({
    name: 'saving_throw',
    label: 'Saving Throw',
    description: 'Call for a character saving throw against a trap, hazard, poison, falling, or environmental effect. Supports optional damage (with half_on_save) and optional condition_on_fail. Routed through player dice controls and engine damage/concentration rules.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character making the saving throw' }),
        ability: Type.String({ description: 'Ability score: "str", "dex", "con", "int", "wis", or "cha"' }),
        dc: Type.Number({ description: 'Saving throw Difficulty Class' }),
        reason: Type.Optional(Type.String({ description: 'What caused the save (e.g. "poison dart trap", "falling rocks")' })),
        damage_dice: Type.Optional(Type.String({ description: 'Optional damage dice formula (e.g. "2d6", "1d10+2")' })),
        damage_type: Type.Optional(Type.String({ description: 'Optional damage type (e.g. "poison", "piercing", "fire", "bludgeoning")' })),
        half_on_save: Type.Optional(Type.Boolean({ description: 'If true, a successful save still takes half damage (default false = 0 damage on save).' })),
        condition_on_fail: Type.Optional(Type.String({ description: 'Optional condition applied on a failed save (e.g. "poisoned", "prone", "restrained", "paralyzed")' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const ability = ABILITY_MAP[params.ability.trim().toLowerCase()];
        if (!ability) {
            return textResult(`Unknown ability "${params.ability}". Valid abilities: str, dex, con, int, wis, cha.`);
        }

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found. Available: ${characterNames(characters)}`);
        if (char.died_at != null) {
            return textResult(`${char.name} is dead and cannot make saving throws.`);
        }

        const condOnFail = params.condition_on_fail ? normalizeConditionName(params.condition_on_fail) : null;
        if (params.condition_on_fail && !condOnFail) {
            return textResult(`Unknown condition "${params.condition_on_fail}". Valid conditions: ${VALID_CONDITIONS.join(', ')}.`);
        }

        const state = db.loadGameState(campaignId);
        const dc = params.dc;
        const profBonus = isProficientInSave(char.class, ability) ? getProficiencyBonus(char.level || 1) : 0;
        const baseMod = getMod(char.stats, ability) + profBonus;
        const reasonLabel = params.reason?.trim() ? ` (${params.reason.trim()})` : '';

        await requestPlayerRoll(
            ctx,
            char,
            `${ability.toUpperCase()} saving throw${reasonLabel}`,
            `1d20 ${signed(baseMod)}`,
            pcSaveCheck(char, ability, dc, state),
        );

        const collector = new CombatEventCollector();
        const save = rollPcSave(char, ability, dc, state);
        collector.add({ type: 'save', target: char.name, ability, dc, ...save });

        const saveDetail = save.autoFailReason
            ? `automatically FAILS (${save.autoFailReason})`
            : `${save.saved ? 'SAVES' : 'FAILS'} (d20: ${save.roll} ${signed(save.modifier)} = ${save.total} vs DC ${dc}${save.blessBonus ? `, includes +${save.blessBonus} Bless` : ''})`;
        collector.text(`**${char.name}** — ${ability.toUpperCase()} saving throw${reasonLabel}: ${saveDetail}.`);

        if (params.damage_dice) {
            let dmgRoll;
            try {
                dmgRoll = roll(params.damage_dice);
            } catch {
                return textResult(`Invalid damage_dice formula "${params.damage_dice}". Use dice notation like "2d6" or "1d8+2".`);
            }
            const rawAfterSave = save.saved
                ? (params.half_on_save ? Math.floor(dmgRoll.total / 2) : 0)
                : dmgRoll.total;
            const rageResisted = rawAfterSave > 0
                && (state.raging?.includes(char.id) ?? false)
                && (!params.damage_type || PHYSICAL_TYPES.has(params.damage_type.toLowerCase()));
            const finalDamage = rageResisted ? Math.floor(rawAfterSave / 2) : rawAfterSave;
            const dmgType = params.damage_type ? ` ${params.damage_type}` : '';

            if (finalDamage > 0) {
                const consequences = new CombatEventCollector();
                const res = damagePC(char, finalDamage, false, state, ctx, consequences);
                collector.add({
                    type: 'damage',
                    attacker: params.reason?.trim() || 'Hazard',
                    target: char.name,
                    amount: finalDamage,
                    formula: params.damage_dice,
                    hp: res.hp,
                    hp_max: char.hp_max ?? 0,
                    killed: res.died,
                });
                collector.text(`${char.name} takes ${finalDamage}${dmgType} damage${rageResisted ? ` (halved from ${rawAfterSave} by Rage)` : ''}. HP: ${res.hp}/${char.hp_max ?? 0}.`);
                collector.append(consequences);
                if (isAlive(char)) {
                    await checkConcentration(char, finalDamage, state, ctx, collector);
                }
            } else {
                collector.text(`${char.name} takes 0${dmgType} damage. HP: ${getEffectiveHp(char)}/${char.hp_max ?? 0}.`);
            }
        }

        if (!save.saved && condOnFail && char.died_at == null) {
            addCondition(state, char.id, { condition: condOnFail });
            collector.text(`${char.name} is now **${condOnFail}**! (${getConditionDescription(condOnFail)})`);
            if (condOnFail === 'paralyzed' || condOnFail === 'unconscious' || condOnFail === 'stunned' || condOnFail === 'incapacitated' || condOnFail === 'petrified') {
                dropConcentration(state, char.id, collector, char.name);
            }
        }

        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    },
});

// ── set_condition ────────────────────────────────────────────────────

export const setCondition = defineAction({
    name: 'set_condition',
    label: 'Set Condition',
    description: 'Apply or clear a 5e condition on a character or enemy (e.g. prone, poisoned, paralyzed, restrained, blinded, frightened, stunned, unconscious, invisible, hidden, turned). Enforces monster condition immunities and drops concentration on incapacitating conditions.',
    parameters: Type.Object({
        target: Type.String({ description: 'Party member or enemy name' }),
        condition: Type.String({ description: 'Condition name (e.g. "prone", "poisoned", "paralyzed", "restrained", "blinded", "frightened", "stunned", "unconscious", "invisible", "hidden", "turned")' }),
        active: Type.Boolean({ description: 'true to apply the condition, false to clear it' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const cond = normalizeConditionName(params.condition);
        if (!cond) {
            return textResult(`Unknown condition "${params.condition}". Valid conditions: ${VALID_CONDITIONS.join(', ')}.`);
        }

        const state = db.loadGameState(campaignId);
        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.target);
        const enemies: Enemy[] = state.combat?.active ? state.combat.enemies : state.enemies;
        const enemy = char ? null : findByName(enemies.filter(e => e.hp > 0), params.target);

        if (!char && !enemy) {
            return textResult(`No party member or living enemy matching "${params.target}".`);
        }

        const targetId = char ? char.id : enemy!.id;
        const targetName = char ? char.name : enemy!.name;
        const collector = new CombatEventCollector();

        if (params.active) {
            const monster = enemy?.srd_index ? getMonster(enemy.srd_index) : undefined;
            const res = addCondition(state, targetId, { condition: cond }, { conditionImmunities: monster?.condition_immunities });
            if (res.immune) {
                return textResult(`${targetName} is immune to the ${cond} condition.`);
            }
            collector.text(`${targetName} is now **${cond}**. (${getConditionDescription(cond)})`);
            if (char && (cond === 'paralyzed' || cond === 'unconscious' || cond === 'stunned' || cond === 'incapacitated' || cond === 'petrified')) {
                dropConcentration(state, char.id, collector, char.name);
            }
        } else {
            const removed = removeCondition(state, targetId, cond);
            if (!removed) {
                return textResult(`${targetName} does not have the ${cond} condition.`);
            }
            collector.text(`${targetName} is no longer **${cond}**.`);
        }

        db.saveGameState(campaignId, state);
        return textResult(collector.textLines.join('\n'));
    },
});

// ── prepare_spells ───────────────────────────────────────────────────

export const prepareSpells = defineAction({
    name: 'prepare_spells',
    label: 'Prepare Spells',
    description: 'Change a prepared spellcaster\'s (Wizard, Cleric, Druid, Paladin) prepared spell list out of combat. Wizards prepare from their spellbook (knownSpells); Clerics prepare from their class list (Life Domain spells are always prepared and don\'t count against the limit).',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Prepared spellcaster changing their prepared spells' }),
        spells: Type.Array(Type.String(), { description: 'Spell names or slugs to prepare (replaces current prepared list, up to level + spellcasting modifier)' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) {
            return textResult('Cannot change prepared spells during combat. Finish combat first.');
        }

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;

        const cls = (char.class ?? '').trim().toLowerCase();
        if (!isPreparedCaster(cls)) {
            return textResult(`${char.name} (${char.class || 'no class'}) does not prepare daily spells — they cast from their known spells.`);
        }

        const spellState = db.getSpellState(char.id) ?? char.spell_state;
        if (!spellState) return textResult(`${char.name} has no spellcasting state.`);

        const level = char.level || 1;
        const maxSpellLvl = maxSpellLevelForClass(cls, level);
        const cap = maxPreparedSpells(cls, level, char.stats) ?? 1;
        const alwaysPrepared = lifeDomainAlwaysPrepared(cls, level);
        const alwaysSet = new Set(alwaysPrepared);

        const chosen: string[] = [];
        const chosenSet = new Set<string>();
        const knownSet = new Set(spellState.knownSpells);

        for (const raw of params.spells) {
            const spell = findSpellByName(raw);
            if (!spell) return textResult(`Unknown spell "${raw}". Nothing changed.`);
            if (spell.level === 0) {
                return textResult(`"${spell.name}" is a cantrip — cantrips are always ready and don't need to be prepared.`);
            }
            if (!spell.classes.includes(cls)) {
                return textResult(`"${spell.name}" is not on the ${char.class} spell list. Nothing changed.`);
            }
            if (spell.level > maxSpellLvl) {
                return textResult(`${char.name} can only prepare up to level-${maxSpellLvl} spells at level ${level} ("${spell.name}" is level ${spell.level}). Nothing changed.`);
            }
            if (cls === 'wizard' && !knownSet.has(spell.index)) {
                const book = spellState.knownSpells.map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
                return textResult(`"${spell.name}" is not in ${char.name}'s spellbook. Spellbook: ${book}. Nothing changed.`);
            }
            if (!alwaysSet.has(spell.index) && !chosenSet.has(spell.index)) {
                chosen.push(spell.index);
                chosenSet.add(spell.index);
            }
            // Clerics/Druids/Paladins have access to their full class list
            if (!knownSet.has(spell.index)) knownSet.add(spell.index);
        }

        if (chosen.length > cap) {
            return textResult(`${char.name} can prepare at most ${cap} spell${cap === 1 ? '' : 's'} at level ${level} (got ${chosen.length}${alwaysPrepared.length ? ', not counting always-prepared domain spells' : ''}). Nothing changed.`);
        }

        const finalPrepared = [...new Set([...alwaysPrepared, ...chosen])];
        const nextSpellState = {
            ...spellState,
            knownSpells: [...knownSet],
            preparedSpells: finalPrepared,
        };
        db.saveSpellState(char.id, nextSpellState);
        ctx.onCharacterUpdated?.(char.id);

        const prepNames = finalPrepared.map(idx => getSpell(idx)?.name || idx).join(', ') || 'none';
        const domainNote = alwaysPrepared.length
            ? ` (includes always-prepared Life Domain spells: ${alwaysPrepared.map(idx => getSpell(idx)?.name || idx).join(', ')})`
            : '';
        return textResult(`${char.name} prepares ${chosen.length}/${cap} spell${cap === 1 ? '' : 's'}${domainNote}: ${prepNames}.`);
    },
});
