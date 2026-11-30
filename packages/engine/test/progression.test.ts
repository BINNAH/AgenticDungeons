import { afterEach, describe, expect, it } from 'vitest';
import {
    applyLevelUp, awardXp, buildStateNote, canLevelUp, createPlayerTurn, describeLevelGains,
    isAsiLevel, levelForXp, levelUp, readCharacter, spellSlotsForLevel, startCombat,
    spawnEnemies, xpForLevel, xpForNextLevel, xpProgress,
    type CreateCharacterInput,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

const ROGUE: CreateCharacterInput = {
    name: 'Pip', class: 'rogue', race: 'halfling',
    stats: { str: 10, dex: 16, con: 12, int: 14, wis: 10, cha: 10 },
};

const CLERIC: CreateCharacterInput = {
    name: 'Sera', class: 'cleric', race: 'dwarf',
    stats: { str: 14, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
};

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
});

describe('progression helpers', () => {
    it('computes 5e SRD XP thresholds, progress, and level-up readiness', () => {
        expect(xpForLevel(1)).toBe(0);
        expect(xpForLevel(2)).toBe(300);
        expect(xpForLevel(5)).toBe(6500);
        expect(xpForLevel(20)).toBe(355000);
        expect(xpForNextLevel(1)).toBe(300);
        expect(xpForNextLevel(20)).toBeNull();

        expect(levelForXp(0)).toBe(1);
        expect(levelForXp(299)).toBe(1);
        expect(levelForXp(300)).toBe(2);
        expect(levelForXp(900)).toBe(3);
        expect(levelForXp(500000)).toBe(20);

        expect(canLevelUp(1, 299)).toBe(false);
        expect(canLevelUp(1, 300)).toBe(true);
        expect(canLevelUp(20, 500000)).toBe(false);

        expect(xpProgress(1, 150)).toMatchObject({
            level: 1, current: 150, levelFloor: 0, nextThreshold: 300, needed: 150, pct: 50, canLevelUp: false,
        });
        expect(xpProgress(2, 600)).toMatchObject({
            level: 2, current: 600, levelFloor: 300, nextThreshold: 900, needed: 300, pct: 50, canLevelUp: false,
        });
        expect(xpProgress(1, 350)).toMatchObject({
            needed: 0, pct: 100, canLevelUp: true,
        });
        expect(xpProgress(20, 355000)).toMatchObject({
            nextThreshold: null, needed: 0, pct: 100, canLevelUp: false,
        });
    });

    it('identifies class-specific ASI levels accurately', () => {
        expect(isAsiLevel('wizard', 4)).toBe(true);
        expect(isAsiLevel('wizard', 6)).toBe(false);
        expect(isAsiLevel('fighter', 6)).toBe(true);
        expect(isAsiLevel('fighter', 14)).toBe(true);
        expect(isAsiLevel('rogue', 10)).toBe(true);
        expect(isAsiLevel('cleric', 10)).toBe(false);
        expect(isAsiLevel('cleric', 19)).toBe(true);
    });

    it('provides 5e spell slots through level 20 for full, half, and warlock casters', () => {
        expect(spellSlotsForLevel('wizard', 1)).toEqual({ 1: 2 });
        expect(spellSlotsForLevel('wizard', 5)).toEqual({ 1: 4, 2: 3, 3: 2 });
        expect(spellSlotsForLevel('wizard', 20)).toEqual({ 1: 4, 2: 3, 3: 3, 4: 3, 5: 3, 6: 2, 7: 2, 8: 1, 9: 1 });

        expect(spellSlotsForLevel('paladin', 1)).toBeNull();
        expect(spellSlotsForLevel('paladin', 2)).toEqual({ 1: 2 });
        expect(spellSlotsForLevel('ranger', 5)).toEqual({ 1: 4, 2: 2 });

        expect(spellSlotsForLevel('warlock', 1)).toEqual({ 1: 1 });
        expect(spellSlotsForLevel('warlock', 3)).toEqual({ 2: 2 });
        expect(spellSlotsForLevel('warlock', 11)).toEqual({ 5: 3 });

        expect(spellSlotsForLevel('fighter', 5)).toBeNull();
    });

    it('previews level gains including features, scaling, proficiency, and slots', () => {
        const fighter2 = describeLevelGains('fighter', 1, 2);
        expect(fighter2.newFeatures.map(f => f.id)).toEqual(['action_surge']);
        expect(fighter2.scalingNotes).toContain('Second Wind: 1d10+1 → 1d10+2');

        const rogue3 = describeLevelGains('rogue', 2, 3);
        expect(rogue3.scalingNotes).toContain('Sneak Attack: 1d6 → 2d6');

        const cleric5 = describeLevelGains('cleric', 4, 5);
        expect(cleric5.proficiencyChange).toEqual({ from: 2, to: 3 });
        expect(cleric5.slotChanges).toEqual([{ spellLevel: 3, from: 0, to: 2 }]);
    });

    it('starts higher-level characters at their level XP floor and recalculates HP on manual level edit', () => {
        const { db } = setup();
        const vet = db.createCharacter({ name: 'Vet', class: 'fighter', level: 3, stats: FIGHTER.stats });
        expect(vet.xp).toBe(900);
        expect(vet.hp_max).toBe(28); // 10+2 + 2*(6+2)

        const bumped = db.updateCharacter(vet.id, { level: 4 });
        expect(bumped?.hp_max).toBe(36); // 10+2 + 3*(6+2)
        expect(bumped?.hp_current).toBe(36);
    });
});

