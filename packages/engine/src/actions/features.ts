/**
 * use_feature: active class features (Rage, Reckless Attack, Second Wind,
 * Action Surge, Cunning Action, Arcane Recovery, Channel Divinity: Preserve Life).
 *
 * Passive features (Unarmored Defense, Danger Sense, Sneak Attack, Expertise)
 * apply automatically in AC calculation, combat, and skill checks.
 */
import { Type } from '@sinclair/typebox';
import {
    arcaneRecoveryBudget, destroyUndeadMaxCr, featurePoolId, getClassFeatures, getFeatureDef,
    getFeatureMaxUses, rageDamageBonus, SKILLS, skillModifier,
    type FeatureId,
} from '../class-features';
import { roll } from '../dice';
import { requestPlayerRoll } from '../player-roll';
import { CombatEventCollector } from '../events';
import { abilityModifier, getMod } from '../rules/character';
import { addTurnMovement, canUseReaction, getEffectiveHp, getEffectiveHpMax, healPC, markDisengaged, maybeFinishGridTurn } from '../rules/combat';
import { addCondition, clearAllConditions, clearAllEffectsForTarget, getConditionAbilityCheckDisadvantage, isIncapacitated } from '../rules/effects';
import { syncNpcFromEnemy } from '../rules/npc';
import { getArmor, getMonster, getProficiencyBonus } from '../srd';
import type { CampaignCharacter, GameState } from '../types';
import { findCharacter } from '../util';
import { checkActor, checkCanAct, readyCombatAction, useAction } from './gates';
import { collectorResult, defineAction, NO_CAMPAIGN, textResult, type ActionContext, type ActionResult } from './types';

export type ActiveFeatureKey =
    | 'rage'
    | 'end_rage'
    | 'reckless_attack'
    | 'second_wind'
    | 'action_surge'
    | 'cunning_dash'
    | 'cunning_disengage'
    | 'cunning_hide'
    | 'uncanny_dodge'
    | 'arcane_recovery'
    | 'preserve_life'
    | 'turn_undead';

/** Match a feature name or alias (e.g. "rage", "second wind", "cunning hide", "turn undead") to a canonical key. */
export function matchFeatureKey(raw: string): ActiveFeatureKey | null {
    const q = raw.toLowerCase().trim().replace(/[\s-]+/g, '_');
    if (q === 'rage' || q === 'enter_rage' || q === 'barbarian_rage') return 'rage';
    if (q === 'end_rage' || q === 'stop_rage' || q === 'drop_rage') return 'end_rage';
    if (q === 'reckless_attack' || q === 'reckless') return 'reckless_attack';
    if (q === 'second_wind' || q === 'secondwind') return 'second_wind';
    if (q === 'action_surge' || q === 'actionsurge') return 'action_surge';
    if (q === 'cunning_dash' || q === 'cunning_action_dash' || q === 'bonus_dash') return 'cunning_dash';
    if (q === 'cunning_disengage' || q === 'cunning_action_disengage' || q === 'bonus_disengage') return 'cunning_disengage';
    if (q === 'cunning_hide' || q === 'cunning_action_hide' || q === 'bonus_hide') return 'cunning_hide';
    if (q === 'uncanny_dodge' || q === 'uncannydodge') return 'uncanny_dodge';
    if (q === 'arcane_recovery' || q === 'arcanerecovery') return 'arcane_recovery';
    if (q === 'preserve_life' || q === 'channel_divinity' || q === 'channel_divinity_preserve_life') return 'preserve_life';
    if (q === 'turn_undead' || q === 'channel_divinity_turn_undead' || q === 'destroy_undead') return 'turn_undead';
    return null;
}

function getUses(state: GameState, charId: string, featureId: FeatureId): number {
    const pool = featurePoolId(featureId);
    return state.featureUses?.[charId]?.[pool] ?? state.featureUses?.[charId]?.[featureId] ?? 0;
}

function spendUse(state: GameState, charId: string, featureId: FeatureId): number {
    const pool = featurePoolId(featureId);
    if (!state.featureUses) state.featureUses = {};
    if (!state.featureUses[charId]) state.featureUses[charId] = {};
    const next = (state.featureUses[charId][pool] ?? 0) + 1;
    state.featureUses[charId][pool] = next;
    return next;
}

