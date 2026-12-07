import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    addCampaignDir, buildStateNote, buildSystemPrompt, createPlayerTurn, dmActions, DM_SYSTEM_PROMPT, dropItem, equipItem, getCampaignTemplate,
    giveItem, listCampaignTemplates, loadEncounter, MAX_NOTES, moveTo, parseNpcDecision, readCharacter, rest, rollDice,
    sceneNote, setRandomSource, skillCheck, spawnEnemies, stabilize, takeItem, tradeWithNpc, unitAction,
    useConsumable, useFeature,
    type ActionContext,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
});

function inGoblinCave() {
    const s = setup();
    s.db.saveGameState(s.campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
    return s;
}

describe('action definitions', () => {
    it('have unique names and object parameter schemas (usable as MCP tools)', () => {
        const names = dmActions.map(a => a.name);
        expect(new Set(names).size).toBe(names.length);
        for (const a of dmActions) {
            expect(a.parameters.type).toBe('object');
            expect(a.description.length).toBeGreaterThan(20);
        }
        expect(dmActions.map(a => a.name)).toEqual([
            'read_character', 'skill_check', 'saving_throw', 'roll_dice', 'move_to', 'unit_action', 'combat_move', 'end_turn', 'use_feature',
            'set_condition', 'prepare_spells', 'start_combat',
            'load_encounter', 'spawn_enemies', 'equip_item', 'take_item', 'give_item', 'drop_item',
            'rest', 'use_consumable', 'stabilize', 'award_xp', 'level_up', 'trade_with_npc', 'set_npc_disposition', 'scene_note', 'update_quest', 'call_vote',
        ]);
    });
});

describe('read_character / skill_check', () => {
    it('reads a sheet by partial name', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const { text } = await run(readCharacter, ctx, { character_name: 'ar' });
        expect(text).toMatch(/# Aria/);
        expect(text).toMatch(/HP: 12\/12 \| AC: 18/);
        expect(text).toMatch(/STR 16\(\+3\)/);
    });

    it('passes on a natural 20 and fails on a natural 1', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        restore = maxRolls();
        expect((await run(skillCheck, ctx, { character_name: 'Aria', skill: 'athletics', dc: 15 })).text).toMatch(/PASS[\s\S]*Natural 20/);
        restore();
        restore = minRolls();
        expect((await run(skillCheck, ctx, { character_name: 'Aria', skill: 'stealth', dc: 5 })).text).toMatch(/FAIL/);
    });

    it('explains unknown skills', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const { text } = await run(skillCheck, ctx, { character_name: 'Aria', skill: 'juggling', dc: 10 });
        expect(text).toMatch(/Unknown skill "juggling". Valid: athletics/);
    });

    it('adds class proficiency bonus on proficient skills only', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER); // level 1 (+2 prof), STR 16 (+3), DEX 14 (+2)
        restore = minRolls(); // d20 = 1
        // Fighter is proficient in Athletics: 1 + (3 + 2) = 6
        const ath = await run(skillCheck, ctx, { character_name: 'Aria', skill: 'athletics', dc: 6 });
        expect(ath.text).toContain('d20: 1 +5 = **6** vs DC 6');
        expect(ath.text).toContain('**PASS**');
        expect(ath.text).toContain('Proficient (+2 proficiency bonus included).');

        // Fighter is not proficient in Stealth and wears Chain Mail (stealth disadvantage): 1 + 2 = 3
        const stealth = await run(skillCheck, ctx, { character_name: 'Aria', skill: 'stealth', dc: 5 });
        expect(stealth.text).toContain('d20 disadvantage (Chain Mail): [1, 1] → 1 +2 = **3** vs DC 5');
        expect(stealth.text).not.toContain('Proficient');
    });
});

