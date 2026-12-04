import { afterEach, describe, expect, it } from 'vitest';
import {
    CHARACTER_CREATION_CLASSES, CombatEventCollector, FIGHTING_STYLE_IDS, FIGHTING_STYLE_NOTE,
    createPlayerTurn, getAttackDetails, getClassFeatures, getCreationClass, getFightingStyle,
    readCharacter, resolveAttack, rest, rollPcSave, setRandomSource, skillCheck, spawnEnemies,
    startCombat, suggestStats, unitAction, useFeature,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
});

const BARBARIAN = {
    name: 'Grog',
    race: 'Half-Orc',
    class: 'Barbarian',
    stats: suggestStats('Barbarian'), // STR 15 (+2), CON 14 (+2), DEX 13 (+1), WIS 12 (+1), CHA 10 (+0), INT 8 (-1)
};

describe('Barbarian creation & initialization', () => {
    it('unlocks Barbarian in CHARACTER_CREATION_CLASSES and getCreationClass', () => {
        expect(CHARACTER_CREATION_CLASSES).toContain('Barbarian');
        expect(getCreationClass('barbarian')).toBe('Barbarian');
        expect(getCreationClass(' BARBARIAN ')).toBe('Barbarian');
    });

    it('initializes starting gear, HP, Unarmored Defense AC, and class features', async () => {
        const { db, campaignId, ctx } = setup();
        const grog = addCharacter(db, campaignId, BARBARIAN);

        expect(grog.hp_max).toBe(14); // d12 + CON (+2)
        expect(grog.hp_current).toBe(14);
        expect(grog.ac).toBe(13); // 10 + DEX (+1) + CON (+2)
        expect(grog.spell_state).toBeNull();
        expect(grog.fighting_style).toBeNull();
        expect(grog.inventory?.equipped).toEqual({ weapon: 'greataxe' });
        expect(grog.inventory?.items.map(i => `${i.index}:${i.quantity}`)).toEqual([
            'greataxe:1',
            'handaxe:2',
            'javelin:4',
        ]);
        expect(grog.inventory?.gold).toBe(10);

        expect(getClassFeatures('Barbarian', 1).map(f => f.id)).toEqual(['rage', 'unarmored_defense']);
        expect(getClassFeatures('Barbarian', 2).map(f => f.id)).toEqual(['rage', 'unarmored_defense', 'reckless_attack', 'danger_sense']);
        expect(getClassFeatures('Barbarian', 5).map(f => f.id)).toEqual(['rage', 'unarmored_defense', 'reckless_attack', 'danger_sense', 'extra_attack']);

        const sheet = await run(readCharacter, ctx, { character_name: 'Grog' });
        expect(sheet.text).toContain('AC: 13');
        expect(sheet.text).toContain('Rage (2/2)');
        expect(sheet.text).toContain('Unarmored Defense');
        expect(sheet.text).toContain('Greataxe');

        // Shield stacks with Barbarian Unarmored Defense (10 + DEX + CON + 2 = 15)
        const shielded = db.createCharacter({
            ...BARBARIAN,
            name: 'ShieldGrog',
            inventory: {
                equipped: { weapon: 'handaxe', shield: true },
                items: [
                    { index: 'handaxe', name: 'Handaxe', quantity: 1, type: 'weapon' },
                    { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
                ],
                gold: 10,
            },
        });
        expect(shielded.ac).toBe(15);
    });
});

describe('Barbarian combat features', () => {
    it('applies Rage bonus damage, physical resistance, STR advantage, and recharges on long rest', async () => {
        const { db, campaignId, ctx } = setup();
        const grog = addCharacter(db, campaignId, {
            ...BARBARIAN,
            stats: { str: 16, dex: 14, con: 16, int: 8, wis: 10, cha: 10 }, // STR +3, DEX +2, CON +3 -> AC 15, HP 15
        });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });

        let idx = 0;
        const initSeq = [0.95, 0.05]; // Grog goes first
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const turn = createPlayerTurn('Grog', [grog.id]);
        const turnCtx = { ...ctx, turn };

        // Enter Rage as bonus action — does NOT consume Attack action
        const raged = await run(useFeature, turnCtx, { character_name: 'Grog', feature: 'rage' });
        expect(raged.text).toContain('enters a Rage');
        expect(raged.text).toContain('+2 melee STR damage');
        expect(raged.text).toContain('1/2 uses left until long rest');
        expect(turn.actionUsed).toBe(false);
        expect(db.loadGameState(campaignId).raging).toContain(grog.id);

        // Advantage on STR skill checks while raging
        idx = 0;
        const strSeq = [0.05, 0.85]; // d20 advantage: [2, 18] -> picks 18 + 3 STR + 2 prof = 23
        restore = setRandomSource(() => strSeq[idx++] ?? 0.5);
        const athletics = await run(skillCheck, ctx, { character_name: 'Grog', skill: 'athletics', dc: 15 });
        expect(athletics.text).toContain('advantage');
        expect(athletics.text).toContain('**PASS**');
        restore();

        // Melee STR attack adds +2 Rage damage (Greataxe 1d12 + 3 STR + 2 Rage)
        // Then Ogre counterattacks for bludgeoning damage, which Rage halves!
        // Grog hits: d20=15 (0.7), 1d12=6 (0.45 -> floor(0.45*12)+1 = 6) -> 6+3+2=11 dmg (Ogre 59 -> 48)
        // Ogre hits: d20=18 (0.85) + 6 = 24 vs AC 15 HIT, 2d8=[4,4]+4=12 bludgeoning -> halved to 6 (Grog 15 -> 9)
        idx = 0;
        const fightSeq = [0.7, 0.45, 0.85, 0.45, 0.45];
        restore = setRandomSource(() => fightSeq[idx++] ?? 0.5);
        const atk = await run(unitAction, turnCtx, { character_name: 'Grog', action_type: 'attack', target: 'Ogre' });
        expect(atk.text).toContain('+2 Rage');
        expect(atk.text).toContain('halved');
        expect(db.loadGameState(campaignId).combat?.enemies[0].hp).toBe(48);
        expect(db.getCharacter(grog.id)?.hp_current).toBe(9);
        restore();

        // End combat, then long rest restores Rage uses and clears raging state
        const afterFight = db.loadGameState(campaignId);
        afterFight.combat = null;
        db.saveGameState(campaignId, afterFight);
        const lr = await run(rest, ctx, { rest_type: 'long' });
        expect(lr.text).toContain('long rest');
        expect(db.loadGameState(campaignId).raging).toBeUndefined();
        expect(db.loadGameState(campaignId).featureUses?.[grog.id]).toBeUndefined();
    });

    it('supports Reckless Attack, Danger Sense (L2), and Extra Attack (L5)', async () => {
        const { db, campaignId, ctx } = setup();
        const grog = addCharacter(db, campaignId, {
            ...BARBARIAN,
            level: 5,
            stats: { str: 16, dex: 14, con: 16, int: 8, wis: 10, cha: 10 },
        });
        expect(grog.hp_max).toBe(15 + 4 * 10); // L1: 12+3=15; L2-5: 4*(7+3)=40 -> 55

        // Danger Sense gives advantage on DEX saving throws
        let idx = 0;
        const dexSeq = [0.0, 0.9]; // [1, 19] -> 19 + 2 DEX = 21 vs DC 15
        restore = setRandomSource(() => dexSeq[idx++] ?? 0.5);
        const grogMember = db.getCampaignCharacters(campaignId).find(c => c.id === grog.id)!;
        const save = rollPcSave(grogMember, 'dex', 15, db.loadGameState(campaignId));
        expect(save.saved).toBe(true);
        expect(save.rollMode).toBe('advantage');
        restore();

        // Start combat with an Ogre so Grog can use Reckless Attack + Extra Attack (2 Greataxe swings)
        await run(spawnEnemies, ctx, { enemies: [{ name: 'ogre' }] });
        idx = 0;
        const initSeq = [0.95, 0.05];
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const turn = createPlayerTurn('Grog', [grog.id]);
        const turnCtx = { ...ctx, turn };
        const reckless = await run(useFeature, turnCtx, { character_name: 'Grog', feature: 'reckless_attack' });
        expect(reckless.text).toContain('activates Reckless Attack');
        expect(turn.actionUsed).toBe(false);

        // Resolve attack: 2 swings (Extra Attack) with advantage (Reckless Attack)
        restore = maxRolls();
        const collector = new CombatEventCollector();
        const state = db.loadGameState(campaignId);
        const chars = db.getCampaignCharacters(campaignId);
        await resolveAttack(chars[0], 'Ogre', state, chars, ctx, collector);
        const attacks = collector.events.filter(e => e.type === 'attack');
        expect(attacks).toHaveLength(2);
        expect(collector.textLines.join('\n')).toContain('d20 advantage');
    });
});

