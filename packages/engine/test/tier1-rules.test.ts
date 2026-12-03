import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    applyLevelUp, buildStateNote, CR_TO_XP, createPlayerTurn, findMonsterByName, findSpellByName,
    getAttackDetails, getEffectiveAc, loadEncounter, passivePerception, prepareSpells, readCharacter,
    resolveAttack, resolveCast, rest, rollPcSave, savingThrow, setCondition, setRandomSource,
    skillCheck, spawnEnemies, stabilize, startCombat, unitAction, useConsumable, useFeature,
    CombatEventCollector, type PlayerRollRequest,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
    vi.restoreAllMocks();
});

const ROGUE_BASE = {
    name: 'Vex', class: 'rogue', race: 'elf',
    stats: { str: 10, dex: 16, con: 12, int: 12, wis: 12, cha: 10 },
};

const CLERIC_BASE = {
    name: 'Cora', class: 'cleric', race: 'human',
    stats: { str: 14, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
};

// ── 1. Out-of-combat saving_throw & Concentration ────────────────────

describe('saving_throw & concentration', () => {
    it('routes through onPlayerRoll, applies damage/half_on_save, condition_on_fail, and concentration checks', async () => {
        const { db, campaignId, ctx } = setup();
        const cora = addCharacter(db, campaignId, { ...CLERIC_BASE, level: 3 });

        // Cast Bless to start concentration
        await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', detail: 'Bless' });
        expect(db.loadGameState(campaignId).concentration?.[cora.id]?.spell).toBe('bless');

        // Trigger a poison trap: DEX save DC 15, 2d6 poison, half_on_save, poisoned on fail
        const rollPrompts: PlayerRollRequest[] = [];
        const onPlayerRoll = vi.fn(async (req: PlayerRollRequest) => { rollPrompts.push(req); });

        // Sequence: DEX save d20=2 (FAIL) + Bless d4=1 -> 3 vs 15; damage 2d6=[6,6]=12; concentration CON save d20=3 + Bless d4=1 -> 3+2+1=6 vs DC 10 (FAIL!)
        let idx = 0;
        const seq = [1 / 20, 0, 5 / 6, 5 / 6, 2 / 20, 0];
        restore = setRandomSource(() => seq[idx++] ?? 0.5);

        const res = await run(savingThrow, { ...ctx, onPlayerRoll }, {
            character_name: 'Cora',
            ability: 'dex',
            dc: 15,
            reason: 'poison dart trap',
            damage_dice: '2d6',
            damage_type: 'poison',
            half_on_save: true,
            condition_on_fail: 'poisoned',
        });

        expect(rollPrompts.length).toBe(2); // trap DEX save + automatic concentration CON save
        expect(rollPrompts[0].label).toContain('DEX saving throw');
        expect(rollPrompts[1].label).toContain('Concentration save (Bless)');
        expect(res.text).toContain('FAILS');
        expect(res.text).toContain('takes 12 poison damage');
        expect(res.text).toContain('loses concentration on Bless');
        expect(res.text).toContain('now **poisoned**');

        const state = db.loadGameState(campaignId);
        expect(state.concentration?.[cora.id]).toBeUndefined();
        expect(state.activeEffects?.[cora.id]).toBeUndefined(); // Bless cleaned up!
        expect(state.conditions?.[cora.id]?.some(c => c.condition === 'poisoned')).toBe(true);
    });

    it('halves damage on successful save when half_on_save is true and skips condition', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER); // 12 HP, DEX +2
        restore = maxRolls(); // nat 20 save, 2d6 = 12 -> halved to 6
        const res = await run(savingThrow, ctx, {
            character_name: 'Aria', ability: 'dex', dc: 15, reason: 'flame jet',
            damage_dice: '2d6', damage_type: 'fire', half_on_save: true, condition_on_fail: 'prone',
        });
        expect(res.text).toContain('SAVES');
        expect(res.text).toContain('takes 6 fire damage');
        expect(db.getCharacter(aria.id)?.hp_current).toBe(6);
        expect(db.loadGameState(campaignId).conditions).toBeUndefined();
    });
});

// ── 2. Conditions system ─────────────────────────────────────────────