describe('move_to and the campaign map', () => {
    it('moves along connections only', async () => {
        const { ctx } = inGoblinCave();
        const first = await run(moveTo, ctx, { location: 'millhaven' });
        expect(first.text).toMatch(/## Millhaven/);
        expect(first.text).toMatch(/Elder Maren/);
        expect(first.text).toMatch(/\*\*Exits:\*\* Forest Trail/);

        const blocked = await run(moveTo, ctx, { location: 'wolf den' });
        expect(blocked.text).toMatch(/Can't reach Wolf Den from Millhaven/);
    });

    it('limits the party to one move per player message', async () => {
        const { ctx } = inGoblinCave();
        const turn = createPlayerTurn('Aria', []);
        const message: ActionContext = { ...ctx, turn };

        await run(moveTo, message, { location: 'millhaven' });
        expect(turn.moved).toBe(true);
        expect((await run(moveTo, message, { location: 'forest trail' })).text).toMatch(/already moved once this turn/);

        const nextMessage: ActionContext = { ...ctx, turn: createPlayerTurn('Aria', []) };
        expect((await run(moveTo, nextMessage, { location: 'forest trail' })).text).toMatch(/## Forest Trail/);
    });

    it('walking into an ambush uses up the message\'s action', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-ambush-'));
        try {
            writeFileSync(join(dir, 'ambush.json'), JSON.stringify({
                id: 'ambush_test', name: 'Ambush', description: 'A test.', level_range: [1, 1], setting: 'A road',
                npcs: [], quest: { id: 'q', name: 'Q', description: '', giver: '', objectives: [], rewards: { gold: 0, xp_bonus: 0, description: '' } },
                locations: [
                    { id: 'road', name: 'Road', type: 'wilderness', description: 'A quiet road.', connections: ['pass'] },
                    { id: 'pass', name: 'Pass', type: 'wilderness', description: 'A narrow pass.', connections: ['road'],
                      encounter: { id: 'e', enemies: [{ name: 'Goblin', srd_index: 'goblin' }], description: 'Goblins leap out!', aggro: true } },
                ],
                dm_guidance: '',
            }));
            addCampaignDir(dir);

            const { db, campaignId, ctx } = setup();
            const aria = addCharacter(db, campaignId, FIGHTER);
            db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'ambush_test', currentLocationId: 'road', visitedLocations: ['road'] });

            restore = maxRolls(); // Aria wins initiative (ties go to PCs)
            const turn = createPlayerTurn('Aria', [aria.id]);
            const moved = await run(moveTo, { ...ctx, turn }, { location: 'pass' });
            expect(moved.text).toMatch(/Enemies attack on sight/);
            expect(db.loadGameState(campaignId).combat?.active).toBe(true);
            expect(turn.actionUsed).toBe(true);

            // Aria won initiative, but the player declared movement, not an attack
            const attack = await run(unitAction, { ...ctx, turn }, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
            expect(attack.text).toMatch(/already used/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('spawns an aggro encounter with a sneak option instead of starting combat', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });
        await run(moveTo, ctx, { location: 'forest trail' });
        const { text } = await run(moveTo, ctx, { location: 'cave entrance' });
        expect(text).toMatch(/Stealth DC 14 to sneak past/);
        const state = db.loadGameState(campaignId);
        expect(state.enemies.map(e => [e.name, e.srd_index, e.hp])).toEqual([['Goblin Lookout', 'goblin', 7]]);
        expect(state.combat).toBeNull();
    });

    it('keeps enemies scoped to their location when retreating to an already-visited room', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });
        await run(moveTo, ctx, { location: 'forest trail' });
        await run(moveTo, ctx, { location: 'cave entrance' });
        expect(db.loadGameState(campaignId).enemies).toHaveLength(1);

        // Retreating to already-visited Forest Trail leaves the goblin at the cave entrance
        await run(moveTo, ctx, { location: 'forest trail' });
        expect(db.loadGameState(campaignId).enemies).toEqual([]);
        expect(buildStateNote(db, campaignId)).not.toContain('Goblin Lookout');

        // Returning to Cave Entrance restores the goblin still waiting there
        const returned = await run(moveTo, ctx, { location: 'cave entrance' });
        expect(returned.text).toContain('**Enemies still here:**');
        expect(returned.text).toContain('Goblin Lookout');
        expect(db.loadGameState(campaignId).enemies.map(e => e.name)).toEqual(['Goblin Lookout']);
    });
});