function checkUses(state: GameState, char: CampaignCharacter, featureId: FeatureId): { ok: true; used: number; max: number | null } | { ok: false; message: string } {
    const def = getFeatureDef(featureId);
    const max = def ? getFeatureMaxUses(def, char.level || 1) : null;
    const used = getUses(state, char.id, featureId);
    if (max != null && used >= max) {
        const restKind = def?.recharge === 'short' ? 'short or long rest' : 'long rest';
        return {
            ok: false,
            message: `${char.name} has no ${def?.name ?? featureId} uses left (${used}/${max}). Take a ${restKind} to recover.`,
        };
    }
    return { ok: true, used, max };
}

function checkClassLevel(char: CampaignCharacter, requiredClass: string, minLevel: number, label: string): string | null {
    const cls = (char.class ?? '').toLowerCase();
    if (cls !== requiredClass) {
        return `${char.name} (${char.class || 'no class'}) doesn't have ${label} — that's a ${requiredClass[0].toUpperCase()}${requiredClass.slice(1)} feature.`;
    }
    const level = char.level || 1;
    if (level < minLevel) {
        return `${char.name} is level ${level}; ${label} unlocks at level ${minLevel}.`;
    }
    return null;
}

/**
 * Resolve a class feature for an already-validated character.
 * Shared by `use_feature` and `unit_action` (when the model passes a feature name as `action_type`).
 */