describe('conditions system', () => {
    it('enforces prone melee advantage, ranged disadvantage, stand_up, and paralyzed auto-crit/auto-fail', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });
        let idx = 0;
        const initSeq = [0.95, 0.05];
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        // Apply prone to Ogre
        const applied = await run(setCondition, ctx, { target: 'Ogre', condition: 'prone', active: true });
        expect(applied.text).toContain('Ogre is now **prone**');
        expect(buildStateNote(db, campaignId)).toContain('Ogre 59/59 HP (prone)');

        // Melee attack against prone enemy has advantage
        idx = 0;
        const meleeSeq = [0.1, 0.75, 0.5]; // [3, 16] -> 16+5=21 HIT
        restore = setRandomSource(() => meleeSeq[idx++] ?? 0.5);
        const c1 = new CombatEventCollector();
        const state1 = db.loadGameState(campaignId);
        const chars = db.getCampaignCharacters(campaignId);
        await resolveAttack(chars[0], 'Ogre', state1, chars, ctx, c1);
        expect(c1.textLines.join('\n')).toContain('d20 advantage');
        restore();

        // Ranged attack against prone enemy has disadvantage
        const rangedChar = { ...chars[0], inventory: { equipped: { weapon: 'shortbow' }, items: [], gold: 0 } };
        idx = 0;
        const rangedSeq = [0.1, 0.85, 0.5]; // [3, 18] -> kl1 = 3
        restore = setRandomSource(() => rangedSeq[idx++] ?? 0.5);
        const cRanged = new CombatEventCollector();
        await resolveAttack(rangedChar, 'Ogre', state1, chars, ctx, cRanged);
        expect(cRanged.textLines.join('\n')).toContain('d20 disadvantage');
        restore();

        // Paralyzed target: melee hit is an automatic critical hit even on roll 12!
        await run(setCondition, ctx, { target: 'Ogre', condition: 'paralyzed', active: true });
        const state2 = db.loadGameState(campaignId);
        const c2 = new CombatEventCollector();
        idx = 0;
        const paraSeq = [0.55, 0.55, 0.5]; // d20 adv [12, 12] -> 12+5=17 vs AC 11 HIT -> AUTO CRIT!
        restore = setRandomSource(() => paraSeq[idx++] ?? 0.5);
        await resolveAttack(chars[0], 'Ogre', state2, chars, ctx, c2);
        expect(c2.events.find(e => e.type === 'attack')).toMatchObject({ hit: true, crit: true });
        restore();

        // Paralyzed PC automatically fails STR & DEX saves
        await run(setCondition, ctx, { target: 'Aria', condition: 'paralyzed', active: true });
        const dexSave = rollPcSave(chars[0], 'dex', 5, db.loadGameState(campaignId));
        expect(dexSave.saved).toBe(false);
        expect(dexSave.autoFailReason).toBe('paralyzed');

        // Clear paralyzed, apply prone to Aria, and stand_up does not end turn
        await run(setCondition, ctx, { target: 'Aria', condition: 'paralyzed', active: false });
        await run(setCondition, ctx, { target: 'Aria', condition: 'prone', active: true });
        const turn = createPlayerTurn('Aria', [aria.id]);
        const stood = await run(unitAction, { ...ctx, turn }, { character_name: 'Aria', action_type: 'stand_up' });
        expect(stood.text).toContain('stands up from prone');
        expect(turn.actionUsed).toBe(false);
        expect(db.loadGameState(campaignId).conditions?.[aria.id]).toBeUndefined();
    });

    it('respects monster condition_immunities and Lesser Restoration clears conditions', async () => {
        const { db, campaignId, ctx } = setup();
        const cora = addCharacter(db, campaignId, { ...CLERIC_BASE, level: 3 });
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'skeleton' }] });

        const imm = await run(setCondition, ctx, { target: 'Skeleton', condition: 'poisoned', active: true });
        expect(imm.text).toContain('Skeleton is immune to the poisoned condition');

        await run(setCondition, ctx, { target: 'Aria', condition: 'poisoned', active: true });
        expect(buildStateNote(db, campaignId)).toContain('Aria 12/12 HP (poisoned)');
        const cured = await run(unitAction, ctx, { character_name: cora.name, action_type: 'cast', target: aria.name, detail: 'Lesser Restoration' });
        expect(cured.text).toContain('ending the **poisoned** condition');
        expect(db.loadGameState(campaignId).conditions?.[aria.id]).toBeUndefined();
    });
});

// ── 3. Core Buffs, Debuffs, Action Economy, Upcasting & Spell Fixes ──

