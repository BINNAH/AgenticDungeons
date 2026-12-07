import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ALLY_CHATTINESS_MODES,
    DEFAULT_ALLY_CHATTINESS,
    DM_SYSTEM_PROMPT,
    allyAddressedChatAllowed,
    allyCombatSpeechAllowed,
    allyProactiveChatAllowed,
    buildAllyChatPrompt,
    buildAllyProactivePrompt,
    dmPromptsSpecificHuman,
    effectiveAllyChattiness,
    findAddressedAlly,
    isAllyChattiness,
    isProactiveCooldownReady,
    parseAllyChatReply,
    parseNpcDecision,
    pickProactiveAlly,
    proactiveCooldownTurns,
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
        expect(parseAllyChatReply('reply_to_party', { text: '"Looks sketchy to me!"', tone: 'skeptical', expression: 'Skeptical' }))
            .toEqual({ mode: 'reply_to_party', text: 'Looks sketchy to me!', tone: 'skeptical', expression: 'skeptical' });
        expect(parseAllyChatReply('reply_and_act', { text: 'DM, can I roll Insight on him?', expression: 'not-a-real-mood' }))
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

    it('silences combat ally_speech when campaign allyChattiness is off', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 8 } });
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 20 } });
        db.setAutoCombat(campaignId, bram.id, true);
        const state = db.loadGameState(campaignId);
        state.allyChattiness = 'off';
        db.saveGameState(campaignId, state);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        const decideAllyAction = vi.fn(async () => ({
            action: 'cast' as const,
            spell: 'Magic Missile',
            speech: 'Magic Missile incoming!',
            tone: 'excited',
        }));
        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => null),
            decideAllyAction,
        };
        restore = maxRolls();
        const { result } = await run(startCombat, { ...ctx, npcBrain: brain }, { enemy_names: ['goblin'] });
        const events = result.details.events as CombatEvent[];
        expect(decideAllyAction).toHaveBeenCalledOnce();
        expect(events.some(e => e.type === 'damage' && e.attacker === 'Bram')).toBe(true);
        expect(events.some(e => e.type === 'ally_speech')).toBe(false);
    });
});