describe('loot and inventory', () => {
    it('takes template loot once', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });

        expect((await run(takeItem, ctx, { character_name: 'Aria', item: 'dagger' })).text).toMatch(/Aria takes Dagger/);
        expect(db.getCharacter(aria.id)?.inventory?.items.find(i => i.index === 'dagger')?.quantity).toBe(1);

        expect((await run(takeItem, ctx, { character_name: 'Aria', item: 'dagger' })).text).toMatch(/isn't in the loot here/);
        expect((await run(takeItem, ctx, { character_name: 'Aria', item: 'coin purse' })).text).toMatch(/\+5gp/);
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(15);
    });

    it('gives gold and items between party members', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);

        await run(giveItem, ctx, { from_character: 'Aria', to_character: 'Bram', item: 'gold', quantity: 4 });
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(6);
        expect(db.getCharacter(bram.id)?.inventory?.gold).toBe(14);

        // Giving away the equipped shield unequips it and lowers AC
        const { text } = await run(giveItem, ctx, { from_character: 'Aria', to_character: 'Bram', item: 'shield' });
        expect(text).toMatch(/shield lowered/);
        expect(db.getCharacter(aria.id)?.ac).toBe(16);
    });

    it('only lets the speaker move their own gear around', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        const message: ActionContext = { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) };

        expect((await run(equipItem, message, { character_name: 'Aria', item_name: 'unequip shield' })).text).toMatch(/Can't act for Aria/);
        expect((await run(giveItem, message, { from_character: 'Aria', to_character: 'Bram', item: 'gold' })).text).toMatch(/Can't act for Aria/);
        expect((await run(giveItem, message, { from_character: 'Bram', to_character: 'Aria', item: 'gold', quantity: 1 })).text).toMatch(/Bram gives 1gp/);
    });

    it('equips and unequips', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, WIZARD);
        expect((await run(equipItem, ctx, { character_name: 'Bram', item_name: 'dagger' })).text).toMatch(/stows Quarterstaff and equips Dagger/);
        expect(db.getCharacter(bram.id)?.inventory?.equipped.weapon).toBe('dagger');
        await run(equipItem, ctx, { character_name: 'Bram', item_name: 'unequip weapon' });
        expect(db.getCharacter(bram.id)?.inventory?.equipped.weapon).toBeUndefined();
    });

    it('drops gear where the story put it, and it stays there until someone takes it', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });
        await run(moveTo, ctx, { location: 'forest_trail' });

        // Throwing the sword into the bushes: out of her hands and her inventory, onto the trail.
        const { text } = await run(dropItem, ctx, { character_name: 'Aria', item: 'longsword', where: 'in the blackberry bushes' });
        expect(text).toBe('Aria drops Longsword in the blackberry bushes. (Longsword unequipped) It stays here until someone takes it.');
        const inv = db.getCharacter(aria.id)!.inventory!;
        expect(inv.equipped.weapon).toBeUndefined();
        expect(inv.items.find(i => i.index === 'longsword')).toBeUndefined();
        expect(buildStateNote(db, campaignId)).toContain('Loot here: Longsword (in the blackberry bushes).');

        // It stays on the trail: gone from the state in town, listed again on return.
        await run(moveTo, ctx, { location: 'millhaven' });
        expect(buildStateNote(db, campaignId)).not.toContain('Longsword');
        expect((await run(moveTo, ctx, { location: 'forest_trail' })).text).toContain('- Longsword (in the blackberry bushes)');

        expect((await run(takeItem, ctx, { character_name: 'Aria', item: 'sword' })).text).toBe('Aria takes Longsword.\nNothing else to take here.');
        expect(db.getCharacter(aria.id)!.inventory!.items.find(i => i.index === 'longsword')?.quantity).toBe(1);
        expect(buildStateNote(db, campaignId)).not.toContain('Loot here');
    });

    it('drops one at a time, never gold, only for the speaker, and works without a map', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, {
            ...FIGHTER,
            inventory: { equipped: {}, items: [{ index: 'dagger', name: 'Dagger', quantity: 3, type: 'weapon' }], gold: 10 },
        });
        const bram = addCharacter(db, campaignId, WIZARD);
        const bramSpeaks: ActionContext = { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) };

        expect((await run(dropItem, ctx, { character_name: 'Aria', item: 'dagger' })).text).toBe('Aria drops Dagger. It stays here until someone takes it.');
        await run(dropItem, ctx, { character_name: 'Aria', item: 'dagger' });
        expect(db.getCharacter(aria.id)!.inventory!.items[0].quantity).toBe(1);
        expect(buildStateNote(db, campaignId)).toContain('Loot here: Dagger ×2.');

        expect((await run(dropItem, ctx, { character_name: 'Aria', item: 'gold' })).text).toMatch(/Gold can't be dropped/);
        expect((await run(dropItem, ctx, { character_name: 'Aria', item: 'dagger', quantity: 5 })).text).toMatch(/only has 1 Dagger/);
        expect((await run(dropItem, bramSpeaks, { character_name: 'Aria', item: 'dagger' })).text).toMatch(/Can't act for Aria/);

        // Anyone can pick up what's on the ground.
        expect((await run(takeItem, bramSpeaks, { character_name: 'Bram', item: 'Dagger ×2' })).text).toBe('Bram takes 2× Dagger.\nNothing else to take here.');
        expect(db.getCharacter(bram.id)!.inventory!.items.find(i => i.index === 'dagger')?.quantity).toBe(3);
    });

    it('drinks a potion: heals and uses it up', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, {
            ...FIGHTER,
            inventory: { equipped: {}, items: [{ index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' }], gold: 0 },
        });
        db.modifyHp(aria.id, -11);
        restore = maxRolls();
        const { text } = await run(useConsumable, ctx, { character_name: 'Aria', item: 'potion' });
        expect(text).toMatch(/10 HP recovered. HP: 11\/12/);
        expect(db.getCharacter(aria.id)?.inventory?.items).toHaveLength(0);
    });
});

