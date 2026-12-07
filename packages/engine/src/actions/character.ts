/**
 * Character actions: read_character, skill_check, equip_item, give_item,
 * drop_item, rest, use_consumable, stabilize.
 */
import { Type } from '@sinclair/typebox';
import { roll } from '../dice';
import { requestPlayerRoll } from '../player-roll';
import { CombatEventCollector } from '../events';
import {
    effectiveFightingStyle, featurePoolId, getClassFeatures, getFeatureDef, getFeatureMaxUses,
    getFightingStyleDef, hasSkillExpertise, passivePerception, SAVE_PROFICIENCIES,
    SKILLS, skillModifier, unarmoredAc, type FeatureId,
} from '../class-features';
import { abilityModifier, getMod, hitDieSize, isProficientInSkill, xpForNextLevel } from '../rules/character';
import { getEffectiveAc, healPC, maybeFinishGridTurn } from '../rules/combat';
import {
    clearEffectsOnLongRest, consumeGuidanceBonus, getActiveEffects, getConditionAbilityCheckDisadvantage,
    getConditions, getConcentration,
} from '../rules/effects';
import { addNpcItem, ensureNpcState, findNpcHere, findNpcItem, getNpcDisposition, removeNpcItem } from '../rules/npc';
import { syncQuests } from '../rules/quests';
import { addGroundItem, sceneKey } from '../rules/scene';
import { calculateArmorAC, getArmor, getProficiencyBonus, getSpell, getWeapon } from '../srd';
import type { Ability, CampaignCharacter, CharacterInventory, GameState, InventoryItem } from '../types';
import { characterNames, findCharacter } from '../util';
import { checkActor, checkCanAct, readyCombatAction, useAction } from './gates';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult } from './types';

/** AC from equipped armor and shield (plus Defense Fighting Style), or class Unarmored Defense / 10 + DEX when unarmored. */
export function recalcAc(char: CampaignCharacter, inv: CharacterInventory): number {
    const dexMod = getMod(char.stats, 'dex');
    const style = effectiveFightingStyle(char.class, char.fighting_style);
    if (inv.equipped.armor) {
        const base = calculateArmorAC(getArmor(inv.equipped.armor), !!inv.equipped.shield, dexMod);
        return style === 'defense' ? base + 1 : base;
    }
    if (char.stats) return unarmoredAc(char.class, char.stats, !!inv.equipped.shield);
    return 10 + dexMod + (inv.equipped.shield ? 2 : 0);
}

export function cloneInv(inv: CharacterInventory | null): CharacterInventory {
    if (!inv) return { equipped: {}, items: [], gold: 0 };
    return { equipped: { ...inv.equipped }, items: inv.items.map(i => ({ ...i })), gold: inv.gold };
}

/** Find an inventory item by exact name/index, then partial. */
export function findInventoryItem(items: InventoryItem[], query: string): InventoryItem | undefined {
    const q = query.toLowerCase().trim();
    return items.find(i => i.name.toLowerCase() === q || i.index.toLowerCase() === q)
        || items.find(i => i.name.toLowerCase().includes(q) || i.index.toLowerCase().includes(q));
}

/**
 * Take `qty` of an item (an entry of `inv.items`) out of `inv`, unequipping it
 * when the last one leaves. Returns a note for the result, e.g. " (Longsword unequipped)".
 */
export function removeFromInventory(inv: CharacterInventory, item: InventoryItem, qty: number): string {
    item.quantity -= qty;
    if (item.quantity > 0) return '';
    inv.items.splice(inv.items.indexOf(item), 1);
    if (item.type === 'weapon' && inv.equipped.weapon === item.index) {
        inv.equipped.weapon = undefined;
        return ` (${item.name} unequipped)`;
    }
    if (item.type === 'armor' && inv.equipped.armor === item.index) {
        inv.equipped.armor = undefined;
        return ` (${item.name} removed)`;
    }
    if (item.type === 'shield' && inv.equipped.shield) {
        inv.equipped.shield = false;
        return ' (shield lowered)';
    }
    return '';
}

function signed(n: number): string {
    return n >= 0 ? `+${n}` : `${n}`;
}

// ── read_character ───────────────────────────────────────────────────