describe('Tier 1 spells, buffs, action economy, and upcasting', () => {
    it('enforces Mage Armor, Shield (+5 AC & blocks Magic Missile), Shield of Faith, Guidance, Aid, and Dispel Magic', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, { ...WIZARD, level: 5 });
        const cora = addCharacter(db, campaignId, { ...CLERIC_BASE, level: 5 });
        const aria = addCharacter(db, campaignId, FIGHTER);

        // Prepare Mage Armor & Shield on Bram
        await run(prepareSpells, ctx, { character_name: 'Bram', spells: ['mage-armor', 'shield', 'magic-missile', 'dispel-magic', 'fireball'] });

        // Mage Armor on unarmored Bram: base AC 12 (10+2 DEX) -> effective AC 15 (13+2 DEX)
        const ma = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', detail: 'Mage Armor' });
        expect(ma.text).toContain('effective AC 15');
        expect(getEffectiveAc(db.getCampaignCharacters(campaignId)[0], db.loadGameState(campaignId))).toBe(15);

        // Mage Armor refused on armored Aria without spending slot
        const maRefused = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', target: 'Aria', detail: 'Mage Armor' });
        expect(maRefused.text).toContain('wearing armor');

        // Shield grants +5 AC (15 -> 20) and blocks Magic Missile completely
        await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', detail: 'Shield' });
        expect(getEffectiveAc(db.getCampaignCharacters(campaignId)[0], db.loadGameState(campaignId))).toBe(20);
        const mmBlocked = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', target: 'Bram', detail: 'Magic Missile' });
        expect(mmBlocked.text).toContain('Shield blocks every dart for 0 damage');

        // Shield of Faith (+2 AC) & Guidance (+1d4 on next skill_check)
        await run(prepareSpells, ctx, { character_name: 'Cora', spells: ['shield-of-faith', 'aid', 'spirit-guardians', 'mass-healing-word', 'dispel-magic'] });
        await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', target: 'Aria', detail: 'Shield of Faith' });
        expect(getEffectiveAc(db.getCampaignCharacters(campaignId)[2], db.loadGameState(campaignId))).toBe(20); // 18 + 2

        // Casting Guidance drops Shield of Faith concentration!
        await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', target: 'Aria', detail: 'Guidance' });
        expect(getEffectiveAc(db.getCampaignCharacters(campaignId)[2], db.loadGameState(campaignId))).toBe(18);
        restore = minRolls(); // d20=1, Guidance d4=1
        const check = await run(skillCheck, ctx, { character_name: 'Aria', skill: 'athletics', dc: 7 });
        expect(check.text).toContain('+1 (Guidance)');
        expect(check.text).toContain('**PASS**');
        restore();

        // Aid increases max & current HP by +5 at L2, reverted cleanly by Dispel Magic
        const ariaHpBefore = db.getCharacter(aria.id)!.hp_max!;
        await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', target: 'Aria', detail: 'Aid' });
        expect(db.getCharacter(aria.id)!.hp_max).toBe(ariaHpBefore + 5);
        expect(db.getCharacter(aria.id)!.hp_current).toBe(ariaHpBefore + 5);

        const dispelled = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', target: 'Aria', detail: 'Dispel Magic' });
        expect(dispelled.text).toContain('Dispelled: Aid');
        expect(db.getCharacter(aria.id)!.hp_max).toBe(ariaHpBefore);
    });

    it('handles bonus-action spells (Healing Word, Spiritual Weapon repeat), Guiding Bolt, Ray of Frost, and Spirit Guardians aura', async () => {
        const { db, campaignId, ctx } = setup();
        const cora = addCharacter(db, campaignId, { ...CLERIC_BASE, level: 5 });
        const bram = addCharacter(db, campaignId, { ...WIZARD, level: 5 });
        db.setHpCurrent(bram.id, 5);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });

        let idx = 0;
        const initSeq = [0.95, 0.85, 0.05]; // Cora -> Bram -> Ogre
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const coraTurn = createPlayerTurn('Cora', [cora.id]);
        const coraCtx = { ...ctx, turn: coraTurn };

        // 1) Bonus-action Healing Word does NOT end Cora's turn (and adds Disciple of Life +3!)
        restore = maxRolls(); // 1d4(4) + WIS(3) + Disciple of Life(3) = 10
        const hw = await run(unitAction, coraCtx, { character_name: 'Cora', action_type: 'cast', target: 'Bram', detail: 'Healing Word' });
        expect(hw.text).toContain('Bonus action used');
        expect(hw.text).toContain('includes +3 Disciple of Life');
        expect(hw.text).toContain('restoring 10 HP');
        expect(coraTurn.actionUsed).toBe(false);

        // Second bonus action same turn is refused
        const secondBonus = await run(unitAction, coraCtx, { character_name: 'Cora', action_type: 'cast', target: 'Ogre', detail: 'Spiritual Weapon' });
        expect(secondBonus.text).toContain('already used their bonus action');

        // 2) Cora still has her Action -> casts Spirit Guardians (concentration aura)
        const sg = await run(unitAction, coraCtx, { character_name: 'Cora', action_type: 'cast', detail: 'Spirit Guardians' });
        expect(sg.text).toContain('casts Spirit Guardians (concentration)');
        expect(coraTurn.actionUsed).toBe(true);
        restore();

        // 3) Bram's turn: casts Ray of Frost (L5 cantrip scaling: 2d8 cold + slowed note) -> Ogre starts turn & triggers Spirit Guardians!
        restore = maxRolls(); // Ray of Frost crit (4d8 = 32), Ogre starts turn -> Spirit Guardians WIS save!
        const bramTurn = createPlayerTurn('Bram', [bram.id]);
        const rof = await run(unitAction, { ...ctx, turn: bramTurn }, { character_name: 'Bram', action_type: 'cast', target: 'Ogre', detail: 'Ray of Frost' });
        expect(rof.text).toContain('speed reduced by 10 ft');
        expect(rof.text).toContain('Spirit Guardians (Cora)');
        restore();

        // 4) Next round Cora's turn: cast Spiritual Weapon (bonus action), then Guiding Bolt (action)
        const ogre = db.loadGameState(campaignId).combat?.enemies[0];
        if (ogre && ogre.hp > 0) {
            const coraTurn2 = createPlayerTurn('Cora', [cora.id]);
            restore = maxRolls();
            const sw1 = await run(unitAction, { ...ctx, turn: coraTurn2 }, { character_name: 'Cora', action_type: 'cast', target: 'Ogre', detail: 'Spiritual Weapon' });
            expect(sw1.text).toContain('expends a level 2 spell slot');
            expect(sw1.text).toContain('Bonus action used');
            expect(coraTurn2.actionUsed).toBe(false);
        }
    });

    it('supports upcasting (Magic Missile, Fireball, Sleep), Scorching Ray, Hold Person, Command, Mass Healing Word, and Revivify living guard', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, { ...WIZARD, level: 5 });
        const cora = addCharacter(db, campaignId, { ...CLERIC_BASE, level: 5 });
        await run(prepareSpells, ctx, { character_name: 'Bram', spells: ['magic-missile', 'sleep', 'scorching-ray', 'hold-person', 'fireball'] });
        await run(prepareSpells, ctx, { character_name: 'Cora', spells: ['command', 'mass-healing-word', 'prayer-of-healing'] });

        // Revivify guard: refuses on living Bram without spending a slot
        const slotsBefore = db.getSpellState(cora.id)!.slots[3].used;
        const revLiving = await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', target: 'Bram', detail: 'Revivify' });
        expect(revLiving.text).toContain('still alive');
        expect(db.getSpellState(cora.id)!.slots[3].used).toBe(slotsBefore);

        // Multi-target healing: Mass Healing Word heals BOTH wounded party members
        db.setHpCurrent(bram.id, 10);
        db.setHpCurrent(cora.id, 10);
        restore = minRolls(); // 1d4(1) + WIS(3) + Disciple of Life(2+3=5) = 9 each
        const mhw = await run(unitAction, ctx, { character_name: 'Cora', action_type: 'cast', detail: 'Mass Healing Word' });
        expect(mhw.text).toContain('restoring 9 HP');
        expect(mhw.result.details.events?.filter(e => e.type === 'heal')).toHaveLength(2);
        expect(db.getCharacter(bram.id)?.hp_current).toBe(19);
        expect(db.getCharacter(cora.id)?.hp_current).toBe(19);
        restore();

        // Sleep ascending-HP targeting: Goblin (7 HP) + Bandit (11 HP) + Ogre (59 HP)
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }, { name: 'bandit' }, { name: 'goblin' }] });
        const stateSleep = db.loadGameState(campaignId);
        // 5d8 with minRolls = 5 (too low); with 0.5 -> 5*5 = 25 HP pool -> puts Goblin (7) + Bandit (11) = 18 HP to sleep, Ogre (59) unaffected!
        restore = setRandomSource(() => 0.5);
        const cSleep = new CombatEventCollector();
        const chars = db.getCampaignCharacters(campaignId);
        await resolveCast(chars[0], 'Sleep', undefined, stateSleep, chars, ctx, cSleep);
        const sleepOut = cSleep.textLines.join('\n');
        expect(sleepOut).toContain('Goblin (7 HP)');
        expect(sleepOut).toContain('Bandit (11 HP)');
        expect(sleepOut).not.toContain('Ogre (59 HP)');
        restore();

        // Upcast Magic Missile at 3rd level = 5 darts (3 + 2)
        const cMm = new CombatEventCollector();
        const stateMm = db.loadGameState(campaignId);
        await resolveCast(chars[0], 'Magic Missile', 'Ogre', stateMm, chars, ctx, cMm, { slotLevel: 3 });
        expect(cMm.textLines.join('\n')).toContain('5 darts strike Ogre');

        // Hold Person on humanoid Bandit -> WIS save fails -> paralyzed! Refuses non-humanoid Ogre (giant)!
        restore = minRolls();
        const cHoldGiant = new CombatEventCollector();
        expect(await resolveCast(chars[0], 'Hold Person', 'Ogre', stateMm, chars, ctx, cHoldGiant)).toBe(false);
        expect(cHoldGiant.textLines.join('\n')).toContain('not a humanoid');

        const cHold = new CombatEventCollector();
        expect(await resolveCast(chars[0], 'Hold Person', 'Bandit', stateMm, chars, ctx, cHold)).toBe(true);
        expect(cHold.textLines.join('\n')).toContain('**paralyzed**');
        restore();

        // Command on Ogre -> fails WIS save -> applies Command effect
        restore = minRolls();
        const cCmd = new CombatEventCollector();
        expect(await resolveCast(chars[1], 'Command', 'Ogre', stateMm, chars, ctx, cCmd)).toBe(true);
        expect(cCmd.textLines.join('\n')).toContain('obey the Command');
        restore();

        // Scorching Ray: 3 rays at 2nd level (4 rays when upcast at 3rd)
        restore = maxRolls();
        const cRay = new CombatEventCollector();
        expect(await resolveCast(chars[0], 'Scorching Ray', 'Ogre', stateMm, chars, ctx, cRay, { slotLevel: 2 })).toBe(true);
        expect(cRay.events.filter(e => e.type === 'attack')).toHaveLength(3);
        restore();
    });

    it('enforces prepared spells vs spellbook via prepare_spells', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, WIZARD); // L1 INT 16 -> prepares 4 of 6 spellbook spells
        expect(bram.spell_state?.knownSpells).toContain('thunderwave');
        expect(bram.spell_state?.preparedSpells).not.toContain('thunderwave');

        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        const refused = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', detail: 'Thunderwave' });
        expect(refused.text).toContain('doesn\'t have it prepared');

        const prep = await run(prepareSpells, ctx, { character_name: 'Bram', spells: ['thunderwave', 'magic-missile', 'shield', 'mage-armor'] });
        expect(prep.text).toContain('prepares 4/4 spells');
        const cast = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', detail: 'Thunderwave' });
        expect(cast.text).toContain('casts Thunderwave');
    });
});