describe('scene notes', () => {
    it('records lasting facts for a location or everywhere, and removes them when untrue', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });

        expect((await run(sceneNote, ctx, { add: 'The well rope is cut' })).text).toBe('Noted #1 (here, at Millhaven): The well rope is cut.');
        expect((await run(sceneNote, ctx, { add: 'Elder Maren owes Aria a favor.', everywhere: true })).text).toBe('Noted #2 (everywhere): Elder Maren owes Aria a favor.');
        let note = buildStateNote(db, campaignId);
        expect(note).toContain('Notes here: #1 The well rope is cut.');
        expect(note).toContain('Notes: #2 Elder Maren owes Aria a favor.');

        // Location notes stay behind; notes for everywhere travel with the party.
        await run(moveTo, ctx, { location: 'forest_trail' });
        note = buildStateNote(db, campaignId);
        expect(note).not.toContain('well rope');
        expect(note).toContain('Notes: #2 Elder Maren');
        expect((await run(moveTo, ctx, { location: 'millhaven' })).text).toContain('**Notes here:** #1 The well rope is cut.');

        // Remove and replace in one call; ids aren't reused.
        expect((await run(sceneNote, ctx, { remove: [1, 9], add: 'The well rope is mended.' })).text)
            .toBe('Removed #1. No note #9. Noted #3 (here, at Millhaven): The well rope is mended.');
        expect(buildStateNote(db, campaignId)).toContain('Notes here: #3 The well rope is mended.');
    });

    it('keeps notes short and few, and lists them when asked', async () => {
        const { ctx } = setup();
        expect((await run(sceneNote, ctx, { add: 'x'.repeat(201) })).text).toMatch(/one short sentence/);
        for (let i = 0; i < MAX_NOTES; i++) await run(sceneNote, ctx, { add: `Fact ${i}` });
        expect((await run(sceneNote, ctx, { add: 'One too many' })).text).toMatch(/already 12 notes here\. Remove ones/);
        expect((await run(sceneNote, ctx, { add: 'Still fine', everywhere: true })).text).toBe('Noted #13 (everywhere): Still fine.');
        expect((await run(sceneNote, ctx, {})).text).toMatch(/^Notes: #1 Fact 0\. #2 Fact 1\./);
    });
});

describe('roll_dice', () => {
    it('rolls free dice and explains bad notation', async () => {
        const { ctx } = setup();
        restore = maxRolls();
        expect((await run(rollDice, ctx, { formula: '2d6+3', reason: 'wandering monsters' })).text).toMatch(/wandering monsters[\s\S]*Total: 15/);
        expect((await run(rollDice, ctx, { formula: 'banana' })).text).toContain('Use dice notation like 1d20');
    });
});

describe('rest', () => {
    it('long rest restores HP and spell slots', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, WIZARD);
        db.modifyHp(bram.id, -5);
        db.useSpellSlot(bram.id, 1);
        await run(rest, ctx, { rest_type: 'long' });
        expect(db.getHpCurrent(bram.id)).toBe(7);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);
    });

    it('short rest spends hit dice until none are left', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        db.modifyHp(aria.id, -11);
        restore = maxRolls();
        expect((await run(rest, ctx, { rest_type: 'short', character_name: 'Aria' })).text).toMatch(/12 HP recovered. HP: 12\/12/);
        expect((await run(rest, ctx, { rest_type: 'short', character_name: 'Aria' })).text).toMatch(/no hit dice left/);
    });

    it('long rest clears dying state so old death-save failures do not come back', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        db.setHpCurrent(aria.id, 0);
        db.saveGameState(campaignId, { combat: null, enemies: [], dyingPCs: { [aria.id]: { successes: 0, failures: 2, stable: true } } });

        await run(rest, ctx, { rest_type: 'long' });
        expect(db.getHpCurrent(aria.id)).toBe(12);
        expect(db.loadGameState(campaignId).dyingPCs?.[aria.id]).toBeUndefined();
    });

    it('rests do not heal permanently dead characters', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        db.setHpCurrent(aria.id, 0);
        db.markCharacterDead(aria.id);

        const long = await run(rest, ctx, { rest_type: 'long' });
        expect(long.text).toMatch(/Aria: dead — rest can't help/);
        expect(db.getHpCurrent(aria.id)).toBe(0);

        const short = await run(rest, ctx, { rest_type: 'short', character_name: 'Aria' });
        expect(short.text).toMatch(/Aria is dead/);
        expect(db.getHpCurrent(aria.id)).toBe(0);
    });

    it('short rest on a dying character brings them back and clears death saves', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        db.setHpCurrent(aria.id, 0);
        db.saveGameState(campaignId, { combat: null, enemies: [], dyingPCs: { [aria.id]: { successes: 1, failures: 2, stable: true } } });

        restore = maxRolls();
        const { text } = await run(rest, ctx, { rest_type: 'short', character_name: 'Aria' });
        expect(text).toMatch(/regains consciousness/);
        expect(db.loadGameState(campaignId).dyingPCs?.[aria.id]).toBeUndefined();
    });

    it('is refused during combat', async () => {
        const { db, campaignId, ctx } = setup();
        db.saveGameState(campaignId, { combat: { active: true, round: 1, initiative: [], currentTurn: 0, enemies: [], log: [] }, enemies: [] });
        expect((await run(rest, ctx, { rest_type: 'long' })).text).toMatch(/Cannot rest during combat/);
    });
});

describe('stabilize', () => {
    it('stabilizes a dying ally with a Medicine check', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        addCharacter(db, campaignId, WIZARD);
        db.setHpCurrent(aria.id, 0);
        db.saveGameState(campaignId, { combat: null, enemies: [], dyingPCs: { [aria.id]: { successes: 0, failures: 1, stable: false } } });

        restore = maxRolls();
        const { text } = await run(stabilize, ctx, { healer: 'Bram', target: 'Aria' });
        expect(text).toMatch(/SUCCESS/);
        expect(db.loadGameState(campaignId).dyingPCs?.[aria.id]).toEqual({ successes: 0, failures: 0, stable: true });
    });
});

