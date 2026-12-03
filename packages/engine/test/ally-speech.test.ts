import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    findAddressedAlly,
    parseAllyChatReply,
    parseNpcDecision,
    spawnEnemies,
    startCombat,
    type CombatEvent,
    type NpcBrain,
} from '../src/index';
import { combatActionGroups } from '../src/combat-actions';
import { combatOutcomes } from '../src/combat-outcomes';
import { addCharacter, FIGHTER, maxRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
});

describe('AI ally speech parsing and targeting', () => {
    it('parses speech and tone from take_action tool calls and strips outer quotes', () => {
        expect(parseNpcDecision('take_action', {
            action: 'cast',
            detail: 'Magic Missile',
            target: 'Wolf 1',
            speech: '"I hit Wolf 1 with Magic Missile!"',
            tone: 'eager',
        })).toEqual({
            action: 'cast',
            spell: 'Magic Missile',
            target: 'Wolf 1',
            speech: 'I hit Wolf 1 with Magic Missile!',
            tone: 'eager',
        });
    });

    it('parses ally chat tool calls (reply_to_party, reply_and_act, stay_quiet)', () => {
        expect(parseAllyChatReply('reply_to_party', { text: '"Looks sketchy to me!"', tone: 'skeptical' }))
            .toEqual({ mode: 'reply_to_party', text: 'Looks sketchy to me!', tone: 'skeptical' });
        expect(parseAllyChatReply('reply_and_act', { text: 'DM, can I roll Insight on him?' }))
            .toEqual({ mode: 'reply_and_act', text: 'DM, can I roll Insight on him?' });
        expect(parseAllyChatReply('stay_quiet', {})).toBeNull();
    });

    it('finds the earliest living auto_combat ally addressed by full or unique first name', () => {
        const { db, campaignId } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER); // human PC (auto_combat = false)
        const mira = addCharacter(db, campaignId, { ...WIZARD, name: 'Mira Stone' });
        const bram = addCharacter(db, campaignId, { ...WIZARD, name: 'Bram Oak' });
        db.setAutoCombat(campaignId, mira.id, true);
        db.setAutoCombat(campaignId, bram.id, true);
        const party = db.getCampaignCharacters(campaignId);

        expect(findAddressedAlly('Hey Mira, do you think he is lying?', party)?.id).toBe(mira.id);
        expect(findAddressedAlly('Bram, cover Mira!', party)?.id).toBe(bram.id);
        // Human PC is not an AI ally.
        expect(findAddressedAlly(`Hey ${aria.name}, ready?`, party)).toBeNull();
        // Substring inside another word does not match.
        expect(findAddressedAlly('That looks like a mirage ahead.', party)).toBeNull();

        // Dead or unconscious allies cannot respond.
        db.setHpCurrent(mira.id, 0);
        expect(findAddressedAlly('Hey Mira, you okay?', db.getCampaignCharacters(campaignId))).toBeNull();
    });
});

describe('Combat ally_speech events', () => {
    it('emits ally_speech before the ally attack/cast resolves and keeps it as a separate beat', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 8 } });
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 20 } });
        db.setAutoCombat(campaignId, bram.id, true);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => null),
            decideAllyAction: vi.fn(async () => ({
                action: 'cast' as const,
                spell: 'Magic Missile',
                speech: 'I attack the goblin with Magic Missile!',
                tone: 'excited',
            })),
        };
        restore = maxRolls();
        const { result } = await run(startCombat, { ...ctx, npcBrain: brain }, { enemy_names: ['goblin'] });
        const events = result.details.events as CombatEvent[];

        const speechIdx = events.findIndex(e => e.type === 'ally_speech');
        const damageIdx = events.findIndex(e => e.type === 'damage' && e.attacker === 'Bram');
        expect(speechIdx).toBeGreaterThan(-1);
        expect(damageIdx).toBeGreaterThan(speechIdx);
        expect(events[speechIdx]).toMatchObject({
            type: 'ally_speech',
            characterId: bram.id,
            name: 'Bram',
            text: 'I attack the goblin with Magic Missile!',
            tone: 'excited',
        });

        // Grouping keeps ally_speech as its own beat before damage and folds its companion text line.
        const groups = combatActionGroups(events);
        const speechGroupIdx = groups.findIndex(g => g.events.some(e => e.type === 'ally_speech'));
        const damageGroupIdx = groups.findIndex(g => g.events.some(e => e.type === 'damage' && e.attacker === 'Bram'));
        expect(speechGroupIdx).toBeGreaterThan(-1);
        expect(damageGroupIdx).toBeGreaterThan(speechGroupIdx);
        expect(groups.filter(g => g.events.every(e => e.type === 'text' && e.content.includes('Bram says:')))).toHaveLength(0);

        const outcomes = combatOutcomes(events);
        const speechOutcomeIdx = outcomes.findIndex(o => o.tone === 'speech');
        const hitOutcomeIdx = outcomes.findIndex(o => o.actor === 'Bram' && o.tone === 'hit');
        expect(speechOutcomeIdx).toBeGreaterThan(-1);
        expect(hitOutcomeIdx).toBeGreaterThan(speechOutcomeIdx);
        expect(outcomes[speechOutcomeIdx]).toMatchObject({
            actor: 'Bram',
            text: '"I attack the goblin with Magic Missile!"',
            tone: 'speech',
        });
    });

    it('falls back to accurate attack speech if a chosen spell cannot be cast', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 8 } });
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 20 } });
        db.setAutoCombat(campaignId, bram.id, true);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => null),
            decideAllyAction: vi.fn(async () => ({
                action: 'cast' as const,
                spell: 'Cure Wounds', // SRD spell that Bram (a wizard) does not know
                speech: 'Healing coming right up!',
            })),
        };
        restore = maxRolls();
        const { result } = await run(startCombat, { ...ctx, npcBrain: brain }, { enemy_names: ['goblin'] });
        const events = result.details.events as CombatEvent[];
        const speech = events.find(e => e.type === 'ally_speech');
        expect(speech).toBeDefined();
        if (speech?.type === 'ally_speech') {
            expect(speech.text).not.toContain('Healing');
            expect(speech.text).toMatch(/Goblin/);
        }
    });

    it('does not emit ally_speech for an absent human PC fighting on autopilot', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 8 } });
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 20 } });
        // bram is NOT auto_combat — just a human PC whose player is away.
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => null),
            decideAllyAction: vi.fn(async () => ({
                action: 'cast' as const,
                spell: 'Magic Missile',
                speech: 'I cast Magic Missile!',
            })),
        };
        restore = maxRolls();
        const { result } = await run(
            startCombat,
            { ...ctx, npcBrain: brain, playerAway: id => id === bram.id },
            { enemy_names: ['goblin'] },
        );
        const events = result.details.events as CombatEvent[];
        expect(events.some(e => e.type === 'ally_speech')).toBe(false);
    });
});