function formatCharacterSheet(c: CampaignCharacter, state?: GameState): string {
    const lines: string[] = [`# ${c.name}`];

    const identity = [c.gender, c.race, c.class].filter(Boolean).join(' ');
    const raging = state?.raging?.includes(c.id) ? ' [RAGING]' : '';
    lines.push(`${identity ? `Level ${c.level} ${identity}` : `Level ${c.level}`}${raging}`);

    const combat: string[] = [];
    if (c.hp_max != null) combat.push(`HP: ${c.hp_current ?? c.hp_max}/${c.hp_max}`);
    if (c.ac != null) {
        const effAc = getEffectiveAc(c, state);
        combat.push(effAc !== c.ac ? `AC: ${effAc} (base ${c.ac})` : `AC: ${c.ac}`);
    }
    if (c.stats) {
        combat.push(`Passive Perception: ${passivePerception(c.class, c.level || 1, c.stats)}`);
    }
    if (c.xp > 0) {
        const next = xpForNextLevel(c.level || 1);
        const ready = next != null && c.xp >= next ? ` (ready for level ${(c.level || 1) + 1}!)` : '';
        combat.push(next != null ? `XP: ${c.xp}/${next}${ready}` : `XP: ${c.xp}`);
    }
    if (combat.length) lines.push(combat.join(' | '));

    const conds = getConditions(state, c.id);
    if (conds.length) lines.push(`Conditions: ${conds.map(x => x.condition).join(', ')}`);
    const conc = getConcentration(state, c.id);
    if (conc) lines.push(`Concentrating on: ${conc.spellName}`);
    const effects = getActiveEffects(state, c.id);
    if (effects.length) lines.push(`Active Effects: ${effects.map(e => e.spellName).join(', ')}`);

    const style = effectiveFightingStyle(c.class, c.fighting_style);
    const styleDef = getFightingStyleDef(style);
    if (styleDef) lines.push(`Fighting Style: ${styleDef.name} (${styleDef.summary})`);

    if (c.stats) {
        const s = c.stats;
        const fmt = (score: number) => `${score}(${signed(abilityModifier(score))})`;
        lines.push(`STR ${fmt(s.str)} DEX ${fmt(s.dex)} CON ${fmt(s.con)} INT ${fmt(s.int)} WIS ${fmt(s.wis)} CHA ${fmt(s.cha)}`);

        const saveProfs = SAVE_PROFICIENCIES[(c.class ?? '').toLowerCase()] ?? [];
        if (saveProfs.length) lines.push(`Save Proficiencies: ${saveProfs.map(a => a.toUpperCase()).join(', ')}`);

        const profSkills = SKILLS
            .map(sk => ({ sk, mod: skillModifier(c.class, c.level || 1, s, sk) }))
            .filter(x => x.mod.proficient)
            .map(x => `${x.sk.name} ${signed(x.mod.total)}${x.mod.expertise ? ' (Expertise)' : ''}`);
        if (profSkills.length) lines.push(`Proficient Skills: ${profSkills.join(', ')}`);
    }

    const features = getClassFeatures(c.class, c.level || 1);
    if (features.length) {
        const usedMap = state?.featureUses?.[c.id] ?? {};
        const list = features.map(f => {
            const max = getFeatureMaxUses(f, c.level || 1);
            const pool = featurePoolId(f.id);
            const used = usedMap[pool] ?? usedMap[f.id] ?? 0;
            const uses = max != null ? ` (${Math.max(0, max - used)}/${max})` : '';
            const active = f.id === 'rage' && state?.raging?.includes(c.id) ? ' [ACTIVE]' : '';
            return `${f.name}${uses}${active}`;
        });
        lines.push(`Features: ${list.join(', ')}`);
    }

    if (c.inventory) {
        const inv = c.inventory;
        const gear: string[] = [];
        if (inv.equipped.weapon) {
            const w = getWeapon(inv.equipped.weapon);
            gear.push(w ? `Weapon: ${w.name} (${w.damage.damage_dice} ${w.damage.damage_type})` : `Weapon: ${inv.equipped.weapon}`);
        }
        if (inv.equipped.armor) {
            const a = getArmor(inv.equipped.armor);
            gear.push(a ? `Armor: ${a.name} (AC ${a.armor_class.base})` : `Armor: ${inv.equipped.armor}`);
        }
        if (inv.equipped.shield) gear.push('Shield: +2 AC');
        if (gear.length) lines.push(gear.join(' | '));
        if (inv.gold > 0) lines.push(`Gold: ${inv.gold} gp`);
        const otherItems = inv.items.filter(i => i.index !== inv.equipped.weapon && i.index !== inv.equipped.armor && !(i.type === 'shield' && inv.equipped.shield));
        if (otherItems.length) lines.push(`Inventory: ${otherItems.map(i => `${i.name}${i.quantity > 1 ? ` x${i.quantity}` : ''}`).join(', ')}`);
    }

    if (c.spell_state) {
        const ss = c.spell_state;
        if (ss.cantrips.length) lines.push(`Cantrips: ${ss.cantrips.map(idx => getSpell(idx)?.name || idx).join(', ')}`);
        const slots = Object.entries(ss.slots).map(([lvl, slot]) => `Lv${lvl}: ${slot.max - slot.used}/${slot.max}`);
        if (slots.length) lines.push(`Spell Slots: ${slots.join(', ')}`);
        if (ss.preparedSpells.length) lines.push(`Prepared: ${ss.preparedSpells.map(idx => getSpell(idx)?.name || idx).join(', ')}`);
        const unprepared = ss.knownSpells.filter(idx => !ss.preparedSpells.includes(idx));
        if (unprepared.length) lines.push(`Spellbook / Unprepared: ${unprepared.map(idx => getSpell(idx)?.name || idx).join(', ')}`);
    }

    const appearance = c.appearance?.replace(/\s+/g, ' ').trim();
    if (appearance) lines.push(`\nAppearance: ${appearance}`);
    if (c.backstory) lines.push(`${appearance ? '' : '\n'}Backstory: ${c.backstory}`);

    return lines.join('\n');
}

export const readCharacter = defineAction({
    name: 'read_character',
    label: 'Read Character Sheet',
    description: 'Look up a character\'s full sheet (stats, skills, class features, gear, spells, appearance, backstory) by name. Use this when you need to check a character\'s abilities, modifiers, remaining feature uses, looks, or background for skill checks, combat, or roleplay.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'The character\'s name (or partial name) to look up' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const characters = db.getCampaignCharacters(campaignId);
        if (characters.length === 0) return textResult('No characters in this campaign.');

        const match = findCharacter(characters, params.character_name);
        if (!match) return textResult(`No character matching "${params.character_name}". Available: ${characterNames(characters)}`);

        const state = db.loadGameState(campaignId);
        return textResult(formatCharacterSheet(match, state));
    },
});

// ── skill_check ──────────────────────────────────────────────────────

/** Skill and ability names → the ability score they use. */
const SKILL_TO_ABILITY: Record<string, Ability> = {
    athletics: 'str',
    acrobatics: 'dex', sleight_of_hand: 'dex', stealth: 'dex',
    arcana: 'int', history: 'int', investigation: 'int', nature: 'int', religion: 'int',
    animal_handling: 'wis', insight: 'wis', medicine: 'wis', perception: 'wis', survival: 'wis',
    deception: 'cha', intimidation: 'cha', performance: 'cha', persuasion: 'cha',
    strength: 'str', dexterity: 'dex', constitution: 'con',
    intelligence: 'int', wisdom: 'wis', charisma: 'cha',
    str: 'str', dex: 'dex', con: 'con', int: 'int', wis: 'wis', cha: 'cha',
};