describe('NPC interactions', () => {
    it('includes template NPC descriptions and dialogue cues in the DM system prompt', () => {
        const { db, campaignId } = inGoblinCave();
        const campaign = db.getCampaign(campaignId)!;
        const prompt = buildSystemPrompt(db, campaign, db.getCampaignCharacters(campaignId));
        expect(prompt).toContain('## NPCs');
        expect(prompt).toContain('**Elder Maren** (quest giver)');
        expect(prompt).toContain('*quest_offer*');
        expect(prompt).toContain('**Brin the Smith** (merchant)');
    });

    it('transfers items and gold between PCs and NPCs in both directions', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        const aria = addCharacter(db, campaignId, FIGHTER); // 10gp, shield equipped (AC 18)
        const bram = addCharacter(db, campaignId, WIZARD);
        await run(moveTo, ctx, { location: 'millhaven' });

        // PC → NPC: Aria gives gold and her equipped shield to Brin
        const toNpcGold = await run(giveItem, ctx, { from_character: 'Aria', to_character: 'Brin', item: 'gold', quantity: 3 });
        expect(toNpcGold.text).toContain('Aria gives 3gp to Brin the Smith.');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(7);
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith?.gold).toBe(43);

        const toNpcItem = await run(giveItem, ctx, { from_character: 'Aria', to_character: 'Brin', item: 'shield' });
        expect(toNpcItem.text).toContain('shield lowered');
        expect(db.getCharacter(aria.id)?.ac).toBe(16);

        // PlayerTurn still gates giving away another player's gear to an NPC
        const blocked = await run(giveItem, { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) }, {
            from_character: 'Aria', to_character: 'Brin', item: 'gold', quantity: 1,
        });
        expect(blocked.text).toMatch(/Can't act for Aria/);

        // NPC → PC: Elder Maren pays her 50gp quest reward, then has no more gold to pay again
        const reward = await run(giveItem, ctx, { from_character: 'Elder Maren', to_character: 'Aria', item: 'gold', quantity: 50 });
        expect(reward.text).toContain('Elder Maren gives 50gp to Aria.');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(57);
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.gold).toBe(0);

        const broke = await run(giveItem, ctx, { from_character: 'Elder Maren', to_character: 'Aria', item: 'gold', quantity: 10 });
        expect(broke.text).toMatch(/only has 0gp/);
    });

    it('browses, buys from, and sells to merchants with SRD pricing', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        const aria = addCharacter(db, campaignId, {
            ...FIGHTER,
            inventory: {
                equipped: { weapon: 'longsword', armor: 'chain-mail', shield: true },
                items: [
                    { index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' },
                    { index: 'chain-mail', name: 'Chain Mail', quantity: 1, type: 'armor' },
                    { index: 'shield', name: 'Shield', quantity: 1, type: 'shield' },
                ],
                gold: 10,
            },
        });
        await run(moveTo, ctx, { location: 'millhaven' });

        const browse = await run(tradeWithNpc, ctx, { action: 'browse', character_name: 'Aria', npc: 'Brin' });
        expect(browse.text).toContain('Brin the Smith');
        expect(browse.text).toContain('Dagger ×2: 2gp');
        expect(browse.text).toContain('Potion Of Healing ×2: 50gp');

        // Too expensive
        const tooExpensive = await run(tradeWithNpc, ctx, { action: 'buy', character_name: 'Aria', npc: 'Brin', item: 'longsword' });
        expect(tooExpensive.text).toContain('Aria has 10gp, but Longsword costs 15gp');

        // Buy a dagger (2gp)
        const bought = await run(tradeWithNpc, ctx, { action: 'buy', character_name: 'Aria', npc: 'Brin', item: 'dagger' });
        expect(bought.text).toContain('Aria buys Dagger from Brin the Smith for 2gp.');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(8);
        expect(db.getCharacter(aria.id)?.inventory?.items.find(i => i.index === 'dagger')?.quantity).toBe(1);
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith?.gold).toBe(42);

        // Sell equipped shield (10gp market → 5gp sell) unequips shield and updates AC
        const sold = await run(tradeWithNpc, ctx, { action: 'sell', character_name: 'Aria', npc: 'Brin', item: 'shield' });
        expect(sold.text).toContain('Aria sells Shield to Brin the Smith for 5gp');
        expect(sold.text).toContain('shield lowered');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(13);
        expect(db.getCharacter(aria.id)?.ac).toBe(16);
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith?.gold).toBe(37);

        // Non-merchants don't buy gear
        const notMerchant = await run(tradeWithNpc, ctx, { action: 'sell', character_name: 'Aria', npc: 'Elder Maren', item: 'dagger' });
        expect(notMerchant.text).toMatch(/isn't a merchant/);
    });
});