export async function executeFeatureForCharacter(
    ctx: ActionContext,
    char: CampaignCharacter,
    characters: CampaignCharacter[],
    featureInput: string,
    targetName?: string,
): Promise<ActionResult> {
    const { db, campaignId } = ctx;
    if (!campaignId) return NO_CAMPAIGN;

    let key = matchFeatureKey(featureInput);
    // Disambiguate generic "cunning_action" using `target` / detail when provided.
    if (!key && featureInput.toLowerCase().replace(/[\s-]+/g, '_') === 'cunning_action') {
        const sub = (targetName ?? '').toLowerCase();
        if (sub.includes('disengage')) key = 'cunning_disengage';
        else if (sub.includes('dash')) key = 'cunning_dash';
        else if (sub.includes('hide')) key = 'cunning_hide';
        else return textResult('Specify which Cunning Action to use: "cunning_dash", "cunning_disengage", or "cunning_hide".');
    }

    if (!key) {
        const unlocked = getClassFeatures(char.class, char.level || 1).filter(f => f.kind === 'active');
        const list = unlocked.length
            ? unlocked.map(f => f.name).join(', ')
            : 'none';
        return textResult(`Unknown feature "${featureInput}". Active features for ${char.name}: ${list}.`);
    }

    const state = db.loadGameState(campaignId);
    const inCombat = state.combat?.active ?? false;
    const collector = new CombatEventCollector();
    const level = char.level || 1;

    // ── End Rage ─────────────────────────────────────────────────────
    if (key === 'end_rage') {
        if (inCombat && char.auto_combat) {
            return textResult(`${char.name} is an AI-controlled ally — their combat turns resolve automatically.`);
        }
        if (!state.raging?.includes(char.id)) {
            return textResult(`${char.name} isn't currently raging.`);
        }
        state.raging = state.raging.filter(id => id !== char.id);
        if (state.raging.length === 0) delete state.raging;
        db.saveGameState(campaignId, state);
        return textResult(`${char.name} lets their Rage subside.`);
    }

    // ── Barbarian: Rage (Bonus Action, L1) ───────────────────────────
    if (key === 'rage') {
        const wrong = checkClassLevel(char, 'barbarian', 1, 'Rage');
        if (wrong) return textResult(wrong);
        if (state.raging?.includes(char.id)) return textResult(`${char.name} is already raging!`);
        const armorIdx = char.inventory?.equipped?.armor;
        if (armorIdx && getArmor(armorIdx)?.armor_category === 'Heavy') {
            return textResult(`${char.name} can't Rage while wearing heavy armor (${getArmor(armorIdx)!.name}).`);
        }
        const uses = checkUses(state, char, 'rage');
        if (!uses.ok) return textResult(uses.message);

        if (inCombat) {
            const refused = await readyCombatAction(ctx, state, characters, char, collector);
            if (refused) return refused;
            if (state.combat!.bonusActionUsed) {
                return collectorResult(collector, `${char.name} already used their bonus action this turn.`);
            }
            state.combat!.bonusActionUsed = true;
        }

        const spent = spendUse(state, char.id, 'rage');
        state.raging = [...new Set([...(state.raging ?? []), char.id])];
        db.saveGameState(campaignId, state);

        const bonus = rageDamageBonus(level);
        const rem = uses.max != null ? ` (${uses.max - spent}/${uses.max} uses left until long rest)` : '';
        const turnNote = inCombat ? ` Bonus action used — ${char.name} still has their Action this turn.` : '';
        collector.text(`${char.name} enters a Rage! +${bonus} melee STR damage, resistance to physical damage, and advantage on STR checks & saves.${rem}${turnNote}`);
        return collectorResult(collector);
    }

    // ── Barbarian: Reckless Attack (Free on turn in combat, L2) ──────
    if (key === 'reckless_attack') {
        const wrong = checkClassLevel(char, 'barbarian', 2, 'Reckless Attack');
        if (wrong) return textResult(wrong);
        if (!inCombat) return textResult('Reckless Attack can only be used on your turn in combat.');

        const refused = await readyCombatAction(ctx, state, characters, char, collector);
        if (refused) return refused;
        if (state.combat!.reckless?.includes(char.id)) {
            return collectorResult(collector, `${char.name} is already attacking recklessly this turn.`);
        }

        state.combat!.reckless = [...(state.combat!.reckless ?? []), char.id];
        db.saveGameState(campaignId, state);
        collector.text(`${char.name} activates Reckless Attack! Advantage on melee STR attacks this turn, but attacks against ${char.name} have advantage until their next turn.`);
        return collectorResult(collector);
    }

    // ── Fighter: Second Wind (Bonus Action, L1) ──────────────────────
    if (key === 'second_wind') {
        const wrong = checkClassLevel(char, 'fighter', 1, 'Second Wind');
        if (wrong) return textResult(wrong);
        const uses = checkUses(state, char, 'second_wind');
        if (!uses.ok) return textResult(uses.message);

        if (inCombat) {
            const refused = await readyCombatAction(ctx, state, characters, char, collector);
            if (refused) return refused;
            if (state.combat!.bonusActionUsed) {
                return collectorResult(collector, `${char.name} already used their bonus action this turn.`);
            }
            state.combat!.bonusActionUsed = true;
        }

        await requestPlayerRoll(ctx, char, 'Second Wind healing', `1d10 +${level}`);
        const r = roll('1d10');
        const amount = r.total + level;
        const hpResult = healPC(char, amount, state, ctx, collector);
        const hp = hpResult?.hp ?? getEffectiveHp(char);
        const hpMax = hpResult?.hp_max ?? getEffectiveHpMax(char);
        const spent = spendUse(state, char.id, 'second_wind');
        db.saveGameState(campaignId, state);

        const formula = `1d10+${level}`;
        collector.add({ type: 'heal', caster: char.name, target: char.name, amount, formula, hp, hp_max: hpMax });
        const rem = uses.max != null ? ` (${uses.max - spent}/${uses.max} left until short or long rest)` : '';
        const turnNote = inCombat ? ` Bonus action used — ${char.name} still has their Action this turn.` : '';
        collector.text(`${char.name} uses Second Wind, recovering ${amount} HP (${formula} = ${r.total}+${level}). HP: ${hp}/${hpMax}.${rem}${turnNote}`);
        return collectorResult(collector);
    }

    // ── Fighter: Action Surge (Free on turn in combat, L2) ───────────
    if (key === 'action_surge') {
        const wrong = checkClassLevel(char, 'fighter', 2, 'Action Surge');
        if (wrong) return textResult(wrong);
        if (!inCombat) return textResult('Action Surge can only be used on your turn in combat.');
        const uses = checkUses(state, char, 'action_surge');
        if (!uses.ok) return textResult(uses.message);

        const refused = await readyCombatAction(ctx, state, characters, char, collector);
        if (refused) return refused;
        if (state.combat!.actionSurged?.includes(char.id)) {
            return collectorResult(collector, `${char.name} already has Action Surge active this turn.`);
        }

        const spent = spendUse(state, char.id, 'action_surge');
        state.combat!.actionSurged = [...(state.combat!.actionSurged ?? []), char.id];
        db.saveGameState(campaignId, state);

        const rem = uses.max != null ? ` (${uses.max - spent}/${uses.max} left until short or long rest)` : '';
        collector.text(`${char.name} uses Action Surge! ${char.name} can take an extra Action on this turn.${rem}`);
        return collectorResult(collector);
    }

    // ── Rogue: Cunning Action — Dash / Disengage / Hide (Bonus Action, L2) ──
    if (key === 'cunning_dash' || key === 'cunning_disengage' || key === 'cunning_hide') {
        const wrong = checkClassLevel(char, 'rogue', 2, 'Cunning Action');
        if (wrong) return textResult(wrong);
        if (!inCombat) return textResult('Cunning Action is a combat bonus action.');

        const refused = await readyCombatAction(ctx, state, characters, char, collector);
        if (refused) return refused;
        if (state.combat!.bonusActionUsed) {
            return collectorResult(collector, `${char.name} already used their bonus action this turn.`);
        }

        if (key === 'cunning_hide') {
            const stealthDef = SKILLS.find(s => s.key === 'stealth')!;
            const mod = char.stats ? skillModifier(char.class, level, char.stats, stealthDef).total : 0;
            const armorIdx = char.inventory?.equipped?.armor;
            const armorDis = !!(armorIdx && getArmor(armorIdx)?.stealth_disadvantage);
            const condDis = getConditionAbilityCheckDisadvantage(state, char.id).length > 0;
            const hasDis = armorDis || condDis;
            const dc = state.combat!.enemies.filter(e => e.hp > 0).reduce((max, e) => {
                const m = e.srd_index ? getMonster(e.srd_index) : undefined;
                const pp = 10 + (m ? abilityModifier(m.wis) : 0);
                return Math.max(max, pp);
            }, 10);
            await requestPlayerRoll(ctx, char, 'Cunning Action: Hide (Stealth)', `${hasDis ? '2d20 (disadvantage)' : '1d20'} ${mod >= 0 ? `+${mod}` : mod}`, { dc, modifier: mod });
            const r = hasDis ? roll('2d20kl1') : roll('1d20');
            const total = r.total + mod;
            state.combat!.bonusActionUsed = true;
            if (total >= dc) {
                addCondition(state, char.id, { condition: 'hidden' });
                collector.text(`${char.name} uses Cunning Action to Hide (Stealth ${total} vs Passive Perception ${dc}) — now **hidden** (advantage on next attack)! ${char.name} still has their Action this turn.`);
            } else {
                collector.text(`${char.name} uses Cunning Action to Hide (Stealth ${total} vs Passive Perception ${dc}) — spotted! ${char.name} still has their Action this turn.`);
            }
            db.saveGameState(campaignId, state);
            return collectorResult(collector);
        }

        state.combat!.bonusActionUsed = true;
        let extraNote = '';
        if (key === 'cunning_dash') {
            const added = addTurnMovement(state, characters, char.id);
            if (added > 0) extraNote = ` (+${added} ft, now ${state.combat!.movementRemaining} ft remaining)`;
        } else if (key === 'cunning_disengage') {
            markDisengaged(state, char.id);
        }
        db.saveGameState(campaignId, state);
        const verb = key === 'cunning_dash'
            ? `dashes (movement speed doubled this turn${extraNote})`
            : 'disengages (can move without provoking opportunity attacks)';
        collector.text(`${char.name} uses Cunning Action and ${verb} as a bonus action! ${char.name} still has their Action this turn.`);
        return collectorResult(collector);
    }

    // ── Rogue: Uncanny Dodge (Reaction, L5) ──────────────────────────
    if (key === 'uncanny_dodge') {
        const wrong = checkClassLevel(char, 'rogue', 5, 'Uncanny Dodge');
        if (wrong) return textResult(wrong);
        const ready = canUseReaction(state, char.id);
        return textResult(ready
            ? `${char.name} keeps Uncanny Dodge ready (triggers automatically as a reaction to halve the damage of the next attack that hits ${char.name} this round).`
            : `${char.name} has already used their reaction this round; Uncanny Dodge resets at the start of ${char.name}'s next turn.`);
    }

    // ── Wizard: Arcane Recovery (Out of combat, L1) ──────────────────
    if (key === 'arcane_recovery') {
        const wrong = checkClassLevel(char, 'wizard', 1, 'Arcane Recovery');
        if (wrong) return textResult(wrong);
        if (inCombat) return textResult('Arcane Recovery can only be used out of combat while resting.');
        const uses = checkUses(state, char, 'arcane_recovery');
        if (!uses.ok) return textResult(uses.message);

        const budget = arcaneRecoveryBudget(level);
        const recovered = db.recoverSpellSlots(char.id, budget);
        if (recovered.length === 0) {
            return textResult(`${char.name} has no expended spell slots to recover.`);
        }

        spendUse(state, char.id, 'arcane_recovery');
        db.saveGameState(campaignId, state);
        ctx.onCharacterUpdated?.(char.id);

        const slotList = recovered.map(l => `Level ${l}`).join(', ');
        return textResult(`${char.name} uses Arcane Recovery, restoring spell slot${recovered.length > 1 ? 's' : ''}: ${slotList}. (0/1 left until long rest.)`);
    }

    // ── Cleric: Channel Divinity — Turn Undead / Destroy Undead (Action, L2 / L5) ──
    if (key === 'turn_undead') {
        const wrong = checkClassLevel(char, 'cleric', 2, 'Channel Divinity: Turn Undead');
        if (wrong) return textResult(wrong);
        const uses = checkUses(state, char, 'turn_undead');
        if (!uses.ok) return textResult(uses.message);

        const enemies = (inCombat ? state.combat!.enemies : state.enemies).filter(e => e.hp > 0);
        const undead = enemies.filter(e => {
            const m = e.srd_index ? getMonster(e.srd_index) : undefined;
            return m?.type.toLowerCase() === 'undead';
        });
        if (undead.length === 0) {
            return textResult(`No undead enemies are present to turn. Nothing happened; ${char.name} can still act.`);
        }

        if (inCombat) {
            const refused = await readyCombatAction(ctx, state, characters, char, collector);
            if (refused) return refused;
            if (state.combat!.grid && state.combat!.actionUsed) {
                return collectorResult(collector, `${char.name} has already used their Action this turn.`);
            }
        }

        const wisMod = getMod(char.stats, 'wis');
        const dc = 8 + getProficiencyBonus(level) + wisMod;
        const destroyCr = destroyUndeadMaxCr(level);
        const spent = spendUse(state, char.id, 'turn_undead');
        const rem = uses.max != null ? ` (${uses.max - spent}/${uses.max} Channel Divinity left until short or long rest)` : '';
        collector.text(`${char.name} raises their holy symbol and channels Turn Undead (DC ${dc} WIS save)!${rem}`);

        for (const e of undead) {
            const m = e.srd_index ? getMonster(e.srd_index) : undefined;
            const saveMod = m ? abilityModifier(m.wis) : 0;
            const r = roll('1d20');
            const total = r.total + saveMod;
            const saved = total >= dc;
            collector.add({ type: 'save', target: e.name, ability: 'wis', dc, roll: r.total, modifier: saveMod, total, saved });
            if (saved) {
                collector.text(`${e.name} SAVES (WIS ${total} vs DC ${dc}) and resists Turn Undead.`);
            } else if (destroyCr > 0 && e.cr <= destroyCr) {
                e.hp = 0;
                clearAllConditions(state, e.id);
                clearAllEffectsForTarget(state, e.id);
                collector.add({ type: 'damage', attacker: char.name, target: e.name, spell: 'Destroy Undead', amount: e.hp_max, formula: 'Destroy Undead', hp: 0, hp_max: e.hp_max, killed: true });
                collector.text(`${e.name} FAILS (WIS ${total} vs DC ${dc}) — **DESTROYED** by Destroy Undead (CR ${e.cr} ≤ ${destroyCr})!`);
                syncNpcFromEnemy(state, e, collector);
            } else {
                addCondition(state, e.id, { condition: 'turned', sourceId: char.id, roundsLeft: 10, clearOnDamage: true });
                collector.text(`${e.name} FAILS (WIS ${total} vs DC ${dc}) and is **turned** for 1 minute (flees, cannot attack; damage ends it)!`);
            }
        }

        if (inCombat) {
            const outcome = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: true });
            if (outcome === 'advanced') useAction(ctx);
        }
        db.saveGameState(campaignId, state);
        return collectorResult(collector);
    }

    // ── Cleric: Channel Divinity — Preserve Life (Action, L2) ────────
    const wrong = checkClassLevel(char, 'cleric', 2, 'Channel Divinity: Preserve Life');
    if (wrong) return textResult(wrong);
    const uses = checkUses(state, char, 'preserve_life');
    if (!uses.ok) return textResult(uses.message);

    let target: CampaignCharacter | null = null;
    if (targetName) {
        target = findCharacter(characters, targetName);
        if (!target) return textResult(`Target "${targetName}" not found in the party.`);
    } else {
        // Default to the most wounded living party member below half HP, else self.
        const wounded = characters
            .filter(c => c.died_at == null && getEffectiveHp(c) < Math.floor(getEffectiveHpMax(c) / 2))
            .sort((a, b) => (getEffectiveHp(a) / getEffectiveHpMax(a)) - (getEffectiveHp(b) / getEffectiveHpMax(b)));
        target = wounded[0] ?? char;
    }
    if (target.died_at != null) {
        return textResult(`${target.name} is dead — Preserve Life can't help (needs revivify).`);
    }

    const curHp = getEffectiveHp(target);
    const maxHp = getEffectiveHpMax(target);
    const halfMax = Math.floor(maxHp / 2);
    if (curHp >= halfMax) {
        return textResult(`${target.name} is already at or above half HP (${curHp}/${maxHp}); Preserve Life can only heal up to half max HP (${halfMax}). Nothing happened; ${char.name} can still act.`);
    }

    if (inCombat) {
        const refused = await readyCombatAction(ctx, state, characters, char, collector);
        if (refused) return refused;
        if (state.combat!.grid && state.combat!.actionUsed) {
            return collectorResult(collector, `${char.name} has already used their Action this turn.`);
        }
    }

    const pool = 5 * level;
    const healed = Math.min(pool, halfMax - curHp);
    const hpResult = healPC(target, healed, state, ctx, collector);
    const newHp = hpResult?.hp ?? Math.min(maxHp, curHp + healed);
    const spent = spendUse(state, char.id, 'preserve_life');

    collector.add({ type: 'heal', caster: char.name, target: target.name, amount: healed, formula: `${healed}`, hp: newHp, hp_max: maxHp });
    const rem = uses.max != null ? ` (${uses.max - spent}/${uses.max} left until short or long rest)` : '';
    collector.text(`${char.name} channels Preserve Life on ${target.name}, restoring ${healed} HP. ${target.name} HP: ${newHp}/${maxHp}.${rem}`);

    if (inCombat) {
        const outcome = await maybeFinishGridTurn(state, characters, ctx, collector, { spentAction: true });
        if (outcome === 'advanced') useAction(ctx);
    }
    db.saveGameState(campaignId, state);
    return collectorResult(collector);
}