export const skillCheck = defineAction({
    name: 'skill_check',
    label: 'Skill Check',
    description: 'Request and resolve a skill or ability check for a character. Call immediately when their attempted action needs a check; do not just ask for a roll in chat. Include a reason describing what the character is trying to accomplish and what they are acting on; it is shown to the player before rolling and with the result. Hosts with player dice controls show the dice and wait for the player to click Roll before resolving. Rolls d20 + ability modifier and proficiency vs DC. Use for: athletics, acrobatics, stealth, perception, persuasion, investigation, etc. Also accepts raw ability names (strength, dexterity, etc.).',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character making the check' }),
        skill: Type.String({ description: 'Skill or ability name (e.g. "perception", "stealth", "strength", "athletics")' }),
        dc: Type.Number({ description: 'Difficulty Class (5=trivial, 10=easy, 15=medium, 20=hard, 25=very hard)' }),
        reason: Type.Optional(Type.String({ description: 'Brief, player-facing description of the attempted action and its target, e.g. "Inspect the well for signs of contamination" or "Convince the guard to let the party through". Describe the intent, not the outcome or hidden information.' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const skillKey = params.skill.toLowerCase().replace(/\s+/g, '_');
        const ability = SKILL_TO_ABILITY[skillKey];
        if (!ability) {
            const valid = Object.keys(SKILL_TO_ABILITY).filter(k => k.length > 3).join(', ');
            return textResult(`Unknown skill "${params.skill}". Valid: ${valid}`);
        }

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found. Available: ${characterNames(characters)}`);
        const cannot = checkCanAct(char);
        if (cannot) return cannot;
        if (!char.stats) return textResult(`${char.name} has no ability scores set.`);

        const level = char.level || 1;
        const proficient = isProficientInSkill(char.class, skillKey);
        const expertise = proficient && hasSkillExpertise(char.class, level, skillKey);
        const prof = getProficiencyBonus(level);
        const profBonus = expertise ? prof * 2 : proficient ? prof : 0;
        const mod = abilityModifier(char.stats[ability]) + profBonus;

        const state = db.loadGameState(campaignId);
        const advReasons: string[] = [];
        const disReasons: string[] = [];
        if (ability === 'str' && (state.raging?.includes(char.id) ?? false)) advReasons.push('Rage');
        if (skillKey === 'stealth' && char.inventory?.equipped?.armor) {
            const armor = getArmor(char.inventory.equipped.armor);
            if (armor?.stealth_disadvantage) disReasons.push(armor.name);
        }
        for (const cond of getConditionAbilityCheckDisadvantage(state, char.id)) {
            disReasons.push(cond);
        }

        const rollMode: 'normal' | 'advantage' | 'disadvantage' =
            advReasons.length > 0 && disReasons.length > 0 ? 'normal'
            : advReasons.length > 0 ? 'advantage'
            : disReasons.length > 0 ? 'disadvantage'
            : 'normal';

        const diceLabel = rollMode === 'advantage' ? `2d20 (advantage) ${signed(mod)}`
            : rollMode === 'disadvantage' ? `2d20 (disadvantage) ${signed(mod)}`
            : `1d20 ${signed(mod)}`;
        const reason = params.reason?.replace(/\s+/g, ' ').trim();
        const guidance = getActiveEffects(state, char.id).find(e => !!e.skillCheckBonusDice);
        await requestPlayerRoll(ctx, char, `${params.skill.replace(/_/g, ' ')} check`, diceLabel, {
            dc: params.dc, modifier: mod, rollMode,
            ...(guidance && { bonus: { dice: guidance.skillCheckBonusDice!, label: guidance.spellName } }),
        }, reason);
        const rolled = rollMode === 'advantage' ? roll('2d20kh1')
            : rollMode === 'disadvantage' ? roll('2d20kl1')
            : roll('1d20');
        const natural = rolled.total;

        // Consume one-shot Guidance (+1d4) if active on this character
        const guidanceDice = consumeGuidanceBonus(state, char.id);
        let guidanceBonus = 0;
        if (guidanceDice) {
            guidanceBonus = roll(guidanceDice).total;
            db.saveGameState(campaignId, state);
        }

        const total = natural + mod + guidanceBonus;
        const dc = params.dc;
        const passed = total >= dc;

        const d20Text = rollMode === 'advantage'
            ? `d20 advantage (${advReasons.join(', ')}): [${rolled.groups[0].rolls.join(', ')}] → ${natural}`
            : rollMode === 'disadvantage'
                ? `d20 disadvantage (${disReasons.join(', ')}): [${rolled.groups[0].rolls.join(', ')}] → ${natural}`
                : `d20: ${natural}`;
        const guidanceStr = guidanceBonus > 0 ? ` +${guidanceBonus} (Guidance)` : '';
        const lines = [
            `**${char.name}** — ${params.skill} check (DC ${dc})`,
            `${d20Text} ${signed(mod)}${guidanceStr} = **${total}** vs DC ${dc}`,
            passed ? `**PASS** (by ${total - dc})` : `**FAIL** (by ${dc - total})`,
        ];
        if (reason) lines.push(`Attempt: ${reason}`);
        if (expertise) lines.push(`Expertise (+${profBonus} double proficiency bonus included).`);
        else if (proficient) lines.push(`Proficient (+${profBonus} proficiency bonus included).`);
        if (natural === 20) lines.push('Natural 20!');
        else if (natural === 1) lines.push('Natural 1...');

        return textResult(lines.join('\n'));
    },
});

// ── equip_item ───────────────────────────────────────────────────────

export const equipItem = defineAction({
    name: 'equip_item',
    label: 'Equip Item',
    description: 'Equip or unequip a weapon, armor, or shield from a character\'s inventory. Does not consume a combat turn.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character equipping/unequipping the item' }),
        item_name: Type.String({ description: 'Name of the item to equip, or "unequip weapon"/"unequip armor"/"unequip shield" to unequip' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const char = findCharacter(db.getCampaignCharacters(campaignId), params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;

        const inv = char.inventory;
        if (!inv) return textResult(`${char.name} has no inventory.`);

        const itemInput = (params.item_name || '').toLowerCase().trim();
        const equipped = { ...inv.equipped };
        let result: string;

        if (itemInput.startsWith('unequip')) {
            const slot = itemInput.replace('unequip', '').trim();
            if (['weapon', 'sword', 'bow', 'mace', 'axe'].some(w => slot.includes(w))) {
                if (!equipped.weapon) return textResult(`${char.name} has no weapon equipped.`);
                result = `${char.name} stows ${getWeapon(equipped.weapon)?.name || equipped.weapon}.`;
                equipped.weapon = undefined;
            } else if (['armor', 'mail', 'leather'].some(w => slot.includes(w))) {
                if (!equipped.armor) return textResult(`${char.name} has no armor equipped.`);
                result = `${char.name} removes ${getArmor(equipped.armor)?.name || equipped.armor}.`;
                equipped.armor = undefined;
            } else if (slot.includes('shield')) {
                if (!equipped.shield) return textResult(`${char.name} has no shield equipped.`);
                result = `${char.name} puts away their shield.`;
                equipped.shield = false;
            } else {
                return textResult('Unequip what? Specify: "unequip weapon", "unequip armor", or "unequip shield".');
            }
        } else {
            const item = findInventoryItem(inv.items, itemInput);
            if (!item) {
                return textResult(`${char.name} doesn't have "${params.item_name}" in their inventory. Items: ${inv.items.map(i => i.name).join(', ') || 'none'}`);
            }

            if (item.type === 'weapon') {
                const oldWeapon = equipped.weapon;
                equipped.weapon = item.index;
                const w = getWeapon(item.index);
                const label = w ? `${w.name} (${w.damage.damage_dice} ${w.damage.damage_type})` : item.name;
                result = oldWeapon && oldWeapon !== item.index
                    ? `${char.name} stows ${getWeapon(oldWeapon)?.name || oldWeapon} and equips ${label}.`
                    : `${char.name} equips ${label}.`;
            } else if (item.type === 'armor') {
                const oldArmor = equipped.armor;
                equipped.armor = item.index;
                const a = getArmor(item.index);
                const label = a ? `${a.name} (AC ${a.armor_class.base})` : item.name;
                result = oldArmor && oldArmor !== item.index
                    ? `${char.name} dons ${label}, removing ${getArmor(oldArmor)?.name || oldArmor}.`
                    : `${char.name} dons ${label}.`;
            } else if (item.type === 'shield') {
                equipped.shield = true;
                result = `${char.name} equips a shield (+2 AC).`;
            } else {
                return textResult(`${item.name} can't be equipped — it's not a weapon, armor, or shield.`);
            }
        }

        const newInventory: CharacterInventory = { ...inv, equipped };
        const newAc = recalcAc(char, newInventory);
        db.updateCharacter(char.id, { inventory: newInventory, ac: newAc });
        ctx.onCharacterUpdated?.(char.id);

        if (newAc !== char.ac) result += ` AC is now ${newAc}.`;
        return textResult(result);
    },
});