describe('encounters', () => {
    it.each([
        { action: spawnEnemies, params: { enemies: [{ name: 'Wolf' }] }, enemy: 'Wolf' },
        { action: loadEncounter, params: { encounter_id: 'skeleton_guard' }, enemy: 'Skeleton' },
    ])('$action.name refuses during combat and works again once it ends', async ({ action, params, enemy }) => {
        const { db, campaignId, ctx } = setup();
        try {
            const aria = addCharacter(db, campaignId, FIGHTER);
            await run(loadEncounter, ctx, { encounter_id: 'goblin_ambush' });
            const state = db.loadGameState(campaignId);
            const goblin = { ...state.enemies[0], hp: 1 };
            state.combat = {
                active: true, round: 3, currentTurn: 1,
                initiative: [
                    { id: aria.id, name: aria.name, type: 'pc', initiative: 20 },
                    { id: goblin.id, name: goblin.name, type: 'npc', initiative: 10 },
                ],
                enemies: [goblin], log: ['The goblin is wounded.'],
            };
            db.saveGameState(campaignId, state);

            // No PlayerTurn: the protection also applies to MCP game masters.
            const blocked = await run(action, ctx, params);
            expect(blocked.text).toMatch(/can't .* while combat is active/i);
            expect(blocked.text).toMatch(/wait until combat ends/i);
            expect(db.loadGameState(campaignId)).toEqual(state);

            state.combat.active = false;
            db.saveGameState(campaignId, state);
            await run(action, ctx, params);
            expect(db.loadGameState(campaignId).enemies.some(e => e.name === enemy)).toBe(true);
        } finally {
            db.close();
        }
    });

    it('lists and loads canned encounters with SRD stats', async () => {
        const { db, campaignId, ctx } = setup();
        expect((await run(loadEncounter, ctx, { encounter_id: 'list' })).text).toMatch(/goblin_ambush/);
        await run(loadEncounter, ctx, { encounter_id: 'goblin ambush' });
        expect(db.loadGameState(campaignId).enemies[0]).toMatchObject({ name: 'Goblin', hp: 7, ac: 15 });
    });

    it('spawns improvised NPCs using humanoid SRD statblocks and custom display_name', async () => {
        const { db, campaignId, ctx } = setup();
        const { text } = await run(spawnEnemies, ctx, {
            enemies: [
                { name: 'Commoner', display_name: 'Farmer Garrett' },
                { name: 'Guard', display_name: 'Millhaven Watchman', count: 2 },
            ],
        });
        expect(text).toContain('Farmer Garrett');
        expect(text).toContain('Millhaven Watchman 1');
        expect(text).toContain('Millhaven Watchman 2');
        const enemies = db.loadGameState(campaignId).enemies;
        expect(enemies.map(e => [e.name, e.srd_index, e.hp, e.ac])).toEqual([
            ['Farmer Garrett', 'commoner', 4, 10],
            ['Millhaven Watchman 1', 'guard', 11, 16],
            ['Millhaven Watchman 2', 'guard', 11, 16],
        ]);
    });

    it('adds successive spawns without replacing existing enemies or reusing their names', async () => {
        const { db, campaignId, ctx } = setup();
        try {
            await run(spawnEnemies, ctx, { enemies: [{ name: 'Guard' }] });
            const state = db.loadGameState(campaignId);
            state.enemies[0].hp = 3;
            db.saveGameState(campaignId, state);
            const original = state.enemies[0];

            const { text } = await run(spawnEnemies, ctx, { enemies: [{ name: 'Guard' }] });
            const enemies = db.loadGameState(campaignId).enemies;
            expect(enemies[0]).toEqual(original);
            expect(enemies[1]).toMatchObject({ name: 'Guard 2', hp: 11, srd_index: 'guard' });
            expect(enemies[1].id).not.toBe(original.id);
            expect(text).toContain('Added 1 enemy. 2 enemies now in the scene');
            expect(text).toContain('Guard: HP 3');
            expect(text).toContain('Guard 2: HP 11');
        } finally {
            db.close();
        }
    });

    it('keeps custom names unique across groups and repeated calls', async () => {
        const { db, campaignId, ctx } = setup();
        try {
            const params = { enemies: [{ name: 'Guard', count: 2, display_name: 'Millhaven Militia' }] };
            await run(spawnEnemies, ctx, params);
            const { text } = await run(spawnEnemies, ctx, params);
            expect(db.loadGameState(campaignId).enemies.map(e => e.name)).toEqual([
                'Millhaven Militia 1', 'Millhaven Militia 2', 'Millhaven Militia 3', 'Millhaven Militia 4',
            ]);
            expect(text).toContain('Added 2 enemies. 4 enemies now in the scene');
        } finally {
            db.close();
        }
    });

    it('rejects malformed names without partially spawning a batch and gives a usable retry example', async () => {
        const { db, campaignId, ctx } = setup();
        try {
            await run(spawnEnemies, ctx, { enemies: [{ name: 'Wolf' }] });
            const before = db.loadGameState(campaignId);
            const { text, result } = await run(spawnEnemies, ctx, {
                enemies: [{ name: 'Guard' }, { name: 'Guard, count: 2, display_name: "Millhaven Militia"}]</parameter' }],
            });
            expect(result.details.refused).toBe(true);
            expect(text).toContain('No enemies added');
            expect(text).toContain('separate fields');
            expect(text).toContain('no XML markup');
            expect(db.loadGameState(campaignId)).toEqual(before);

            const example = JSON.parse(text.match(/Example: (\{.*\})\./)![1]);
            await run(spawnEnemies, ctx, example);
            expect(db.loadGameState(campaignId).enemies.map(e => e.name)).toEqual([
                'Wolf', 'Millhaven Militia 1', 'Millhaven Militia 2',
            ]);
        } finally {
            db.close();
        }
    });

    it.each([
        { enemies: [] },
        { enemies: [{ name: ' ' }] },
        { enemies: [{ name: 'Guard', count: 0 }] },
        { enemies: [{ name: 'Guard', count: -1 }] },
        { enemies: [{ name: 'Guard', count: 1.5 }] },
    ])(
        'refuses empty spawns and invalid counts without changing the scene ($enemies)', async ({ enemies }) => {
            const { db, campaignId, ctx } = setup();
            try {
                const before = db.loadGameState(campaignId);
                const { result } = await run(spawnEnemies, ctx, { enemies });
                expect(result.details.refused).toBe(true);
                expect(db.loadGameState(campaignId)).toEqual(before);
            } finally {
                db.close();
            }
        },
    );
});

describe('campaign templates', () => {
    it('loads the bundled campaign', () => {
        expect(listCampaignTemplates().map(t => t.id)).toContain('goblin_cave');
    });

    it('picks up campaigns from extra folders', () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-campaigns-'));
        try {
            writeFileSync(join(dir, 'tiny.json'), JSON.stringify({
                id: 'tiny_test', name: 'Tiny', description: 'A test.', level_range: [1, 1], setting: 'Nowhere',
                npcs: [], quest: { id: 'q', name: 'Q', description: '', giver: '', objectives: [], rewards: { gold: 0, xp_bonus: 0, description: '' } },
                locations: [{ id: 'room', name: 'Room', type: 'building', description: 'A room.', connections: [] }],
                dm_guidance: '',
            }));
            addCampaignDir(dir);
            expect(getCampaignTemplate('tiny_test')?.name).toBe('Tiny');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
        expect(getCampaignTemplate('tiny_test')).toBeUndefined();
    });
});

describe('class features, skills, and rest recharge', () => {
    it('read_character lists proficient skills, save proficiencies, and active feature uses', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, {
            name: 'Poopman', race: 'Human', class: 'Barbarian', level: 1,
            stats: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
        });
        const before = (await run(readCharacter, ctx, { character_name: 'Poopman' })).text;
        expect(before).toContain('AC: 13'); // Unarmored Defense: 10 + 1 DEX + 2 CON
        expect(before).toContain('Save Proficiencies: STR, CON');
        expect(before).toContain('Athletics +4');
        expect(before).toContain('Rage (2/2)');

        await run(useFeature, ctx, { character_name: 'Poopman', feature: 'rage' });
        const during = (await run(readCharacter, ctx, { character_name: 'Poopman' })).text;
        expect(during).toContain('[RAGING]');
        expect(during).toContain('Rage (1/2) [ACTIVE]');
    });

    it('applies Rogue Expertise and Barbarian Rage advantage to skill checks', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, {
            name: 'Vex', race: 'Elf', class: 'Rogue', level: 1,
            stats: { str: 10, dex: 16, con: 12, int: 12, wis: 10, cha: 14 },
        });
        addCharacter(db, campaignId, {
            name: 'Grog', race: 'Human', class: 'Barbarian', level: 1,
            stats: { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 10 },
        });

        restore = minRolls(); // d20 = 1; DEX +3 + double prof +4 = +7 -> total 8
        const stealth = (await run(skillCheck, ctx, { character_name: 'Vex', skill: 'stealth', dc: 8 })).text;
        expect(stealth).toContain('d20: 1 +7 = **8**');
        expect(stealth).toContain('Expertise (+4 double proficiency bonus included)');
        expect(stealth).toContain('**PASS**');
        restore();

        // Rage gives advantage on STR/Athletics checks: [2, 18] -> 18 + 5 = 23
        await run(useFeature, ctx, { character_name: 'Grog', feature: 'rage' });
        const seq = [0.06, 0.86];
        let i = 0;
        restore = setRandomSource(() => seq[i++] ?? 0.5);
        const ath = (await run(skillCheck, ctx, { character_name: 'Grog', skill: 'athletics', dc: 20 })).text;
        expect(ath).toContain('d20 advantage (Rage): [2, 18] → 18 +5 = **23**');
        expect(ath).toContain('**PASS**');
    });

    it('short rest recharges short-rest features and long rest recharges all features and clears Rage', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const grog = addCharacter(db, campaignId, {
            name: 'Grog', race: 'Human', class: 'Barbarian', level: 1,
            stats: { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 10 },
        });
        db.setHpCurrent(aria.id, 4);

        restore = minRolls();
        await run(useFeature, ctx, { character_name: 'Aria', feature: 'second_wind' });
        expect((await run(useFeature, ctx, { character_name: 'Aria', feature: 'second_wind' })).text).toMatch(/no Second Wind uses left/);

        const sr = (await run(rest, ctx, { rest_type: 'short', character_name: 'Aria' })).text;
        expect(sr).toContain('Restored: Second Wind');
        expect((await run(useFeature, ctx, { character_name: 'Aria', feature: 'second_wind' })).text).toContain('uses Second Wind');

        await run(useFeature, ctx, { character_name: 'Grog', feature: 'rage' });
        expect(db.loadGameState(campaignId).raging).toContain(grog.id);
        const lr = (await run(rest, ctx, { rest_type: 'long' })).text;
        expect(lr).toContain('class features restored');
        expect(db.loadGameState(campaignId).raging).toBeUndefined();
        expect(db.loadGameState(campaignId).featureUses?.[grog.id]).toBeUndefined();
    });
});