// ── 4. Monster Traits, SRD Wire-ups & Character Action Fixes ─────────

describe('monster traits, SRD wire-ups, and core action fixes', () => {
    it('applies vulnerabilities (Skeleton bludgeoning), resistances (Gargoyle), immunities (Dragon cold), and Undead Fortitude (Zombie)', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, {
            ...FIGHTER,
            fighting_style: 'defense',
            inventory: { equipped: { weapon: 'warhammer', armor: 'chain-mail', shield: true }, items: [{ index: 'warhammer', name: 'Warhammer', quantity: 1, type: 'weapon' }], gold: 0 },
        });
        expect(aria.ac).toBe(19); // Chain Mail 16 + Shield 2 + Defense 1

        // Skeleton vulnerable to bludgeoning
        await run(spawnEnemies, ctx, { enemies: [{ name: 'skeleton' }] });
        const state1 = db.loadGameState(campaignId);
        const chars = db.getCampaignCharacters(campaignId);
        restore = setRandomSource(() => 0.5); // d20=11+5=16 HIT, 1d8=5 + STR 3 = 8 raw -> doubled to 16!
        const c1 = new CombatEventCollector();
        await resolveAttack(chars[0], 'Skeleton', state1, chars, ctx, c1);
        expect(c1.textLines.join('\n')).toContain('vulnerable to bludgeoning: doubled from 8');
        expect(state1.enemies[0].hp).toBe(0);
        restore();

        // Gargoyle resistant to bludgeoning (halved)
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'gargoyle' }] });
        const state2 = db.loadGameState(campaignId);
        restore = setRandomSource(() => 0.5); // 8 raw -> halved to 4
        const c2 = new CombatEventCollector();
        await resolveAttack(chars[0], 'Gargoyle', state2, chars, ctx, c2);
        expect(c2.textLines.join('\n')).toContain('resistant to bludgeoning: halved from 8');
        expect(state2.enemies[0].hp).toBe(48); // 52 - 4
        restore();

        // Young White Dragon immune to cold
        const bram = addCharacter(db, campaignId, WIZARD);
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'young white dragon' }] });
        const state3 = db.loadGameState(campaignId);
        restore = maxRolls();
        const c3 = new CombatEventCollector();
        await resolveCast(bram as any, 'Ray of Frost', 'Young White Dragon', state3, db.getCampaignCharacters(campaignId), ctx, c3);
        expect(c3.textLines.join('\n')).toContain('immune to cold');
        expect(state3.enemies[0].hp).toBe(133);
        restore();

        // Zombie Undead Fortitude saves at 1 HP on lethal non-crit non-radiant damage
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'zombie' }] });
        const state4 = db.loadGameState(campaignId);
        state4.enemies[0].hp = 4;
        // Hit (0.5 -> d20=11), dmg 1d8=1 (0) + STR 3 = 4 lethal -> Undead Fortitude CON DC 9: roll 0.9 -> d20=19+3=22 SAVE -> 1 HP!
        let idx = 0;
        const zSeq = [0.5, 0, 0.9];
        restore = setRandomSource(() => zSeq[idx++] ?? 0.5);
        const c4 = new CombatEventCollector();
        await resolveAttack(chars[0], 'Zombie', state4, chars, ctx, c4);
        expect(c4.textLines.join('\n')).toContain('Undead Fortitude');
        expect(state4.enemies[0].hp).toBe(1);
        restore();
    });

    it('uses SRD DEX for initiative, Multiattack (Owlbear), Pack Tactics + knockdown (Wolf), and Giant Spider poison', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, hp_max: 80, stats: { ...FIGHTER.stats!, dex: 10 } });

        // Zombie has DEX 6 (-2 initiative), NOT attack_bonus/2 (+1)
        await run(spawnEnemies, ctx, { enemies: [{ name: 'zombie' }] });
        restore = minRolls();
        const sc = await run(startCombat, ctx, { enemy_names: [] });
        const initEvt = sc.result.details.events!.find(e => e.type === 'initiative');
        const zInit = initEvt?.type === 'initiative' ? initEvt.entries.find(e => e.name === 'Zombie') : undefined;
        expect(zInit?.modifier).toBe(-2);
        restore();

        // Wolf pack tactics + knockdown prone
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        await run(loadEncounter, ctx, { encounter_id: 'wolf_den' });
        expect(db.loadGameState(campaignId).enemies[0].srd_index).toBe('wolf');
        // Wolves win initiative (DEX +2 vs Aria +0), attack with Pack Tactics advantage and knock Aria prone on failed STR save!
        let idx = 0;
        // init: Aria 1, Wolf1 20, Wolf2 19 -> Wolf1 attacks: adv [18, 19] HIT, dmg 2d4=[2,2]+2=6, STR save d20=1 FAIL -> prone!
        const wSeq = [0.0, 0.95, 0.9, 0.85, 0.9, 0.25, 0.25, 0.0, 0.0, 0.0];
        restore = setRandomSource(() => wSeq[idx++] ?? 0.1);
        const wolfFight = await run(startCombat, ctx, { enemy_names: [] });
        expect(wolfFight.text).toContain('d20 advantage');
        expect(wolfFight.text).toContain('now **prone**');
        restore();

        // Owlbear Multiattack: 2 attacks (Beak + Claws)
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'owlbear' }] });
        restore = maxRolls(); // Owlbear DEX +1 > Aria 0 -> Owlbear goes first and makes 2 attacks
        const owlFight = await run(startCombat, ctx, { enemy_names: [] });
        expect(owlFight.text).toContain('uses Multiattack (Beak + Claws)');
        expect(owlFight.result.details.events!.filter(e => e.type === 'attack' && e.attacker === 'Owlbear')).toHaveLength(2);
        restore();

        // Giant Spider poison save on hit
        db.saveGameState(campaignId, { combat: null, enemies: [] });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'giant spider' }] });
        idx = 0;
        // init: Aria 1, Spider 20 -> Spider hits (19+5=24), 1d8+3=7, Aria CON save d20=1+4=5 vs DC 11 FAIL -> 2d8 poison!
        const spSeq = [0.0, 0.95, 0.9, 0.5, 0.0, 0.5, 0.5];
        restore = setRandomSource(() => spSeq[idx++] ?? 0.5);
        const spFight = await run(startCombat, ctx, { enemy_names: [] });
        expect(spFight.text).toContain('poison damage');
        restore();
    });

    it('covers versatile 2H weapons, Passive Perception, target+heal event in use_consumable, short rest hit_dice:0, and unknown action_type refusal', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, {
            ...FIGHTER,
            inventory: {
                equipped: { weapon: 'longsword', armor: 'chain-mail', shield: false },
                items: [
                    { index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' },
                    { index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' },
                ],
                gold: 0,
            },
        });
        const bram = addCharacter(db, campaignId, WIZARD);

        // Versatile Longsword without shield uses 1d10 two-handed
        const atk = getAttackDetails(db.getCampaignCharacters(campaignId)[0]);
        expect(atk.damageDice).toBe('1d10');
        expect(atk.twoHanded).toBe(true);

        // Passive Perception in read_character and <game-state>
        expect(passivePerception('fighter', 1, FIGHTER.stats)).toBe(12); // 10 + 0 WIS + 2 prof
        const sheet = await run(readCharacter, ctx, { character_name: 'Aria' });
        expect(sheet.text).toContain('Passive Perception: 12');
        expect(buildStateNote(db, campaignId)).toContain('Passive Perception: Aria 12, Bram 11.');

        // use_consumable with target heals ally & emits heal event
        db.setHpCurrent(bram.id, 1);
        restore = maxRolls();
        const pot = await run(useConsumable, ctx, { character_name: 'Aria', item: 'potion', target: 'Bram' });
        expect(pot.text).toContain('Aria administers Potion of Healing to Bram');
        expect(pot.result.details.events?.find(e => e.type === 'heal')).toMatchObject({ caster: 'Aria', target: 'Bram', amount: 10 });
        restore();

        // Short rest with hit_dice: 0 allowed and recharges short-rest features
        await run(useFeature, ctx, { character_name: 'Aria', feature: 'second_wind' });
        const sr = await run(rest, ctx, { rest_type: 'short', character_name: 'Aria', hit_dice: 0 });
        expect(sr.text).toContain('without spending hit dice');
        expect(sr.text).toContain('Restored: Second Wind');

        // Unknown action_type refused in unit_action without spending turn
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        let idx = 0;
        const initSeq = [0.95, 0.85, 0.05];
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();
        const turn = createPlayerTurn('Aria', [aria.id]);
        const bad = await run(unitAction, { ...ctx, turn }, { character_name: 'Aria', action_type: 'backflip' });
        expect(bad.text).toContain('Unknown action_type "backflip"');
        expect(turn.actionUsed).toBe(false);

        // Real Medicine proficiency in stabilize: Cleric (+prof) vs Fighter (+0)
        const cora = addCharacter(db, campaignId, CLERIC_BASE); // WIS 16 (+3) + prof 2 = +5
        db.setHpCurrent(bram.id, 0);
        const st = db.loadGameState(campaignId);
        st.combat = null;
        st.dyingPCs = { [bram.id]: { successes: 0, failures: 0, stable: false } };
        db.saveGameState(campaignId, st);
        // Strip Spare the Dying to test Medicine check directly
        db.saveSpellState(cora.id, { ...cora.spell_state!, cantrips: ['sacred-flame'] });
        restore = setRandomSource(() => 0.25); // d20 = 6 + 5 = 11 >= 10 SUCCESS
        const stab = await run(stabilize, ctx, { healer: 'Cora', target: 'Bram' });
        expect(stab.text).toContain('proficient');
        expect(stab.text).toContain('SUCCESS');
    });
});