describe('Fighter Fighting Style validation and persistence', () => {
    it('validates Fighting Style inputs via getFightingStyle', () => {
        for (const id of FIGHTING_STYLE_IDS) {
            expect(getFightingStyle(id)).toBe(id);
            expect(getFightingStyle(` ${id.toUpperCase()} `)).toBe(id);
        }
        expect(getFightingStyle('Great Weapon Fighting')).toBe('great_weapon_fighting');
        expect(getFightingStyle('two_weapon_fighting')).toBeUndefined();
        expect(getFightingStyle('')).toBeUndefined();
        expect(getFightingStyle(null)).toBeUndefined();
        expect(getFightingStyle(42)).toBeUndefined();
    });

    it('defaults Fighters to dueling, persists explicit styles, derives Defense AC, and rejects invalid values', () => {
        const { db, campaignId } = setup();

        // Omitting fighting_style defaults Fighter to dueling
        const defaultFighter = addCharacter(db, campaignId, FIGHTER);
        expect(defaultFighter.fighting_style).toBe('dueling');
        expect(defaultFighter.ac).toBe(18); // Chain Mail 16 + Shield 2
        expect(db.getCharacter(defaultFighter.id)?.fighting_style).toBe('dueling');
        const duelingAtk = getAttackDetails(db.getCampaignCharacters(campaignId)[0]);
        expect(duelingAtk.damageBonus).toBe(2);
        expect(duelingAtk.fightingStyleNote).toBe('+2 Dueling');

        // Explicit Defense adds +1 AC while wearing armor
        const defender = db.createCharacter({ ...FIGHTER, name: 'Bastion', fighting_style: 'defense' });
        expect(defender.fighting_style).toBe('defense');
        expect(defender.ac).toBe(19);
        expect(db.getCharacter(defender.id)?.fighting_style).toBe('defense');

        // Explicit Archery and Great Weapon Fighting persist cleanly
        const archer = db.createCharacter({ ...FIGHTER, name: 'Vance', fighting_style: 'archery' });
        expect(archer.fighting_style).toBe('archery');
        const gwf = addCharacter(db, campaignId, {
            ...FIGHTER,
            name: 'Hector',
            fighting_style: 'great_weapon_fighting',
            inventory: {
                equipped: { weapon: 'greatsword', armor: 'chain-mail' },
                items: [{ index: 'greatsword', name: 'Greatsword', quantity: 1, type: 'weapon' }],
                gold: 10,
            },
        });
        expect(gwf.fighting_style).toBe('great_weapon_fighting');
        const gwfMember = db.getCampaignCharacters(campaignId).find(c => c.id === gwf.id)!;
        expect(getAttackDetails(gwfMember).rerollLowDamageDice).toBe(true);

        // Invalid fighting_style is rejected on create and update
        expect(() => db.createCharacter({ ...FIGHTER, name: 'Bad', fighting_style: 'bogus' as never })).toThrow(FIGHTING_STYLE_NOTE);
        expect(() => db.updateCharacter(defaultFighter.id, { fighting_style: 'bogus' as never })).toThrow(FIGHTING_STYLE_NOTE);

        // Updating fighting_style recalculates derived AC
        const nowDefense = db.updateCharacter(defaultFighter.id, { fighting_style: 'defense' })!;
        expect(nowDefense.fighting_style).toBe('defense');
        expect(nowDefense.ac).toBe(19);
        const backToArchery = db.updateCharacter(defaultFighter.id, { fighting_style: 'archery' })!;
        expect(backToArchery.fighting_style).toBe('archery');
        expect(backToArchery.ac).toBe(18);

        // Switching class away from Fighter clears fighting_style; switching to Fighter defaults to dueling
        const switchedToBarb = db.updateCharacter(nowDefense.id, { class: 'Barbarian' })!;
        expect(switchedToBarb.fighting_style).toBeNull();
        const switchedBack = db.updateCharacter(switchedToBarb.id, { class: 'Fighter' })!;
        expect(switchedBack.fighting_style).toBe('dueling');
    });
});