describe('parseNpcDecision', () => {
    it('maps tool calls to decisions', () => {
        expect(parseNpcDecision('skip_turn', {})).toEqual({ action: 'skip' });
        expect(parseNpcDecision('take_action', { action: 'Attack', target: 'Aria', detail: 'Scimitar' }))
            .toEqual({ action: 'attack', target: 'Aria', actionName: 'Scimitar', spell: undefined });
        expect(parseNpcDecision('take_action', { action: 'cast', detail: 'Fire Bolt' }))
            .toMatchObject({ action: 'cast', spell: 'Fire Bolt' });
        expect(parseNpcDecision('take_action', { action: 'teleport' })).toBeNull();
        expect(parseNpcDecision('something_else', {})).toBeNull();
    });
});

describe('system error guidance', () => {
    it('instructs the DM to break character and own technical system errors', () => {
        expect(DM_SYSTEM_PROMPT).toContain('## System Errors');
        expect(DM_SYSTEM_PROMPT).toContain('[SYSTEM ERROR]');
        expect(DM_SYSTEM_PROMPT).toContain('Recent system errors:');
    });

    it('includes recent system errors in buildStateNote only when provided', () => {
        const { db, campaignId } = inGoblinCave();
        expect(buildStateNote(db, campaignId)).not.toContain('Recent system errors:');
        const note = buildStateNote(db, campaignId, undefined, ['Background image "Well" failed: ComfyUI offline']);
        expect(note).toContain('Recent system errors: Background image "Well" failed: ComfyUI offline');
    });
});