describe('award_xp action', () => {
    it('awards quest XP to every living party member, skips dead ones, and flags level-up readiness', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const lyra = addCharacter(db, campaignId, WIZARD);
        const fallen = addCharacter(db, campaignId, ROGUE);
        db.addXp(aria.id, 250);
        db.markCharacterDead(fallen.id);

        const updated: string[] = [];
        const { text } = await run(awardXp, { ...ctx, onCharacterUpdated: id => updated.push(id) }, {
            amount: 50,
            reason: 'Returning the stolen supplies to Millhaven',
        });

        expect(db.getCharacter(aria.id)?.xp).toBe(300);
        expect(db.getCharacter(lyra.id)?.xp).toBe(50);
        expect(db.getCharacter(fallen.id)?.xp).toBe(0);
        expect(updated).toEqual([aria.id, lyra.id]);
        expect(text).toContain('+50 XP each');
        expect(text).toContain('Aria (Lv 1): 300/300 XP — **ready for level 2!**');
        expect(text).toContain('Skipped fallen: Pip');
        expect(text).toContain('Level up ready: Aria (ready for level 2)');
    });

    it('splits an XP pool evenly across the party when split=true', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const lyra = addCharacter(db, campaignId, WIZARD);

        const { text } = await run(awardXp, ctx, {
            amount: 150,
            reason: 'Negotiating past the goblin patrol',
            split: true,
        });

        expect(db.getCharacter(aria.id)?.xp).toBe(75);
        expect(db.getCharacter(lyra.id)?.xp).toBe(75);
        expect(text).toContain('+75 XP each');
    });

    it('awards XP to a single named character', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);

        const { text } = await run(awardXp, ctx, {
            amount: 100,
            reason: 'Clever riddle solution',
            character_name: 'Bram',
        });

        expect(db.getCharacter(aria.id)?.xp).toBe(0);
        expect(db.getCharacter(bram.id)?.xp).toBe(100);
        expect(text).toContain('Awarded **+100 XP** to **Bram**');
    });
});

