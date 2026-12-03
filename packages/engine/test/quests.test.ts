import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    addCampaignDir, buildStateNote, buildSystemPrompt, createPlayerTurn, giveItem, moveTo,
    startCampaignFromTemplate, startCombat, takeItem, unitAction, updateQuest,
    type ActionContext,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
const tempDirs: string[] = [];

afterEach(() => {
    restore?.();
    restore = undefined;
    while (tempDirs.length) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

function setupGoblinCave() {
    const s = setup();
    const campaign = startCampaignFromTemplate(s.db, 'goblin_cave')!;
    const updatedIds: string[] = [];
    const ctx: ActionContext = {
        db: s.db,
        campaignId: campaign.id,
        onCharacterUpdated: id => updatedIds.push(id),
    };
    const aria = addCharacter(s.db, campaign.id, FIGHTER);
    const lyra = addCharacter(s.db, campaign.id, WIZARD);
    return { db: s.db, campaign, campaignId: campaign.id, ctx, aria, lyra, updatedIds };
}

describe('hybrid quest system', () => {
    it('keeps quests hidden until accepted and surfaces unaccepted local offers in game state', async () => {
        const { db, campaign, campaignId, ctx } = setupGoblinCave();

        expect(db.loadGameState(campaignId).quests).toBeUndefined();

        const prompt = buildSystemPrompt(db, campaign, db.getCampaignCharacters(campaignId));
        expect(prompt).toContain('Clear the Goblin Cave');
        expect(prompt).toContain('clear_the_cave');
        expect(prompt).toContain('update_quest');

        const noteBefore = buildStateNote(db, campaignId);
        expect(noteBefore).toContain('Unaccepted quests here: "Clear the Goblin Cave"');
        expect(noteBefore).not.toContain('Active quests:');

        const { text } = await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });
        expect(text).toContain('Quest accepted: **Clear the Goblin Cave** (from Elder Maren)');

        const state = db.loadGameState(campaignId);
        expect(state.quests).toHaveLength(1);
        expect(state.quests![0].status).toBe('active');
        expect(state.quests![0].objectives).toHaveLength(5);
        expect(state.quests![0].objectives.every(o => !o.done)).toBe(true);

        const noteAfter = buildStateNote(db, campaignId);
        expect(noteAfter).toContain('Active quests: Clear the Goblin Cave [0/5:');
        expect(noteAfter).not.toContain('Unaccepted quests here:');

        // Accepting again is refused cleanly
        const dup = await run(updateQuest, ctx, { action: 'accept', quest: 'Clear the Goblin Cave' });
        expect(dup.text).toMatch(/already active/i);
    });

    it('auto-tracks explore and clear objectives via move_to and combat victory', async () => {
        const { db, campaignId, ctx } = setupGoblinCave();
        restore = maxRolls();

        await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });
        await run(moveTo, ctx, { location: 'forest_trail' });

        // Entering cave_entrance ticks reach_cave automatically, but not clear_entrance while the lookout lives.
        const arrival = await run(moveTo, ctx, { location: 'cave_entrance' });
        expect(arrival.text).toContain('Quest updated — **Clear the Goblin Cave**: ✓ Find the goblin cave northeast of Millhaven');

        let quest = db.loadGameState(campaignId).quests![0];
        expect(quest.objectives.find(o => o.id === 'reach_cave')?.done).toBe(true);
        expect(quest.objectives.find(o => o.id === 'clear_entrance')?.done).toBe(false);

        // Defeating the Goblin Lookout ticks clear_entrance automatically!
        await run(startCombat, ctx, { enemy_names: ['Goblin Lookout'] });
        const killRes = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Goblin Lookout' });
        expect(killRes.text).toContain('Quest updated — **Clear the Goblin Cave**: ✓ Deal with the goblin lookout at the cave entrance');

        quest = db.loadGameState(campaignId).quests![0];
        expect(quest.objectives.find(o => o.id === 'clear_entrance')?.done).toBe(true);
    });

    it('retroactively ticks already-satisfied objectives when a quest is accepted late (WoW style)', async () => {
        const { db, campaignId, ctx } = setupGoblinCave();
        restore = maxRolls();

        // Explore and clear cave entrance BEFORE ever accepting the quest
        await run(moveTo, ctx, { location: 'forest_trail' });
        await run(moveTo, ctx, { location: 'cave_entrance' });
        await run(startCombat, ctx, { enemy_names: ['Goblin Lookout'] });
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Goblin Lookout' });
        await run(moveTo, ctx, { location: 'forest_trail' });
        await run(moveTo, ctx, { location: 'millhaven' });

        const accepted = await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });
        expect(accepted.text).toContain('✓ Find the goblin cave northeast of Millhaven');
        expect(accepted.text).toContain('✓ Deal with the goblin lookout at the cave entrance');

        const quest = db.loadGameState(campaignId).quests![0];
        expect(quest.objectives.find(o => o.id === 'reach_cave')?.done).toBe(true);
        expect(quest.objectives.find(o => o.id === 'clear_entrance')?.done).toBe(true);
        expect(quest.objectives.find(o => o.id === 'clear_chamber')?.done).toBe(false);
    });

    it('supports roleplay objective resolution and auto-pays template XP and real NPC gold on completion', async () => {
        const { db, campaignId, ctx, aria, lyra } = setupGoblinCave();

        const ariaGoldBefore = aria.inventory!.gold;
        await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });

        // Resolve wolf den via roleplay
        const upd = await run(updateQuest, ctx, {
            action: 'update',
            quest: 'clear_the_cave',
            complete_objectives: ['clear_den'],
            note: 'Calmed the wolves with Animal Handling',
        });
        expect(upd.text).toContain('Handle the wolves in the back den (Calmed the wolves with Animal Handling)');
        expect(db.loadGameState(campaignId).quests![0].objectives.find(o => o.id === 'clear_den')?.note)
            .toBe('Calmed the wolves with Animal Handling');

        // Turn in to Elder Maren while Aria is the speaker
        const speakerCtx: ActionContext = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        const completed = await run(updateQuest, speakerCtx, {
            action: 'complete',
            quest: 'clear_the_cave',
            outcome: 'Millhaven is safe again.',
        });

        expect(completed.text).toContain('Quest completed: **Clear the Goblin Cave**!');
        expect(completed.text).toContain('+50 XP each');
        expect(completed.text).toContain('Elder Maren hands **50gp** to **Aria**');
        expect(completed.text).toContain('do not call award_xp or give_item again');

        const state = db.loadGameState(campaignId);
        const quest = state.quests![0];
        expect(quest.status).toBe('completed');
        expect(quest.rewardsPaid).toBe(true);
        expect(quest.outcome).toBe('Millhaven is safe again.');
        // Turn-in ("talk") objective auto-checked on completion
        expect(quest.objectives.find(o => o.id === 'return_to_maren')?.done).toBe(true);
        // Elder Maren's live gold actually decreased from 50 to 0
        expect(state.npcs?.elder_maren?.gold).toBe(0);

        const ariaAfter = db.getCharacter(aria.id)!;
        const lyraAfter = db.getCharacter(lyra.id)!;
        expect(ariaAfter.xp).toBe(50);
        expect(lyraAfter.xp).toBe(50);
        expect(ariaAfter.inventory!.gold).toBe(ariaGoldBefore + 50);

        const stateNote = buildStateNote(db, campaignId);
        expect(stateNote).toContain('Finished quests: Clear the Goblin Cave (completed).');
    });

    it('never conjures gold the quest giver no longer has and honors pay_reward: false', async () => {
        const { db, campaignId, ctx, aria } = setupGoblinCave();
        const ariaGoldBefore = aria.inventory!.gold;

        await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });
        // Elder Maren pays an advance of 20gp first via give_item
        await run(giveItem, ctx, { from_character: 'Elder Maren', to_character: 'Aria', item: 'gold', quantity: 20 });

        const completed = await run(updateQuest, ctx, {
            action: 'complete',
            quest: 'clear_the_cave',
            recipient: 'Aria',
        });

        expect(completed.text).toContain('Elder Maren hands **30gp** to **Aria**');
        expect(completed.text).toContain('only had 30gp left');
        expect(db.getCharacter(aria.id)!.inventory!.gold).toBe(ariaGoldBefore + 50);
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.gold).toBe(0);
    });

    it('skips payout when pay_reward is false (party declined reward)', async () => {
        const { db, campaignId, ctx, aria } = setupGoblinCave();
        const ariaGoldBefore = aria.inventory!.gold;

        await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });
        await run(updateQuest, ctx, { action: 'complete', quest: 'clear_the_cave', pay_reward: false });

        expect(db.getCharacter(aria.id)!.xp).toBe(0);
        expect(db.getCharacter(aria.id)!.inventory!.gold).toBe(ariaGoldBefore);
        expect(db.loadGameState(campaignId).npcs?.elder_maren?.gold ?? 50).toBe(50);
    });

    it('automatically fails an active quest when its template quest giver is slain', async () => {
        const { db, campaignId, ctx } = setupGoblinCave();
        restore = maxRolls();

        await run(updateQuest, ctx, { action: 'accept', quest: 'clear_the_cave' });
        await run(startCombat, ctx, { enemy_names: ['Elder Maren'] });
        const kill = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Elder Maren' });

        expect(kill.text).toContain('Quest failed — **Clear the Goblin Cave**: Elder Maren has died.');
        const quest = db.loadGameState(campaignId).quests![0];
        expect(quest.status).toBe('failed');
        expect(quest.outcome).toBe('Elder Maren has died.');
    });

    it('supports improvised quests in freeform campaigns (accept, update, fail)', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);

        const accepted = await run(updateQuest, ctx, {
            action: 'accept',
            quest: 'Find the Missing Apprentice',
            description: 'Brin\'s apprentice vanished along the river road.',
            giver: 'Brin',
            objectives: ['Search the river road', 'Report back to Brin'],
            reward_description: 'A finely forged blade',
        });
        expect(accepted.text).toContain('Quest accepted: **Find the Missing Apprentice** (from Brin)');

        await run(updateQuest, ctx, {
            action: 'update',
            quest: 'Missing Apprentice',
            complete_objectives: ['river road'],
            add_objectives: ['Rescue the apprentice from the bandits'],
            note: 'Found footprints heading east',
        });

        let q = db.loadGameState(campaignId).quests![0];
        expect(q.objectives).toHaveLength(3);
        expect(q.objectives[0].done).toBe(true);
        expect(q.objectives[0].note).toBe('Found footprints heading east');

        await run(updateQuest, ctx, {
            action: 'fail',
            quest: 'Missing Apprentice',
            outcome: 'The party abandoned the search.',
        });

        q = db.loadGameState(campaignId).quests![0];
        expect(q.status).toBe('failed');
        expect(q.outcome).toBe('The party abandoned the search.');
    });

    it('auto-tracks hasItem fetch triggers and transfers template item rewards from giver inventory', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'ad-quest-tpl-'));
        tempDirs.push(dir);
        const tplId = `fetch_test_${Date.now()}`;
        writeFileSync(join(dir, `${tplId}.json`), JSON.stringify({
            id: tplId,
            name: 'Relic Hunt',
            description: 'Recover a dagger and receive a potion from the elder.',
            level_range: [1, 2],
            setting: 'A quiet hamlet.',
            npcs: [{
                id: 'warden',
                name: 'Warden Hale',
                role: 'quest_giver',
                description: 'Town warden.',
                location: 'Square',
                gold: 10,
                inventory: [{ item: 'potion-of-healing', quantity: 1 }],
                dialogue: {},
            }],
            quest: {
                id: 'recover_dagger',
                name: 'Recover the Dagger',
                description: 'Pick up the iron dagger by the well.',
                giver: 'warden',
                objectives: [
                    { id: 'get_dagger', description: 'Retrieve the iron dagger', type: 'fetch', trigger: { hasItem: 'dagger' } },
                    { id: 'turn_in', description: 'Return to Warden Hale', type: 'talk' },
                ],
                rewards: {
                    gold: 10,
                    xp_bonus: 25,
                    items: [{ item: 'potion-of-healing', quantity: 1 }],
                    description: '10gp and a Potion of Healing',
                },
            },
            locations: [{
                id: 'square',
                name: 'Square',
                type: 'town',
                description: 'Village square.',
                npcs: ['warden'],
                connections: [],
                loot: [{ description: 'Iron dagger by the well', item: 'dagger' }],
            }],
            dm_guidance: '',
        }));
        addCampaignDir(dir);

        const s = setup();
        const campaign = startCampaignFromTemplate(s.db, tplId)!;
        const ctx: ActionContext = { db: s.db, campaignId: campaign.id };
        const aria = addCharacter(s.db, campaign.id, FIGHTER);

        await run(updateQuest, ctx, { action: 'accept', quest: 'recover_dagger' });
        expect(s.db.loadGameState(campaign.id).quests![0].objectives[0].done).toBe(false);

        const take = await run(takeItem, ctx, { character_name: 'Aria', item: 'dagger' });
        expect(take.text).toContain('Quest updated — **Recover the Dagger**: ✓ Retrieve the iron dagger');
        expect(s.db.loadGameState(campaign.id).quests![0].objectives[0].done).toBe(true);

        const done = await run(updateQuest, ctx, { action: 'complete', quest: 'recover_dagger', recipient: 'Aria' });
        expect(done.text).toContain('Warden Hale hands **10gp** to **Aria**');
        expect(done.text).toContain('Warden Hale hands **Potion Of Healing** to **Aria**');

        const ariaAfter = s.db.getCharacter(aria.id)!;
        expect(ariaAfter.inventory!.items.some(i => i.index === 'potion-of-healing')).toBe(true);
        expect(s.db.loadGameState(campaign.id).npcs?.warden?.items).toHaveLength(0);
    });
});