describe('character appearance visibility', () => {
    it('instructs NPCs in DM_SYSTEM_PROMPT to react to striking appearances on first meeting without harping on them', () => {
        expect(DM_SYSTEM_PROMPT).toContain('striking or bizarre character appearances on first meeting');
    });

    it('includes player-written appearance (not appearance_expanded) in buildSystemPrompt and read_character', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        const hero = addCharacter(db, campaignId, {
            ...FIGHTER,
            name: 'Poop Man',
            appearance: 'A literal smiling swirl of poop wearing a tiny steel helmet and chain mail.',
            backstory: 'Forged beneath Millhaven.',
        });
        db.updateCharacter(hero.id, {
            appearance_expanded: '8k oil painting dramatic rim lighting swirling brown mascot portrait prompt',
        });

        const campaign = db.getCampaign(campaignId)!;
        const prompt = buildSystemPrompt(db, campaign, db.getCampaignCharacters(campaignId));
        expect(prompt).toContain('- Poop Man: level 1');
        expect(prompt).toContain('  Appearance: A literal smiling swirl of poop wearing a tiny steel helmet and chain mail.');
        expect(prompt).not.toContain('8k oil painting');

        const sheet = (await run(readCharacter, ctx, { character_name: 'Poop Man' })).text;
        expect(sheet).toContain('\nAppearance: A literal smiling swirl of poop wearing a tiny steel helmet and chain mail.');
        expect(sheet).toContain('\nBackstory: Forged beneath Millhaven.');
        expect(sheet).not.toContain('8k oil painting');
    });

    it('truncates very long appearances in buildSystemPrompt while keeping read_character full', async () => {
        const { db, campaignId, ctx } = inGoblinCave();
        const longLook = `Covered in glowing runes and ${'silver scales '.repeat(35)}with amber eyes.`;
        addCharacter(db, campaignId, { ...WIZARD, name: 'Vex', appearance: longLook });

        const campaign = db.getCampaign(campaignId)!;
        const prompt = buildSystemPrompt(db, campaign, db.getCampaignCharacters(campaignId));
        const appearanceLine = prompt.split('\n').find(l => l.startsWith('  Appearance:'));
        expect(appearanceLine).toBeDefined();
        expect(appearanceLine!.length).toBeLessThanOrEqual('  Appearance: '.length + 300);
        expect(appearanceLine!.endsWith('...')).toBe(true);

        const sheet = (await run(readCharacter, ctx, { character_name: 'Vex' })).text;
        expect(sheet).toContain('with amber eyes.');
    });
});