describe('Proactive ally chattiness, cooldown, rotation, and spotlight heuristics', () => {
    it('enforces chattiness permissions and cooldowns across all 5 modes', () => {
        expect(ALLY_CHATTINESS_MODES).toEqual(['off', 'combat_only', 'addressed', 'balanced', 'lively']);
        expect(DEFAULT_ALLY_CHATTINESS).toBe('addressed');
        expect(isAllyChattiness('balanced')).toBe(true);
        expect(isAllyChattiness('bogus')).toBe(false);
        expect(effectiveAllyChattiness(null)).toBe('addressed');
        expect(effectiveAllyChattiness({ allyChattiness: 'addressed' })).toBe('addressed');

        expect(allyCombatSpeechAllowed('off')).toBe(false);
        expect(allyCombatSpeechAllowed('combat_only')).toBe(true);
        expect(allyAddressedChatAllowed('off')).toBe(false);
        expect(allyAddressedChatAllowed('combat_only')).toBe(false);
        expect(allyAddressedChatAllowed('addressed')).toBe(true);
        expect(allyAddressedChatAllowed('balanced')).toBe(true);
        expect(allyAddressedChatAllowed('lively')).toBe(true);
        for (const mode of ALLY_CHATTINESS_MODES) {
            expect(allyProactiveChatAllowed(mode)).toBe(false);
            expect(isProactiveCooldownReady(mode, Number.POSITIVE_INFINITY)).toBe(false);
        }

        expect(proactiveCooldownTurns('lively')).toBe(2);
        expect(proactiveCooldownTurns('balanced')).toBe(3);
        expect(isProactiveCooldownReady('lively', 1)).toBe(false);
        expect(isProactiveCooldownReady('lively', 2)).toBe(false);
        expect(isProactiveCooldownReady('balanced', 2)).toBe(false);
        expect(isProactiveCooldownReady('balanced', 3)).toBe(false);
        expect(isProactiveCooldownReady('addressed', 99)).toBe(false);
    });

    it('rotates proactive selection across living auto_combat allies and never picks human PCs', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER); // human PC (auto_combat = false)
        const mira = addCharacter(db, campaignId, { ...WIZARD, name: 'Mira Stone' });
        const bram = addCharacter(db, campaignId, { ...WIZARD, name: 'Bram Oak' });
        db.setAutoCombat(campaignId, mira.id, true);
        db.setAutoCombat(campaignId, bram.id, true);
        const party = db.getCampaignCharacters(campaignId);

        const spoken = new Map<string, number>();
        const first = pickProactiveAlly(party, spoken);
        expect(first?.id).toBe(mira.id);

        spoken.set(mira.id, 1);
        expect(pickProactiveAlly(party, spoken)?.id).toBe(bram.id);

        spoken.set(bram.id, 2);
        expect(pickProactiveAlly(party, spoken)?.id).toBe(mira.id);

        // Downed allies are skipped.
        db.setHpCurrent(mira.id, 0);
        expect(pickProactiveAlly(db.getCampaignCharacters(campaignId), spoken)?.id).toBe(bram.id);

        // If all auto_combat allies are down, human PCs are still never selected.
        db.setHpCurrent(bram.id, 0);
        expect(pickProactiveAlly(db.getCampaignCharacters(campaignId), spoken)).toBeNull();
    });

    it('detects when the DM directly asks a specific human PC a question or roll', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, name: 'Aria Vance' });
        const mira = addCharacter(db, campaignId, { ...WIZARD, name: 'Mira Stone' });
        db.setAutoCombat(campaignId, mira.id, true);
        const party = db.getCampaignCharacters(campaignId);

        expect(dmPromptsSpecificHuman('The innkeeper eyes you suspiciously. Aria, what do you say to him?', party)).toBe(true);
        expect(dmPromptsSpecificHuman('The captain turns to Aria. "Well, are you taking the job?"', party)).toBe(true);
        expect(dmPromptsSpecificHuman('The floor tiles shift underfoot. Roll a Dexterity saving throw.', party)).toBe(true);
        expect(dmPromptsSpecificHuman('Give me a Perception check to spot the hidden latch.', party)).toBe(true);

        // General scene beats and party-wide prompts stay eligible.
        expect(dmPromptsSpecificHuman('Aria steps into the misty crypt. Cold air rushes out. What do you do?', party)).toBe(false);
        expect(dmPromptsSpecificHuman('The heavy iron doors groan open, revealing a vaulted hall lit by blue flames.', party)).toBe(false);
        expect(dmPromptsSpecificHuman('Mira, make an Arcana check if you want to study the runes.', party)).toBe(false);
    });

    it('builds a proactive prompt with player-visible context, highlights, and vibe guidance', () => {
        const { db, campaignId } = setup();
        const mira = addCharacter(db, campaignId, { ...WIZARD, name: 'Mira', backstory: 'Fascinated by ancient ruins.' });
        db.setAutoCombat(campaignId, mira.id, true);
        const [ally] = db.getCampaignCharacters(campaignId);

        const balancedPrompt = buildAllyProactivePrompt({
            character: ally,
            dmMessage: 'The ancient vault door swings wide to reveal a glowing obsidian altar.',
            recentTranscript: ['[Aria]: I pull the lever.'],
            chattiness: 'balanced',
            locationName: 'Sunken Crypt',
            npcsHere: ['Ghostly Scribe'],
            partyMembers: ['Aria (Fighter)', 'Mira (Wizard)'],
            recentHighlights: ['Party arrived at Sunken Crypt.'],
        });
        expect(balancedPrompt).toContain('YOUR CHARACTER: Mira');
        expect(balancedPrompt).toContain('LOCATION: Sunken Crypt');
        expect(balancedPrompt).toContain('NOTABLE MOMENTS THIS TURN:');
        expect(balancedPrompt).toContain('Party arrived at Sunken Crypt.');
        expect(balancedPrompt).toContain('DM JUST NARRATED:');
        expect(balancedPrompt).toContain('TABLE VIBE: Balanced');

        const livelyPrompt = buildAllyProactivePrompt({
            character: ally,
            dmMessage: 'The goblin trips over his own boot.',
            recentTranscript: [],
            chattiness: 'lively',
        });
        expect(livelyPrompt).toContain('TABLE VIBE: Lively');
    });

    it('includes full character sheet, appearance (not appearance_expanded), gold, inventory, and player-visible table state in static-first order', () => {
        const { db, campaignId } = setup();
        const cleric = addCharacter(db, campaignId, {
            name: 'ClericPerson',
            gender: 'male',
            race: 'elf',
            class: 'cleric',
            level: 2,
            stats: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
            appearance: 'Fiery red hair and silver chain mail.',
            backstory: 'Raised in a coastal abbey; keeps a careful ledger of every coin.',
            inventory: {
                equipped: { weapon: 'mace', armor: 'scale-mail', shield: true },
                items: [
                    { index: 'mace', name: 'Mace', type: 'weapon', quantity: 1 },
                    { index: 'scale-mail', name: 'Scale Mail', type: 'armor', quantity: 1 },
                    { index: 'shield', name: 'Shield', type: 'shield', quantity: 1 },
                    { index: 'potion-of-healing', name: 'Potion of Healing', type: 'item', quantity: 2 },
                ],
                gold: 10,
            },
        });
        db.updateCharacter(cleric.id, { appearance_expanded: '8k oil painting dramatic rim lighting portrait prompt' });
        db.setAutoCombat(campaignId, cleric.id, true);
        const [ally] = db.getCampaignCharacters(campaignId);

        const prompt = buildAllyChatPrompt({
            character: ally,
            speaker: 'Poop Man',
            message: 'ClericPerson how much gold do you have?',
            recentTranscript: ['[Poop Man]: What kind of job?'],
            sessionSummary: 'The party arrived in Millhaven and met Elder Maren.',
            characterState: {
                conditions: { [ally.id]: [{ condition: 'poisoned', sourceId: 'spider-1' }] },
                concentration: { [ally.id]: { spell: 'bless', spellName: 'Bless', targets: [ally.id], slotLevel: 1 } },
                activeEffects: {
                    [ally.id]: [{ id: 'e1', spell: 'bless', spellName: 'Bless', casterId: ally.id, slotLevel: 1, attackSaveBonusDice: '1d4' }],
                },
                featureUses: { [ally.id]: { channel_divinity: 0 } },
            },
            locationName: 'Millhaven',
            exits: ['Forest Trail'],
            npcsHere: ['Elder Maren'],
            lootHere: ['A dented iron dagger lying by the well'],
            activeQuests: ['Clear the Goblin Cave (Defeat the goblins)'],
            partyMembers: ['Poop Man (Fighter, 12/12 HP)', 'ClericPerson (Cleric, 10/10 HP, poisoned)'],
        });

        expect(prompt).toContain('YOUR CHARACTER: ClericPerson (Level 2 male elf cleric)');
        expect(prompt).toContain('APPEARANCE: Fiery red hair and silver chain mail.');
        expect(prompt).not.toContain('8k oil painting');
        expect(prompt).toContain('BACKSTORY: Raised in a coastal abbey');
        expect(prompt).toContain('PROFICIENT SKILLS:');
        expect(prompt).toContain('PASSIVE PERCEPTION:');
        expect(prompt).toContain('CONDITIONS: poisoned');
        expect(prompt).toContain('CONCENTRATING ON: Bless');
        expect(prompt).toContain('ACTIVE EFFECTS: Bless');
        expect(prompt).toContain('FEATURES:');
        expect(prompt).toContain('EQUIPPED: Weapon: Mace');
        expect(prompt).toContain('GOLD: 10 gp');
        expect(prompt).toContain('INVENTORY: Potion of Healing x2');
        expect(prompt).toContain('LOCATION: Millhaven (Exits: Forest Trail)');
        expect(prompt).toContain('LOOT VISIBLE HERE: A dented iron dagger lying by the well');
        expect(prompt).toContain('ACTIVE QUESTS: Clear the Goblin Cave (Defeat the goblins)');
        expect(prompt).toContain('STORY SO FAR: The party arrived in Millhaven');
        // Static character bio comes before volatile scene state for prefix-cache stability.
        expect(prompt.indexOf('BACKSTORY:')).toBeLessThan(prompt.indexOf('LOCATION:'));
        expect(prompt.indexOf('GOLD:')).toBeLessThan(prompt.indexOf('RECENT TABLE CONVERSATION:'));
    });

    it('forbids the DM from speaking or writing dialogue lines for any party member, including AI allies', () => {
        expect(DM_SYSTEM_PROMPT).toContain('neither human players nor AI-controlled allies');
    });
});