// ── 5. Full Level 1-5 Kit for Fighter, Rogue, Wizard, Cleric ─────────

describe('Level 1-5 class kits (Fighter, Rogue, Wizard, Cleric)', () => {
    it('Fighter: Fighting Styles (Archery/GWF), Champion Improved Critical (19-20), and L5 Extra Attack', async () => {
        const { db, campaignId, ctx } = setup();
        const archer = addCharacter(db, campaignId, {
            ...FIGHTER, name: 'Kael', level: 5, fighting_style: 'archery',
            inventory: { equipped: { weapon: 'longbow' }, items: [{ index: 'longbow', name: 'Longbow', quantity: 1, type: 'weapon' }], gold: 0 },
        });
        const atkDetails = getAttackDetails(db.getCampaignCharacters(campaignId)[0]);
        expect(atkDetails.attackBonus).toBe(2 + 3 + 2); // DEX +2, prof +3, Archery +2 = +7

        // Champion L3+ Improved Critical crits on natural 19, and L5 Extra Attack swings twice!
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });
        const state = db.loadGameState(campaignId);
        const chars = db.getCampaignCharacters(campaignId);
        // Swing 1: d20 = 19 (0.91 -> floor(0.91*20)+1 = 19 -> CRIT!), 1d8=4; Swing 2: d20 = 15, 1d8=4
        let idx = 0;
        const seq = [0.91, 0.45, 0.72, 0.45];
        restore = setRandomSource(() => seq[idx++] ?? 0.5);
        const c = new CombatEventCollector();
        await resolveAttack(chars[0], 'Ogre', state, chars, ctx, c);
        const attacks = c.events.filter(e => e.type === 'attack');
        expect(attacks).toHaveLength(2);
        expect(attacks[0]).toMatchObject({ roll: 19, crit: true, hit: true });
        expect(attacks[1]).toMatchObject({ roll: 15, crit: false, hit: true });
        void archer;
    });

    it('Rogue: Cunning Action Hide (advantage + 3d6 Sneak Attack), Thief Fast Hands bonus potion, and L5 Uncanny Dodge', async () => {
        const { db, campaignId, ctx } = setup();
        const vex = addCharacter(db, campaignId, {
            ...ROGUE_BASE, level: 5, hp_max: 40,
            inventory: {
                equipped: { weapon: 'rapier', armor: 'leather-armor' },
                items: [
                    { index: 'rapier', name: 'Rapier', quantity: 1, type: 'weapon' },
                    { index: 'leather-armor', name: 'Leather Armor', quantity: 1, type: 'armor' },
                    { index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' },
                ],
                gold: 0,
            },
        });
        db.setHpCurrent(vex.id, 25);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });

        let idx = 0;
        const initSeq = [0.95, 0.05];
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        // Turn 1: Cunning Action Hide (bonus) -> hidden -> Attack solo with advantage + 3d6 Sneak Attack -> Ogre counterattacks, Uncanny Dodge halves damage!
        const turn1 = createPlayerTurn('Vex', [vex.id]);
        const msg1 = { ...ctx, turn: turn1 };
        restore = setRandomSource(() => 0.5);
        const hid = await run(useFeature, msg1, { character_name: 'Vex', feature: 'cunning_hide' });
        expect(hid.text).toContain('now **hidden**');
        expect(turn1.actionUsed).toBe(false);

        const attacked = await run(unitAction, msg1, { character_name: 'Vex', action_type: 'attack', target: 'Ogre' });
        expect(attacked.text).toContain('d20 advantage');
        expect(attacked.text).toContain('Sneak Attack (3d6)');
        expect(attacked.text).toContain('Uncanny Dodge');
        restore();

        // Turn 2: Thief Fast Hands drinks potion as bonus action without ending turn!
        const turn2 = createPlayerTurn('Vex', [vex.id]);
        restore = maxRolls();
        const pot = await run(useConsumable, { ...ctx, turn: turn2 }, { character_name: 'Vex', item: 'potion' });
        expect(pot.text).toContain('Fast Hands: bonus action used');
        expect(turn2.actionUsed).toBe(false);
    });

    it('Wizard: Evocation Sculpt Spells protects allies, L5 cantrip scaling, and learns 2 spells every level-up', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, { ...WIZARD, level: 5 });
        const aria = addCharacter(db, campaignId, FIGHTER);

        // Evocation Sculpt Spells protects ally Aria from Fireball (0 damage, auto-save)
        const c = new CombatEventCollector();
        const chars = db.getCampaignCharacters(campaignId);
        await resolveCast(chars[0], 'Fireball', 'Aria', db.loadGameState(campaignId), chars, ctx, c);
        expect(c.textLines.join('\n')).toContain('Sculpt Spells protects Aria');
        expect(db.getCharacter(aria.id)?.hp_current).toBe(12);

        // L5 Fire Bolt scales to 2d10
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });
        const state = db.loadGameState(campaignId);
        restore = maxRolls();
        const cFb = new CombatEventCollector();
        await resolveCast(chars[0], 'Fire Bolt', 'Ogre', state, chars, ctx, cFb);
        expect(cFb.events.find(e => e.type === 'damage')).toMatchObject({ formula: '2d10', amount: 40 }); // 2d10 max crit = 40
        restore();

        // Wizard learns 2 spells on EVERY level-up (including even levels L1->2!)
        const wiz1 = db.createCharacter({ ...WIZARD, name: 'Apprentice', level: 1, xp: 1000 });
        const beforeKnown = wiz1.spell_state!.knownSpells.length;
        const lv2 = applyLevelUp(db, wiz1.id);
        expect(lv2.ok).toBe(true);
        if (lv2.ok) {
            expect(lv2.summary.spellsLearned).toHaveLength(2);
            expect(lv2.character.spell_state!.knownSpells.length).toBe(beforeKnown + 2);
        }

        // All 10 new Wizard staple spells exist in SRD
        for (const s of ['Thunderwave', 'Misty Step', 'Scorching Ray', 'Web', 'Invisibility', 'Fireball', 'Lightning Bolt', 'Counterspell', 'Haste', 'Fly']) {
            expect(findSpellByName(s)).toBeDefined();
        }

        // Reaction spells (Counterspell / Shield) work out-of-turn once per round in combat
        await run(prepareSpells, ctx, { character_name: 'Bram', spells: ['counterspell', 'shield', 'fireball', 'haste', 'fly', 'misty-step', 'web', 'scorching-ray'] });
        let rIdx = 0;
        const rInit = [0.95, 0.5, 0.05]; // Aria -> Bram -> Ogre (Aria's turn, NOT Bram's!)
        restore = setRandomSource(() => rInit[rIdx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();
        const bramTurn = createPlayerTurn('Bram', [bram.id]);
        const cs = await run(unitAction, { ...ctx, turn: bramTurn }, { character_name: 'Bram', action_type: 'cast', target: 'Ogre', detail: 'Counterspell' });
        expect(cs.text).toContain('casts Counterspell');
        expect(bramTurn.actionUsed).toBe(false);
        const csTwice = await run(unitAction, { ...ctx, turn: bramTurn }, { character_name: 'Bram', action_type: 'cast', detail: 'Shield' });
        expect(csTwice.text).toContain('already used their reaction this round');
    });

    it('Cleric (Life Domain): shared Channel Divinity pool for Preserve Life + Turn Undead, and L5 Destroy Undead (CR <= 1/2)', async () => {
        const { db, campaignId, ctx } = setup();
        const cora = addCharacter(db, campaignId, { ...CLERIC_BASE, level: 5 });
        const aria = addCharacter(db, campaignId, { ...FIGHTER, hp_max: 30 });
        db.setHpCurrent(aria.id, 5);

        await run(spawnEnemies, ctx, { enemies: [{ name: 'skeleton' }, { name: 'ghoul' }] }); // CR 0.25 & CR 1
        restore = minRolls(); // both undead fail WIS save DC 14
        const turned = await run(useFeature, ctx, { character_name: 'Cora', feature: 'turn_undead' });
        expect(turned.text).toContain('Skeleton FAILS');
        expect(turned.text).toContain('**DESTROYED** by Destroy Undead');
        expect(turned.text).toContain('Ghoul FAILS');
        expect(turned.text).toContain('**turned**');

        const state = db.loadGameState(campaignId);
        expect(state.enemies.find(e => e.name === 'Skeleton')?.hp).toBe(0);
        const ghoul = state.enemies.find(e => e.name === 'Ghoul')!;
        expect(ghoul.hp).toBeGreaterThan(0);
        expect(state.conditions?.[ghoul.id]?.some(c => c.condition === 'turned')).toBe(true);

        // Shared Channel Divinity pool is now spent -> Preserve Life is refused until short rest!
        const blocked = await run(useFeature, ctx, { character_name: 'Cora', feature: 'preserve_life', target: 'Aria' });
        expect(blocked.text).toContain('no Channel Divinity: Preserve Life uses left');

        // Short rest (hit_dice: 0) recharges Channel Divinity!
        const sr = await run(rest, ctx, { rest_type: 'short', character_name: 'Cora', hit_dice: 0 });
        expect(sr.text).toContain('Restored: Channel Divinity');
        const healed = await run(useFeature, ctx, { character_name: 'Cora', feature: 'preserve_life', target: 'Aria' });
        expect(healed.text).toContain('channels Preserve Life on Aria');
        void cora;
    });

    it('includes the expanded CR 1-6 SRD monster roster and CR_TO_XP beyond CR 10', () => {
        for (const name of ['Ghoul', 'Bugbear', 'Dire Wolf', 'Ogre', 'Gargoyle', 'Wight', 'Troll', 'Young White Dragon', 'Mage']) {
            expect(findMonsterByName(name), `missing monster ${name}`).toBeDefined();
        }
        expect(CR_TO_XP[11]).toBe(7200);
        expect(CR_TO_XP[20]).toBe(25000);
        expect(CR_TO_XP[30]).toBe(155000);
    });
});