// ── give_item ────────────────────────────────────────────────────────

export const giveItem = defineAction({
    name: 'give_item',
    label: 'Give Item',
    description: 'Transfer an item or gold between living party members or between a living party member and a living NPC at the current location (either way — e.g. handing a gift or bribe to an NPC, or an NPC paying a quest reward from their gold). Use "gold" as the item name to transfer coins. If the giver has the item equipped and gives away the last of them, it is automatically unequipped. To loot a corpse, use take_item as the living character taking the loot.',
    parameters: Type.Object({
        from_character: Type.String({ description: 'Party member or living NPC here giving the item' }),
        to_character: Type.String({ description: 'Party member or living NPC here receiving the item' }),
        item: Type.String({ description: 'Item name/slug to transfer, or "gold"' }),
        quantity: Type.Optional(Type.Integer({ description: 'How many to give. Defaults to all the giver has.' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId, onCharacterUpdated } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const characters = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);

        const giverPc = findCharacter(characters, params.from_character);
        const giverNpc = giverPc ? undefined : findNpcHere(state, params.from_character);
        const receiverPc = findCharacter(characters, params.to_character);
        const receiverNpc = receiverPc ? undefined : findNpcHere(state, params.to_character);

        if (!giverPc && !giverNpc) return textResult(`Giver "${params.from_character}" not found.`);
        if (!receiverPc && !receiverNpc) return textResult(`Receiver "${params.to_character}" not found.`);
        if (giverPc && receiverPc && giverPc.id === receiverPc.id) return textResult(`${giverPc.name} can't give an item to themselves.`);
        if (giverNpc && receiverNpc) return textResult('Items can only be transferred with at least one party member.');

        const itemQ = (params.item || '').toLowerCase().trim();
        const isGold = itemQ === 'gold' || itemQ === 'gp' || itemQ === 'coins';

        if (giverPc?.died_at != null) {
            return textResult(`${giverPc.name} is dead and can't give items. Nothing transferred. Use take_item as the living character to pick up loot at the death location.`);
        }
        if (receiverPc?.died_at != null) {
            const next = isGold ? 'Give gold to a living character instead.' : 'Use drop_item to leave an item by their body.';
            return textResult(`${receiverPc.name} is dead — you can't hand items to them. Nothing transferred. ${next}`);
        }

        // ── PC → NPC ──
        if (giverPc && receiverNpc) {
            const notTheirs = checkActor(ctx, giverPc);
            if (notTheirs) return notTheirs;
            if (receiverNpc.state.status === 'dead') {
                return textResult(`${receiverNpc.npc.name} is dead — you can't hand items to them. Use drop_item to leave something by their body.`);
            }

            const giverInv = cloneInv(giverPc.inventory);
            const npcState = ensureNpcState(state, receiverNpc.npc);

            if (isGold) {
                const qty = params.quantity ?? giverInv.gold;
                if (qty <= 0) return textResult('Quantity must be positive.');
                if (giverInv.gold < qty) return textResult(`${giverPc.name} only has ${giverInv.gold}gp, can't give ${qty}.`);

                giverInv.gold -= qty;
                npcState.gold += qty;
                db.updateCharacter(giverPc.id, { inventory: giverInv });
                db.saveGameState(campaignId, state);
                onCharacterUpdated?.(giverPc.id);
                return textResult(`${giverPc.name} gives ${qty}gp to ${receiverNpc.npc.name}. (${giverPc.name}: ${giverInv.gold}gp left, ${receiverNpc.npc.name}: ${npcState.gold}gp)`);
            }

            const sourceItem = findInventoryItem(giverInv.items, itemQ);
            if (!sourceItem) {
                const list = giverInv.items.map(i => `${i.name} ×${i.quantity}`).join(', ') || 'none';
                return textResult(`${giverPc.name} doesn't have "${params.item}". Inventory: ${list}`);
            }

            const qty = params.quantity ?? sourceItem.quantity;
            if (qty <= 0) return textResult('Quantity must be positive.');
            if (qty > sourceItem.quantity) return textResult(`${giverPc.name} only has ${sourceItem.quantity} ${sourceItem.name}, can't give ${qty}.`);

            const unequippedMsg = removeFromInventory(giverInv, sourceItem, qty);
            addNpcItem(npcState, { index: sourceItem.index, name: sourceItem.name, type: sourceItem.type, quantity: qty });

            const giverAcAfter = recalcAc(giverPc, giverInv);
            const acChanged = giverAcAfter !== giverPc.ac;
            db.updateCharacter(giverPc.id, acChanged ? { inventory: giverInv, ac: giverAcAfter } : { inventory: giverInv });
            db.saveGameState(campaignId, state);
            onCharacterUpdated?.(giverPc.id);

            const acNote = acChanged ? ` (${giverPc.name}'s AC: ${giverAcAfter})` : '';
            const qtyLabel = qty === 1 ? sourceItem.name : `${qty}× ${sourceItem.name}`;
            return textResult(`${giverPc.name} gives ${qtyLabel} to ${receiverNpc.npc.name}.${unequippedMsg}${acNote}`);
        }

        // ── NPC → PC ──
        if (giverNpc && receiverPc) {
            if (giverNpc.state.status === 'dead') {
                return textResult(`${giverNpc.npc.name} is dead. Use take_item to loot anything they dropped.`);
            }
            if (getNpcDisposition(giverNpc.state) === 'hostile') {
                return textResult(`${giverNpc.npc.name} is hostile and won't give anything willingly.`);
            }
            if (state.combat?.active && state.combat.enemies.some(e => e.npcId === giverNpc.npc.id && e.hp > 0)) {
                return textResult(`${giverNpc.npc.name} is in combat right now.`);
            }
            const npcState = ensureNpcState(state, giverNpc.npc);
            const receiverInv = cloneInv(receiverPc.inventory);

            if (isGold) {
                const qty = params.quantity ?? npcState.gold;
                if (qty <= 0) return textResult('Quantity must be positive.');
                if (npcState.gold < qty) return textResult(`${giverNpc.npc.name} only has ${npcState.gold}gp, can't give ${qty}.`);

                npcState.gold -= qty;
                receiverInv.gold += qty;
                db.updateCharacter(receiverPc.id, { inventory: receiverInv });
                db.saveGameState(campaignId, state);
                onCharacterUpdated?.(receiverPc.id);
                return textResult(`${giverNpc.npc.name} gives ${qty}gp to ${receiverPc.name}. (${giverNpc.npc.name}: ${npcState.gold}gp left, ${receiverPc.name}: ${receiverInv.gold}gp)`);
            }

            const sourceItem = findNpcItem(npcState.items, itemQ);
            if (!sourceItem) {
                const list = npcState.items.map(i => `${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ') || 'none';
                return textResult(`${giverNpc.npc.name} doesn't have "${params.item}". Inventory: ${list}`);
            }

            const qty = params.quantity ?? sourceItem.quantity;
            if (qty <= 0) return textResult('Quantity must be positive.');
            if (qty > sourceItem.quantity) return textResult(`${giverNpc.npc.name} only has ${sourceItem.quantity} ${sourceItem.name}, can't give ${qty}.`);

            removeNpcItem(npcState, sourceItem, qty);
            const destItem = receiverInv.items.find(i => i.index === sourceItem.index);
            if (destItem) destItem.quantity += qty;
            else receiverInv.items.push({ index: sourceItem.index, name: sourceItem.name, quantity: qty, type: sourceItem.type });

            db.updateCharacter(receiverPc.id, { inventory: receiverInv });
            const questSync = syncQuests(db, campaignId, state);
            db.saveGameState(campaignId, state);
            onCharacterUpdated?.(receiverPc.id);

            const qtyLabel = qty === 1 ? sourceItem.name : `${qty}× ${sourceItem.name}`;
            const questNote = questSync.updates.length ? `\n${questSync.updates.join('\n')}` : '';
            return textResult(`${giverNpc.npc.name} gives ${qtyLabel} to ${receiverPc.name}.${questNote}`);
        }

        // ── PC → PC ──
        const giver = giverPc!;
        const receiver = receiverPc!;
        const notTheirs = checkActor(ctx, giver);
        if (notTheirs) return notTheirs;

        const giverInv = cloneInv(giver.inventory);
        const receiverInv = cloneInv(receiver.inventory);

        // Gold
        if (isGold) {
            const qty = params.quantity ?? giverInv.gold;
            if (qty <= 0) return textResult('Quantity must be positive.');
            if (giverInv.gold < qty) return textResult(`${giver.name} only has ${giverInv.gold}gp, can't give ${qty}.`);

            giverInv.gold -= qty;
            receiverInv.gold += qty;
            db.updateCharacter(giver.id, { inventory: giverInv });
            db.updateCharacter(receiver.id, { inventory: receiverInv });
            onCharacterUpdated?.(giver.id);
            onCharacterUpdated?.(receiver.id);
            return textResult(`${giver.name} gives ${qty}gp to ${receiver.name}. (${giver.name}: ${giverInv.gold}gp left, ${receiver.name}: ${receiverInv.gold}gp)`);
        }

        // Items
        const sourceItem = findInventoryItem(giverInv.items, itemQ);
        if (!sourceItem) {
            const list = giverInv.items.map(i => `${i.name} ×${i.quantity}`).join(', ') || 'none';
            return textResult(`${giver.name} doesn't have "${params.item}". Inventory: ${list}`);
        }

        const qty = params.quantity ?? sourceItem.quantity;
        if (qty <= 0) return textResult('Quantity must be positive.');
        if (qty > sourceItem.quantity) return textResult(`${giver.name} only has ${sourceItem.quantity} ${sourceItem.name}, can't give ${qty}.`);

        const unequippedMsg = removeFromInventory(giverInv, sourceItem, qty);

        const destItem = receiverInv.items.find(i => i.index === sourceItem.index);
        if (destItem) destItem.quantity += qty;
        else receiverInv.items.push({ index: sourceItem.index, name: sourceItem.name, quantity: qty, type: sourceItem.type });

        const giverAcAfter = recalcAc(giver, giverInv);
        const acChanged = giverAcAfter !== giver.ac;
        db.updateCharacter(giver.id, acChanged ? { inventory: giverInv, ac: giverAcAfter } : { inventory: giverInv });
        db.updateCharacter(receiver.id, { inventory: receiverInv });
        onCharacterUpdated?.(giver.id);
        onCharacterUpdated?.(receiver.id);

        const acNote = acChanged ? ` (${giver.name}'s AC: ${giverAcAfter})` : '';
        const qtyLabel = qty === 1 ? sourceItem.name : `${qty}× ${sourceItem.name}`;
        return textResult(`${giver.name} gives ${qtyLabel} to ${receiver.name}.${unequippedMsg}${acNote}`);
    },
});

// ── drop_item ────────────────────────────────────────────────────────

export const dropItem = defineAction({
    name: 'drop_item',
    label: 'Drop Item',
    description: 'A character drops, throws, or leaves an item at the current location. It leaves their inventory (unequipped if they were using it) and stays here as loot until someone picks it up with take_item. Call it whenever the story parts a character from an item: tossed aside, thrown, left behind, hidden, knocked away. Not for attacking with a thrown weapon (unit_action), handing gear to a party member (give_item), or gold. Dead characters already leave their possessions at the death location; use take_item as the living looter.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character parting with the item' }),
        item: Type.String({ description: 'Item name from their inventory' }),
        quantity: Type.Optional(Type.Integer({ description: 'How many. Defaults to 1.' })),
        where: Type.Optional(Type.String({ description: 'Where it ends up, in a few words: "in the blackberry bushes", "at the bottom of the well"' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const char = findCharacter(db.getCampaignCharacters(campaignId), params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        if (char.died_at != null) {
            return textResult(`${char.name} is dead and can't drop items. Nothing dropped. Use take_item as the living character to pick up loot at the death location.`);
        }
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;

        const itemQ = (params.item || '').toLowerCase().trim();
        if (itemQ === 'gold' || itemQ === 'gp' || itemQ === 'coins') {
            return textResult('Gold can\'t be dropped. give_item moves gold between party members.');
        }
        const inv = cloneInv(char.inventory);
        const item = findInventoryItem(inv.items, itemQ);
        if (!item) {
            const list = inv.items.map(i => `${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ') || 'none';
            return textResult(`${char.name} doesn't have "${params.item}". Inventory: ${list}`);
        }
        const qty = params.quantity ?? 1;
        if (qty <= 0) return textResult('Quantity must be positive.');
        if (qty > item.quantity) return textResult(`${char.name} only has ${item.quantity} ${item.name}, can't drop ${qty}.`);

        const unequipped = removeFromInventory(inv, item, qty);
        const ac = recalcAc(char, inv);
        db.updateCharacter(char.id, ac !== char.ac ? { inventory: inv, ac } : { inventory: inv });
        ctx.onCharacterUpdated?.(char.id);

        const state = db.loadGameState(campaignId);
        const where = params.where?.trim() || undefined;
        addGroundItem(state, sceneKey(state), { index: item.index, name: item.name, type: item.type, quantity: qty, ...(where ? { where } : {}) });
        db.saveGameState(campaignId, state);

        const label = qty === 1 ? item.name : `${qty}× ${item.name}`;
        const acNote = ac !== char.ac ? ` AC is now ${ac}.` : '';
        return textResult(`${char.name} drops ${label}${where ? ` ${where}` : ''}.${unequipped}${acNote} It stays here until someone takes it.`);
    },
});

// ── rest ─────────────────────────────────────────────────────────────

export const rest = defineAction({
    name: 'rest',
    label: 'Rest',
    description: 'The party rests. "short" rest: one character spends hit dice to heal (requires character_name and hit_dice). "long" rest: entire party is fully restored — full HP, all spell slots, and half their hit dice pool recovers. Combat must not be active.',
    parameters: Type.Object({
        rest_type: Type.Union([Type.Literal('short'), Type.Literal('long')], { description: '"short" = spend hit dice; "long" = full recovery' }),
        character_name: Type.Optional(Type.String({ description: 'Required for short rest: which character is resting' })),
        hit_dice: Type.Optional(Type.Integer({ description: 'Short rest only: how many hit dice to spend (default 1)' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId, onCharacterUpdated } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        if (state.combat?.active) return textResult('Cannot rest during combat.');

        const characters = db.getCampaignCharacters(campaignId).filter(c => c.is_active);
        if (characters.length === 0) return textResult('No active party members to rest.');

        const hitDiceUsed = { ...(state.hitDiceUsed || {}) };
        const featureUses: Record<string, Record<string, number>> = {};
        for (const [cid, uses] of Object.entries(state.featureUses || {})) {
            featureUses[cid] = { ...uses };
        }

        // ── Long rest: full HP, spell slots, all class features, recover ceil(level/2) hit dice ──
        if (params.rest_type === 'long') {
            const lines: string[] = ['The party takes a long rest. 8 hours pass.'];
            const dyingPCs = { ...(state.dyingPCs || {}) };
            const partyIds = new Set(characters.map(c => c.id));
            const aidReductions = clearEffectsOnLongRest(state, partyIds);

            for (const c of characters) {
                if (c.died_at != null) {
                    lines.push(`- ${c.name}: dead — rest can't help (needs revivify)`);
                    continue;
                }
                // Back to full HP, so any dying/stable state ends
                delete dyingPCs[c.id];
                let effectiveMax = c.hp_max;
                if (effectiveMax != null && aidReductions[c.id]) {
                    effectiveMax = Math.max(1, effectiveMax - aidReductions[c.id]);
                    db.updateCharacter(c.id, { hp_max: effectiveMax, hp_current: effectiveMax });
                } else if (effectiveMax != null) {
                    db.setHpCurrent(c.id, effectiveMax);
                }
                if (c.spell_state) db.restoreSpellSlots(c.id);
                const used = hitDiceUsed[c.id] || 0;
                const recovered = Math.min(used, Math.max(1, Math.ceil(c.level / 2)));
                hitDiceUsed[c.id] = used - recovered;

                const hadFeatureUses = Object.values(featureUses[c.id] ?? {}).some(n => n > 0);
                delete featureUses[c.id];

                const hpLine = effectiveMax != null ? `HP ${effectiveMax}/${effectiveMax}` : 'HP —';
                const slotLine = c.spell_state ? ', spell slots restored' : '';
                const featLine = hadFeatureUses ? ', class features restored' : '';
                const diceLine = recovered > 0 ? `, +${recovered} hit die${recovered === 1 ? '' : 's'}` : '';
                lines.push(`- ${c.name}: ${hpLine}${slotLine}${featLine}${diceLine}`);
                onCharacterUpdated?.(c.id);
            }
            const { raging: _dropRage, ...restState } = state;
            db.saveGameState(campaignId, { ...restState, hitDiceUsed, dyingPCs, featureUses });
            return textResult(lines.join('\n'));
        }

        // ── Short rest: one character spends hit dice (0 allowed) and recovers short-rest features ──
        if (!params.character_name) return textResult('Short rest requires character_name.');
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        if (char.died_at != null) return textResult(`${char.name} is dead. Resting can't help — they need revivify.`);
        if (char.hp_max == null) return textResult(`${char.name} has no HP max set.`);

        const used = hitDiceUsed[char.id] || 0;
        const available = Math.max(0, char.level - used);
        const requested = params.hit_dice ?? 1;
        if (requested < 0) return textResult('hit_dice cannot be negative.');
        if (requested > 0 && available === 0) return textResult(`${char.name} has no hit dice left (${used}/${char.level} used). Pass hit_dice: 0 to recover short-rest features, or take a long rest.`);

        // Helper: recharge short-rest features (including shared Channel Divinity pool) and end Rage.
        const recoverShortRestFeatures = (): string[] => {
            const recovered: string[] = [];
            const charUses = featureUses[char.id];
            if (charUses) {
                for (const fid of Object.keys(charUses)) {
                    if (charUses[fid] <= 0) continue;
                    if (fid === 'channel_divinity') {
                        delete charUses[fid];
                        recovered.push('Channel Divinity');
                        continue;
                    }
                    const def = getFeatureDef(fid as FeatureId);
                    if (def?.recharge === 'short') {
                        delete charUses[fid];
                        recovered.push(def.name);
                    }
                }
                if (Object.keys(charUses).length === 0) delete featureUses[char.id];
            }
            return recovered;
        };

        if (requested === 0) {
            const recoveredFeatures = recoverShortRestFeatures();
            const raging = state.raging?.filter(id => id !== char.id);
            db.saveGameState(campaignId, {
                ...state,
                hitDiceUsed,
                featureUses,
                ...(raging?.length ? { raging } : { raging: undefined }),
            });
            const featNote = recoveredFeatures.length ? ` Restored: ${recoveredFeatures.join(', ')}.` : '';
            return textResult(`${char.name} takes a short rest without spending hit dice. HP: ${char.hp_current ?? char.hp_max}/${char.hp_max}. Hit dice: ${available}/${char.level} remaining.${featNote}`);
        }

        const toSpend = Math.min(requested, available);
        const die = hitDieSize(char.class);
        const con = getMod(char.stats, 'con');
        await requestPlayerRoll(ctx, char, 'Short rest healing', `${toSpend}d${die} ${signed(con * toSpend)}`);
        const r = roll(`${toSpend}d${die}${con >= 0 ? '+' : ''}${con * toSpend}`, `${char.name} short rest — ${toSpend}× d${die} hit die`);

        // Bad rolls with negative CON still heal at least 1 per die.
        // healPC (not a raw HP change) so a dying character's death saves reset.
        const healing = Math.max(toSpend, r.total);
        const collector = new CombatEventCollector();
        const result = healPC(char, healing, state, ctx, collector);
        hitDiceUsed[char.id] = used + toSpend;

        const recoveredFeatures = recoverShortRestFeatures();
        const raging = state.raging?.filter(id => id !== char.id);
        db.saveGameState(campaignId, {
            ...state,
            hitDiceUsed,
            featureUses,
            ...(raging?.length ? { raging } : { raging: undefined }),
        });

        const rollsLine = r.groups.map(g => `[${g.rolls.join(', ')}]`).join(' ');
        const remaining = char.level - hitDiceUsed[char.id];
        const revived = collector.textLines.length ? ` ${collector.textLines.join(' ')}` : '';
        const featNote = recoveredFeatures.length ? ` Restored: ${recoveredFeatures.join(', ')}.` : '';
        return textResult(`${char.name} takes a short rest. Spends ${toSpend}× d${die}: ${rollsLine} ${con >= 0 ? '+' : ''}${con * toSpend} CON = ${healing} HP recovered. HP: ${result?.hp}/${result?.hp_max}. Hit dice: ${remaining}/${char.level} remaining.${featNote}${revived}`);
    },
});

// ── use_consumable ───────────────────────────────────────────────────

/** Consumable effects, keyed by inventory item index. */
const CONSUMABLE_EFFECTS: Record<string, { kind: 'heal'; formula: string } | { kind: 'narrate'; text: string }> = {
    'potion-of-healing': { kind: 'heal', formula: '2d4+2' },
    'potion-of-greater-healing': { kind: 'heal', formula: '4d4+4' },
};

export const useConsumable = defineAction({
    name: 'use_consumable',
    label: 'Use Consumable',
    description: 'A character drinks a potion or administers one to an ally (with optional target), reads a scroll, or uses a consumable from their inventory. Server rolls the effect. In combat, this takes an Action (or a bonus action for a Level 3+ Thief Rogue with Fast Hands). The item is removed from inventory on use.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character using the consumable' }),
        item: Type.String({ description: 'Name or slug of the consumable to use (must be in the character\'s inventory)' }),
        target: Type.Optional(Type.String({ description: 'Optional party member receiving the consumable (defaults to self)' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);
        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        // Unconscious is allowed when using on self out of combat (ally feeding them a potion).
        if (char.died_at != null) return textResult(`${char.name} is dead. A potion can't help; only a revivify spell brings them back.`);

        const recipient = params.target ? findCharacter(characters, params.target) : char;
        if (!recipient) return textResult(`Target "${params.target}" not found in the party.`);
        if (recipient.died_at != null) {
            return textResult(`${recipient.name} is dead. A potion can't help; only a revivify spell brings them back.`);
        }

        const inv = char.inventory;
        if (!inv || inv.items.length === 0) return textResult(`${char.name} has no items to use.`);

        const item = findInventoryItem(inv.items, params.item || '');
        if (!item) {
            const list = inv.items.map(i => `${i.name} ×${i.quantity}`).join(', ') || 'none';
            return textResult(`${char.name} doesn't have "${params.item}". Inventory: ${list}`);
        }

        const effect = CONSUMABLE_EFFECTS[item.index];
        if (!effect) return textResult(`${item.name} isn't a known consumable. The server doesn't have an effect defined for it.`);

        // Drinking/administering a potion is an Action in 5e (or bonus action for Level 3+ Rogue Fast Hands).
        const state = db.loadGameState(campaignId);
        const collector = new CombatEventCollector();
        const inCombat = state.combat?.active ?? false;
        const fastHands = inCombat
            && (char.class ?? '').toLowerCase() === 'rogue'
            && (char.level || 1) >= 3
            && !state.combat!.bonusActionUsed;
        if (inCombat) {
            const refused = await readyCombatAction(ctx, state, characters, char, collector);
            if (refused) return refused;
            if (!fastHands && state.combat!.grid && state.combat!.actionUsed) {
                return collectorResult(collector, `${char.name} has already used their Action this turn.`);
            }
        }
        let resultText: string;

        if (effect.kind === 'heal') {
            await requestPlayerRoll(ctx, char, `${item.name} healing`, effect.formula);
            const r = roll(effect.formula);
            // Route through healPC so dying state clears
            const hpResult = healPC(recipient, r.total, state, ctx, collector);
            if (!hpResult) {
                resultText = `${char.name} uses ${item.name} on ${recipient.name} but the effect fizzles.`;
            } else {
                const rolls = r.groups.map(g => `[${g.rolls.join(', ')}]`).join(' ');
                const verb = recipient.id === char.id
                    ? `${char.name} drinks ${item.name}.`
                    : `${char.name} administers ${item.name} to ${recipient.name}.`;
                resultText = `${verb} Rolled ${r.formula} = ${rolls}${r.modifier ? ` +${r.modifier}` : ''} = ${r.total} HP recovered. HP: ${hpResult.hp}/${hpResult.hp_max}.`;
                collector.add({
                    type: 'heal',
                    caster: char.name,
                    target: recipient.name,
                    amount: r.total,
                    formula: effect.formula,
                    hp: hpResult.hp,
                    hp_max: hpResult.hp_max,
                });
            }
        } else {
            resultText = `${char.name} uses ${item.name}. ${effect.text}`;
        }

        // Use up one
        const newItems = inv.items.map(i => i === item ? { ...i, quantity: i.quantity - 1 } : i).filter(i => i.quantity > 0);
        db.updateCharacter(char.id, { inventory: { ...inv, items: newItems, equipped: { ...inv.equipped } } });
        ctx.onCharacterUpdated?.(char.id);

        if (fastHands) {
            state.combat!.bonusActionUsed = true;
            resultText += ` (Fast Hands: bonus action used — ${char.name} still has their Action this turn.)`;
        }
        collector.text(resultText);

        if (inCombat && !fastHands) {
            const outcome = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: true });
            if (outcome === 'advanced') useAction(ctx);
        }
        db.saveGameState(campaignId, state);

        return collectorResult(collector);
    },
});

// ── stabilize ────────────────────────────────────────────────────────

export const stabilize = defineAction({
    name: 'stabilize',
    label: 'Stabilize',
    description: 'One character stabilizes a dying ally (who is at 0 HP). Spare-the-dying cantrip = auto-success; otherwise Medicine check DC 10. A stable ally stops rolling death saves but stays unconscious. Consumes the stabilizer\'s turn in combat.',
    parameters: Type.Object({
        healer: Type.String({ description: 'Character performing the stabilization' }),
        target: Type.String({ description: 'Dying ally to stabilize' }),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const characters = db.getCampaignCharacters(campaignId);

        const healer = findCharacter(characters, params.healer);
        const target = findCharacter(characters, params.target);
        if (!healer) return textResult(`Healer "${params.healer}" not found.`);
        if (!target) return textResult(`Target "${params.target}" not found.`);
        if (healer.id === target.id) return textResult(`${healer.name} can't stabilize themselves while unconscious.`);
        const notTheirs = checkActor(ctx, healer);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(healer);
        if (cannot) return cannot;
        if (target.died_at != null) return textResult(`${target.name} is dead. Stabilization is too late — they need revivify.`);

        if (!state.dyingPCs?.[target.id]) return textResult(`${target.name} isn't dying — no need to stabilize.`);
        if (state.dyingPCs[target.id].stable) return textResult(`${target.name} is already stable.`);

        // Stabilizing takes the healer's action: in combat it needs their turn.
        const collector = new CombatEventCollector();
        const inCombat = state.combat?.active ?? false;
        if (inCombat) {
            const refused = await readyCombatAction(ctx, state, characters, healer, collector);
            if (refused) return refused;
            if (state.combat!.grid && state.combat!.actionUsed) {
                return collectorResult(collector, `${healer.name} has already used their Action this turn.`);
            }
        }
        // Turns the engine just played (see readyCombatAction) may have settled it.
        const dying = state.dyingPCs?.[target.id];
        if (target.died_at != null || !dying || dying.stable) {
            return collectorResult(collector, `${target.name} no longer needs stabilizing.`);
        }

        let success: boolean;

        if (healer.spell_state?.cantrips?.includes('spare-the-dying')) {
            success = true;
            collector.text(`${healer.name} casts Spare the Dying on ${target.name}.`);
        } else {
            const proficient = isProficientInSkill(healer.class, 'medicine');
            const modifier = getMod(healer.stats, 'wis') + (proficient ? getProficiencyBonus(healer.level || 1) : 0);
            await requestPlayerRoll(ctx, healer, `Medicine check to stabilize ${target.name}`, `1d20 ${signed(modifier)}`, { dc: 10, modifier });
            const r = roll('1d20');
            const guidanceDice = consumeGuidanceBonus(state, healer.id);
            const guidanceBonus = guidanceDice ? roll(guidanceDice).total : 0;
            const total = r.total + modifier + guidanceBonus;
            success = total >= 10;
            const guidanceNote = guidanceBonus > 0 ? ` +${guidanceBonus} (Guidance)` : '';
            collector.text(`${healer.name} attempts Medicine (DC 10${proficient ? ', proficient' : ''}): rolled ${r.total} ${signed(modifier)}${guidanceNote} = ${total}. ${success ? 'SUCCESS' : 'FAIL'}.`);
        }

        if (success) {
            dying.stable = true;
            dying.successes = 0;
            dying.failures = 0;
            collector.add({ type: 'dying_stable', characterId: target.id, name: target.name });
            collector.text(`${target.name} is stabilized — unconscious but no longer dying.`);
        } else {
            collector.text(`${target.name} is still dying.`);
        }

        if (inCombat) {
            const outcome = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: true });
            if (outcome === 'advanced') useAction(ctx);
        }
        db.saveGameState(campaignId, state);

        return collectorResult(collector);
    },
});