describe('level_up action and rules', () => {
    it('refuses when XP is insufficient, in combat, dead, or at max level', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);

        const tooLow = await run(levelUp, ctx, { character_name: 'Aria' });
        expect(tooLow.text).toContain("doesn't have enough XP");
        expect(tooLow.text).toContain('0/300 XP');

        // Give enough XP, then test combat block
        db.addXp(aria.id, 300);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        await run(startCombat, ctx, { enemy_names: ['goblin'] });
        const inCombat = await run(levelUp, ctx, { character_name: 'Aria' });
        expect(inCombat.text).toContain("Can't level up during combat");

        // End combat cleanly, test dead block
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        db.markCharacterDead(aria.id);
        const dead = await run(levelUp, ctx, { character_name: 'Aria' });
        expect(dead.text).toContain('dead');

        // Max level block
        const archmage = db.createCharacter({ name: 'Merlin', class: 'wizard', level: 20, stats: WIZARD.stats });
        db.addCharacterToCampaign(campaignId, archmage.id);
        const maxed = await run(levelUp, ctx, { character_name: 'Merlin' });
        expect(maxed.text).toContain('already at max level');
    });

    it('levels up with average HP, unlocks level 2 features, and preserves missing HP delta', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER); // L1 Fighter, CON 14 (+2), HP 12/12
        db.modifyHp(aria.id, -4); // Wounded: 8/12 HP
        db.addXp(aria.id, 300);

        const { text } = await run(levelUp, ctx, { character_name: 'Aria', hp_method: 'average' });
        const after = db.getCharacter(aria.id)!;

        // d10 avg = 6 + 2 CON = +8 HP -> 16/20 HP (not a free full heal!)
        expect(after.level).toBe(2);
        expect(after.hp_max).toBe(20);
        expect(after.hp_current).toBe(16);
        expect(text).toContain('Level 2 Fighter');
        expect(text).toContain('+8 (fixed d10 avg (6) +2 CON)');
        expect(text).toContain('16/20 HP');
        expect(text).toContain('Action Surge');
    });

    it('levels up with rolled HP using pinned engine dice', async () => {
        const { db, campaignId, ctx } = setup();
        const pip = addCharacter(db, campaignId, ROGUE); // L1 Rogue, d8, CON 12 (+1), HP 9/9
        db.addXp(pip.id, 300);

        restore = maxRolls(); // 1d8 rolls 8 + 1 CON = +9 HP
        const { text } = await run(levelUp, ctx, { character_name: 'Pip', hp_method: 'roll' });
        const after = db.getCharacter(pip.id)!;

        expect(after.level).toBe(2);
        expect(after.hp_max).toBe(18);
        expect(after.hp_current).toBe(18);
        expect(text).toContain('rolled 1d8 (8) +1 CON');
        expect(text).toContain('Cunning Action');
    });

    it('enforces minimum +1 HP per level even with negative CON and min roll', () => {
        const { db } = setup();
        const frail = db.createCharacter({
            name: 'Frail',
            class: 'wizard',
            level: 1,
            stats: { str: 8, dex: 10, con: 6, int: 16, wis: 10, cha: 10 }, // CON -2
        });
        db.addXp(frail.id, 300);

        restore = minRolls(); // 1d6 rolls 1 - 2 = -1 -> clamped to +1 HP
        const outcome = applyLevelUp(db, frail.id, { hpMethod: 'roll' });
        expect(outcome.ok).toBe(true);
        if (!outcome.ok) return;
        expect(outcome.summary.hpGained).toBe(1);
        expect(outcome.character.hp_max).toBe((frail.hp_max ?? 0) + 1);
    });

    it('upgrades caster spell slots, preserves expended slots, and auto-learns newly unlocked spells', async () => {
        const { db, campaignId, ctx } = setup();
        const sera = addCharacter(db, campaignId, CLERIC); // L1 Cleric: { 1: { max: 2, used: 0 } }
        db.useSpellSlot(sera.id, 1); // 1/2 used
        db.addXp(sera.id, 950); // Enough for L2 and L3!

        // L1 -> L2: 1st-level slots 2 -> 3, preserves 1 used, unlocks Preserve Life
        const lv2 = await run(levelUp, ctx, { character_name: 'Sera' });
        const at2 = db.getCharacter(sera.id)!;
        expect(at2.level).toBe(2);
        expect(at2.spell_state?.slots[1]).toEqual({ max: 3, used: 1 });
        expect(lv2.text).toContain('Channel Divinity: Preserve Life');
        expect(lv2.text).toContain('ready for level 3 too!');

        // L2 -> L3: 1st-level slots 3 -> 4, unlocks 2nd-level slots (2), learns 2nd-level cleric spells
        const lv3 = await run(levelUp, ctx, { character_name: 'Sera' });
        const at3 = db.getCharacter(sera.id)!;
        expect(at3.level).toBe(3);
        expect(at3.spell_state?.slots[1]).toEqual({ max: 4, used: 1 });
        expect(at3.spell_state?.slots[2]).toEqual({ max: 2, used: 0 });
        expect(at3.spell_state?.knownSpells).toContain('spiritual-weapon');
        expect(lv3.text).toContain('Lv 2: 2 new');
        expect(lv3.text).toContain('Spiritual Weapon');
    });

    it('grants spellcasting to half-casters (Paladin) reaching level 2 and validates explicit spell picks', async () => {
        const { db } = setup();
        const pal = db.createCharacter({ name: 'Roland', class: 'paladin', level: 1, stats: FIGHTER.stats });
        expect(pal.spell_state).toBeNull();
        db.addXp(pal.id, 300);

        const outcome = applyLevelUp(db, pal.id);
        expect(outcome.ok).toBe(true);
        if (!outcome.ok) return;
        expect(outcome.character.spell_state?.slots[1]).toEqual({ max: 2, used: 0 });
        expect(outcome.character.spell_state?.knownSpells).toContain('bless');

        // Explicit spell validation: reject spell not on wizard list or too high level
        const wiz = db.createCharacter({ name: 'Lyra', class: 'wizard', level: 1, stats: WIZARD.stats });
        db.addXp(wiz.id, 300);
        const badClass = applyLevelUp(db, wiz.id, { newSpells: ['cure-wounds'] });
        expect(badClass.ok).toBe(false);
        const badLevel = applyLevelUp(db, wiz.id, { newSpells: ['hold-person'] }); // Lv 2 spell at Lv 2 Wizard
        expect(badLevel.ok).toBe(false);

        const goodPick = applyLevelUp(db, wiz.id, { newSpells: ['detect-magic'], newCantrips: ['light'] });
        expect(goodPick.ok).toBe(true);
        if (!goodPick.ok) return;
        expect(goodPick.character.spell_state?.knownSpells).toContain('detect-magic');
        expect(goodPick.character.spell_state?.cantrips).toContain('light');
    });

    it('handles ASI at level 4 with validation, retroactive CON HP, and derived AC updates', async () => {
        const { db, campaignId, ctx } = setup();
        const rogue = db.createCharacter({
            name: 'Vex',
            class: 'rogue',
            level: 3,
            stats: { str: 10, dex: 17, con: 13, int: 12, wis: 10, cha: 10 }, // DEX +3, CON +1, Leather Armor -> AC 14
        });
        db.addCharacterToCampaign(campaignId, rogue.id);
        db.addXp(rogue.id, 1800); // 900 + 1800 = 2700 XP (level 4 threshold)

        // Missing ASI asks the player
        const missing = await run(levelUp, ctx, { character_name: 'Vex' });
        expect(missing.text).toContain('Ability Score Improvement');
        expect(missing.text).toContain('Ask Vex\'s player');

        // Invalid total rejected
        const badTotal = await run(levelUp, ctx, { character_name: 'Vex', ability_increases: { dex: 1 } });
        expect(badTotal.text).toContain('requires exactly +2');

        // Valid +1 DEX (17->18, mod +3->+4, AC 14->15) and +1 CON (13->14, mod +1->+2, +3 retroactive HP!)
        const hpBefore = rogue.hp_max!;
        const { text } = await run(levelUp, ctx, {
            character_name: 'Vex',
            hp_method: 'average',
            ability_increases: { dex: 1, con: 1 },
        });
        const after = db.getCharacter(rogue.id)!;
        expect(after.level).toBe(4);
        expect(after.stats?.dex).toBe(18);
        expect(after.stats?.con).toBe(14);
        expect(after.ac).toBe(15);
        // d8 avg (5) + new CON (+2) + 3 retroactive HP = +10 HP!
        expect(after.hp_max).toBe(hpBefore + 10);
        expect(text).toContain('DEX +1, CON +1');
        expect(text).toContain('+ 3 retroactive CON HP');
        expect(text).toContain('Armor Class:** 14 → **15**');
    });

    it('gates level_up by PlayerTurn for PCs while allowing DM to level up AI allies (with auto-ASI)', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        const ally = db.createCharacter({ name: 'Doran', class: 'fighter', level: 3, stats: FIGHTER.stats });
        db.addCharacterToCampaign(campaignId, ally.id);
        db.setAutoCombat(campaignId, ally.id, true);

        db.addXp(bram.id, 300);
        db.addXp(ally.id, 1800); // 900 + 1800 = 2700 XP (L4 ASI!)

        const ariaTurn = createPlayerTurn('Aria', [aria.id]);
        const gated = await run(levelUp, { ...ctx, turn: ariaTurn }, { character_name: 'Bram' });
        expect(gated.text).toContain("Can't act for Bram");

        // AI ally can level up during Aria's turn and auto-picks ASI!
        const allyRes = await run(levelUp, { ...ctx, turn: ariaTurn }, { character_name: 'Doran' });
        expect(db.getCharacter(ally.id)?.level).toBe(4);
        expect(db.getCharacter(ally.id)?.stats?.str).toBe(18); // 16 + 2 from Fighter priority
        expect(allyRes.text).toContain('STR +2');
    });

    it('surfaces level-up readiness in <game-state> and read_character', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        db.addXp(aria.id, 300);

        const note = buildStateNote(db, campaignId);
        expect(note).toContain('Aria 12/12 HP (level 2 ready)');

        const sheet = await run(readCharacter, ctx, { character_name: 'Aria' });
        expect(sheet.text).toContain('XP: 300/300 (ready for level 2!)');
    });
});