export const useFeature = defineAction({
    name: 'use_feature',
    label: 'Use Class Feature',
    description: 'Activate a character\'s class feature: Barbarian "rage" (bonus action, L1), "end_rage", "reckless_attack" (L2); Fighter "second_wind" (bonus action, L1), "action_surge" (L2); Rogue "cunning_dash" / "cunning_disengage" / "cunning_hide" (bonus action, L2), "uncanny_dodge" (reaction, L5); Wizard "arcane_recovery" (out of combat, L1); Cleric "preserve_life" / "turn_undead" (action, shared Channel Divinity pool, L2). Bonus-action and free features do NOT end the character\'s turn.',
    parameters: Type.Object({
        character_name: Type.String({ description: 'Character using the feature' }),
        feature: Type.String({ description: 'Feature name: "rage", "end_rage", "reckless_attack", "second_wind", "action_surge", "cunning_dash", "cunning_disengage", "cunning_hide", "uncanny_dodge", "arcane_recovery", "preserve_life", or "turn_undead"' }),
        target: Type.Optional(Type.String({ description: 'Optional target character name (used by preserve_life)' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const characters = db.getCampaignCharacters(campaignId);
        const char = findCharacter(characters, params.character_name);
        if (!char) return textResult(`Character "${params.character_name}" not found.`);

        const notTheirs = checkActor(ctx, char);
        if (notTheirs) return notTheirs;
        const cannot = checkCanAct(char);
        if (cannot) return cannot;
        if (isIncapacitated(db.loadGameState(campaignId), char.id)) {
            return textResult(`${char.name} is incapacitated and cannot use class features.`);
        }

        return executeFeatureForCharacter(ctx, char, characters, params.feature, params.target);
    },
});
