import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    COMBAT_EVENTS_MARKER, CombatEventCollector, buildStateNote, createPlayerTurn, damagePC, endTurn, giveItem, healPC, moveTo,
    resolveAttack, resolveCast, rest, rollPcSave, setRandomSource, skillCheck, spawnEnemies, startCombat, takeItem,
    tradeWithNpc, unitAction, useConsumable, useFeature, type CombatEvent, type InitiativeRequest, type NpcBrain,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    restore = undefined;
    vi.restoreAllMocks();
});

const types = (events: CombatEvent[] | undefined) => (events ?? []).map(e => e.type);

describe('unit_action', () => {
    it('lets the host wait for initiative clicks while the engine rolls each participant once, before any turn resolves', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        let draws = 0;
        restore = setRandomSource(() => { draws++; return .999999; });
        let request: InitiativeRequest | undefined;
        let release!: () => void;
        const pending = run(startCombat, { ...ctx, onInitiative: async r => {
            request = r;
            await new Promise<void>(resolve => { release = resolve; });
        } }, { enemy_names: ['goblin'] });
        await vi.waitFor(() => expect(request).toBeDefined());
        expect(draws).toBe(0);
        expect(db.loadGameState(campaignId).combat?.active).toBeFalsy();
        const result = request!.roll(aria.id);
        expect(result).toMatchObject({ roll: 20, modifier: 2, total: 22 });
        result.total = 999; request!.participants[0].modifier = 999;
        expect(request!.roll(aria.id).total).toBe(22);
        expect(draws).toBe(1);
        expect(() => request!.roll('somebody-else')).toThrow();
        release();
        const completed = await pending;
        const initiative = completed.result.details.events!.find(e => e.type === 'initiative');
        expect(initiative?.type === 'initiative' && initiative.entries.find(e => e.name === 'Aria')?.total).toBe(22);
    });

    it('refuses when there is no campaign', async () => {
        const { db } = setup();
        const { text } = await run(unitAction, { db, campaignId: null }, { character_name: 'Aria', action_type: 'dodge' });
        expect(text).toMatch(/No active campaign/);
    });

    it('auto-starts combat when attacking a scene enemy, and a crit kills a goblin', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = maxRolls();
        const { text, result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });

        // Initiative ties at 22 (d20 20 + 2 each); ties go to PCs, so Aria acts first.
        expect(text.startsWith(COMBAT_EVENTS_MARKER)).toBe(true);
        expect(types(result.details.events)).toEqual(expect.arrayContaining(['combat_start', 'initiative', 'attack', 'damage', 'combat_end']));

        const attack = result.details.events!.find(e => e.type === 'attack');
        expect(attack).toMatchObject({ attacker: 'Aria', target: 'Goblin', crit: true, hit: true, ranged: false });
        const damage = result.details.events!.find(e => e.type === 'damage');
        expect(damage).toMatchObject({ amount: 21, killed: true }); // 1d8 max ×2 + STR 3 + 2 Dueling
        expect(result.details.events!.find(e => e.type === 'combat_end')).toMatchObject({ reason: 'victory', xp_total: 50 });

        const after = db.loadGameState(campaignId);
        expect(after.combat?.active).toBe(false);
        // The slain goblin is gone from the scene, so it can't be fought again at full HP.
        expect(after.enemies).toEqual([]);
        const again = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(again.text).not.toMatch(/COMBAT BEGINS/);
    });

    it('marks equipped ranged weapon attacks for projectile playback', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, inventory: { equipped: { weapon: 'shortbow' }, items: [], gold: 0 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = maxRolls();
        const { result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(result.details.events!.find(e => e.type === 'attack')).toMatchObject({ attacker: 'Aria', ranged: true, hit: true });
    });

    it('lets the player re-decide when an enemy wins initiative, then allows one action next message', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = minRolls(); // everything rolls 1: Aria 1 vs goblin 1+2 = 3

        // Message 1: "I attack the goblin" → combat starts, goblin acts first
        const message1 = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        const first = await run(unitAction, message1, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(first.text).toMatch(/It's Aria's turn — ask their player/);
        const goblinAttack = first.result.details.events!.find(e => e.type === 'attack');
        expect(goblinAttack).toMatchObject({ attacker: 'Goblin', target: 'Aria', hit: false, fumble: true });

        // The DM retries the declared attack in the same message
        const blocked = await run(unitAction, message1, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(blocked.text).toMatch(/action for this message is already used/);

        // Message 2: the player chooses
        const message2 = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        const allowed = await run(unitAction, message2, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        const events = allowed.result.details.events!;
        expect(events.filter(e => e.type === 'attack').map(e => (e as { attacker: string }).attacker)).toEqual(['Aria', 'Goblin']);
        expect(events.at(-2)).toMatchObject({ type: 'turn_prompt', name: 'Aria', characterType: 'pc' });

        // It's Aria's turn again, but message 2's action is spent: no chaining rounds
        const chained = await run(unitAction, message2, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(chained.text).toMatch(/already used/);
    });

    it('continues a declared spell after start_combat when its player wins initiative, without chaining rounds', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, WIZARD);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls(); // Bram wins the initiative tie; Magic Missile leaves the goblin at 1 HP.
        const message = { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) };
        const cast = { character_name: 'Bram', action_type: 'cast', detail: 'Magic Missile', target: 'Goblin' };

        await run(startCombat, message, { enemy_names: ['Goblin'] });
        const result = await run(unitAction, message, cast);
        expect(result.result.details.events?.find(e => e.type === 'damage')).toMatchObject({
            attacker: 'Bram', target: 'Goblin', spell: 'Magic Missile', amount: 6,
        });
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(1);
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.round).toBe(2);
        expect(combat.initiative[combat.currentTurn].id).toBe(bram.id);

        const chained = await run(unitAction, message, cast);
        expect(chained.text).toMatch(/action for this message is already used/);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(1);
        expect(db.loadGameState(campaignId).combat!.enemies[0].hp).toBe(1);
    });

    it.each(['enemy', 'ally', 'player'] as const)('waits for a new decision after start_combat when another %s wins initiative', async winner => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 10 } });
        if (winner !== 'enemy') {
            const aria = addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 20 } });
            if (winner === 'ally') db.setAutoCombat(campaignId, aria.id, true);
        }
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls(); // Automatic attacks miss, leaving everyone able to act.
        const message = { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) };
        const cast = { character_name: 'Bram', action_type: 'cast', detail: 'Magic Missile', target: 'Goblin' };

        await run(startCombat, message, { enemy_names: ['Goblin'] });
        expect(message.turn.actionUsed).toBe(true);
        const blocked = await run(unitAction, message, cast);
        expect(blocked.text).toMatch(/already used|not Bram's turn/);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);
        expect(db.loadGameState(campaignId).combat!.enemies[0].hp).toBe(7);

        if (winner === 'player') {
            const notTheirs = await run(unitAction, message, { character_name: 'Aria', action_type: 'attack', target: 'Goblin' });
            expect(notTheirs.text).toMatch(/Can't act for Aria/);
        } else {
            const nextMessage = { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) };
            const allowed = await run(unitAction, nextMessage, cast);
            expect(allowed.result.details.events?.find(e => e.type === 'damage')).toMatchObject({ attacker: 'Bram', amount: 6 });
        }
    });

    it('does not replenish an already used message action when starting another fight', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, WIZARD);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls();
        const turn = createPlayerTurn('Bram', [bram.id]);
        turn.actionUsed = true;
        const message = { ...ctx, turn };

        await run(startCombat, message, { enemy_names: ['Goblin'] });
        const blocked = await run(unitAction, message, { character_name: 'Bram', action_type: 'cast', detail: 'Magic Missile', target: 'Goblin' });
        expect(blocked.text).toMatch(/action for this message is already used/);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);
    });

    it('a target that matches no one spends nothing: same turn, action still available', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = maxRolls();
        await run(startCombat, ctx, { enemy_names: [] }); // ties go to PCs: Aria first

        const message = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        const typo = await run(unitAction, message, { character_name: 'Aria', action_type: 'attack', target: 'orc' });
        expect(typo.text).toBe('No target "orc". Enemies still standing: Goblin. Nothing happened; Aria can still act.');
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].name).toBe('Aria');

        const fixed = await run(unitAction, message, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(fixed.result.details.events!.find(e => e.type === 'attack')).toMatchObject({ attacker: 'Aria', target: 'Goblin' });
    });

    it('the dead and the unconscious cannot act', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        db.markCharacterDead(bram.id);
        db.setHpCurrent(aria.id, 0);

        const dead = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', target: 'goblin', detail: 'Fire Bolt' });
        expect(dead.text).toMatch(/Bram is dead and can't act/);
        const down = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(down.text).toMatch(/Aria is unconscious at 0 HP and can't act/);
        const check = await run(skillCheck, ctx, { character_name: 'Aria', skill: 'perception', dc: 10 });
        expect(check.text).toMatch(/unconscious/);
        expect(db.loadGameState(campaignId).combat?.active ?? false).toBe(false); // no fight started
    });

    it('enemy crits double the dice, not the bonus; the hit is told before what it causes', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = maxRolls(); // the goblin wins initiative (20+2 vs 20+0) and rolls a natural 20
        const { result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        const events = result.details.events!;
        expect(events.find(e => e.type === 'damage')).toMatchObject({ attacker: 'Goblin', target: 'Aria', amount: 14 }); // 6×2 + 2

        const lines = events.flatMap(e => (e.type === 'text' ? [e.content] : []));
        const hit = lines.findIndex(l => /Goblin attacks Aria.*CRITICAL HIT for 14/.test(l));
        const drop = lines.findIndex(l => /Aria drops to 0 HP/.test(l));
        expect(hit).toBeGreaterThanOrEqual(0);
        expect(drop).toBeGreaterThan(hit);
        expect(types(events).filter(t => t === 'damage' || t === 'dying_start')).toEqual(['damage', 'dying_start']);
    });

    it('a natural 20 death save wakes the character in time to take that turn', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        addCharacter(db, campaignId, WIZARD);
        db.setHpCurrent(aria.id, 0);
        db.saveGameState(campaignId, { combat: null, enemies: [], dyingPCs: { [aria.id]: { successes: 0, failures: 0, stable: false } } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = maxRolls(); // everyone 22 on initiative: Aria, Bram, Goblin; Aria's death save is a 20
        const { result } = await run(startCombat, ctx, { enemy_names: [] });
        const events = result.details.events!;
        expect(events.find(e => e.type === 'death_save')).toMatchObject({ name: 'Aria', result: 'nat_20_revive' });
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].name).toBe('Aria');
        expect(db.getCharacter(aria.id)?.hp_current).toBe(1);
    });

    it('dying AI allies roll death saves on their turn', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const pip = addCharacter(db, campaignId, { ...WIZARD, name: 'Pip' });
        db.setAutoCombat(campaignId, pip.id, true);
        db.setHpCurrent(pip.id, 0);
        db.saveGameState(campaignId, { combat: null, enemies: [], dyingPCs: { [pip.id]: { successes: 0, failures: 0, stable: false } } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = setRandomSource(() => 0.5); // every d20 is 11: order Aria, Pip, Goblin
        await run(startCombat, ctx, { enemy_names: [] });
        const { result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'dodge' });
        expect(result.details.events!.find(e => e.type === 'death_save')).toMatchObject({ name: 'Pip', result: 'success', successes: 1 });
        expect(db.loadGameState(campaignId).dyingPCs?.[pip.id]).toMatchObject({ successes: 1, failures: 0 });
    });

    it('refuses to act for a character the speaker does not control', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, WIZARD);
        const turn = createPlayerTurn('Bram', [bram.id]);
        const { text } = await run(unitAction, { ...ctx, turn }, { character_name: 'Aria', action_type: 'dodge' });
        expect(text).toMatch(/Can't act for Aria: this message is from Bram/);
    });

    it('matches control by character id, not by similar names', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, name: 'Bram' });
        const abram = addCharacter(db, campaignId, { ...WIZARD, name: 'Abram' });
        const turn = createPlayerTurn('Abram', [abram.id]);
        const { text } = await run(unitAction, { ...ctx, turn }, { character_name: 'Bram', action_type: 'dodge' });
        expect(text).toMatch(/Can't act for Bram/);
    });

    it('enforces turn order in combat', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin', count: 2 }] });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: [] });
        // Aria (1+2=3) ties both goblins at 3 and goes first; Bram (1+0) is last.
        const { text } = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'dodge' });
        expect(text).toMatch(/It's not Bram's turn — it's Aria's/);
    });

    it('applies turn order to potions too', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const bram = addCharacter(db, campaignId, {
            ...WIZARD,
            stats: { ...WIZARD.stats!, dex: 10 },
            inventory: { equipped: {}, items: [{ index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' }], gold: 0 },
        });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: [] });

        const { text } = await run(useConsumable, { ...ctx, turn: createPlayerTurn('Bram', [bram.id]) }, { character_name: 'Bram', item: 'potion' });
        expect(text).toMatch(/It's not Bram's turn — it's Aria's/);
        expect(db.getCharacter(bram.id)?.inventory?.items).toHaveLength(1); // not consumed
    });
});

describe('players who are away', () => {
    /** Aria and Bram (and Cora, if asked) vs one goblin. With minRolls everyone ties at 3: PCs first, in party order. */
    async function fight(withCora = false) {
        const s = setup();
        const aria = addCharacter(s.db, s.campaignId, FIGHTER);
        const bram = addCharacter(s.db, s.campaignId, WIZARD);
        const cora = withCora ? addCharacter(s.db, s.campaignId, { ...FIGHTER, name: 'Cora' }) : undefined;
        await run(spawnEnemies, s.ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls();
        return { ...s, aria, bram, cora };
    }

    it('the engine plays an away player\'s turns, and combat stops for the player who is here', async () => {
        const { db, campaignId, ctx, aria, bram } = await fight();
        const away = { ...ctx, playerAway: (id: string) => id === bram.id };
        await run(startCombat, away, { enemy_names: [] });
        expect(buildStateNote(db, campaignId, away.playerAway)).toContain('Order: Aria → Bram (player away: autopilot) → Goblin.');

        const { text } = await run(unitAction, { ...away, turn: createPlayerTurn('Aria', [aria.id]) }, { character_name: 'Aria', action_type: 'dodge' });
        expect(text).toContain("Bram's player isn't here, so Bram fights on autopilot.");
        expect(text).toContain('Bram attacks Goblin');
        expect(text).toContain("Aria's turn. What do you do?");
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].name).toBe('Aria');
        expect(combat.round).toBe(2);
    });

    it('waits for players as usual when nobody is here', async () => {
        const { db, campaignId, ctx } = await fight();
        const { text } = await run(startCombat, { ...ctx, playerAway: () => true }, { enemy_names: [] });
        expect(text).not.toContain('autopilot');
        expect(buildStateNote(db, campaignId, () => true)).not.toContain('autopilot');
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].name).toBe('Aria');
    });

    it('a player who left on their own turn: the next action plays that turn first, and a refusal says what happened', async () => {
        const { db, campaignId, ctx, aria, bram } = await fight(true);
        await run(startCombat, ctx, { enemy_names: [] });
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'dodge' }); // now it's Bram's turn
        expect(db.loadGameState(campaignId).combat!.currentTurn).toBe(1);

        // Bram's player leaves. Aria's player tries to act out of turn.
        const away = { ...ctx, playerAway: (id: string) => id === bram.id, turn: createPlayerTurn('Aria', [aria.id]) };
        const { text } = await run(unitAction, away, { character_name: 'Aria', action_type: 'dodge' });
        expect(text).toMatch(/^It's not Aria's turn — it's Cora's\./);
        expect(text).toContain('Bram fights on autopilot');
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].name).toBe('Cora'); // Bram's turn was played and saved
    });
});

describe('NPC brain', () => {
    async function goblinGoesFirst(brain: NpcBrain) {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 10 } });
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        restore = minRolls();
        return run(startCombat, { ...ctx, npcBrain: brain }, { enemy_names: ['goblin'] });
    }

    it('uses the brain decision for enemy turns', async () => {
        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => ({ action: 'dodge' as const })),
            decideAllyAction: vi.fn(async () => null),
        };
        const { result } = await goblinGoesFirst(brain);
        expect(brain.decideEnemyAction).toHaveBeenCalledOnce();
        expect(vi.mocked(brain.decideEnemyAction).mock.calls[0][0]).toMatchObject({ enemy: { name: 'Goblin' }, round: 1 });
        expect(result.content[0].text).toMatch(/Goblin takes the Dodge action/);
    });

    it('falls back to a weapon attack when the brain throws', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const brain: NpcBrain = {
            decideEnemyAction: async () => { throw new Error('model offline'); },
            decideAllyAction: async () => null,
        };
        const { result } = await goblinGoesFirst(brain);
        expect(result.details.events!.find(e => e.type === 'attack')).toMatchObject({ attacker: 'Goblin' });
    });

    it('defaults a missing target when an AI ally casts a single-target spell like Magic Missile', async () => {
        const { db, campaignId, ctx } = setup();
        // Low-DEX Fighter PC goes after high-DEX AI Wizard ally so the ally acts immediately on startCombat.
        addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 8 } });
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 20 } });
        db.setAutoCombat(campaignId, bram.id, true);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => null),
            decideAllyAction: vi.fn(async () => ({ action: 'cast' as const, spell: 'Magic Missile' })),
        };
        restore = maxRolls(); // 3 darts x (4+1) = 15 force damage vs 7 HP goblin
        const { result } = await run(startCombat, { ...ctx, npcBrain: brain }, { enemy_names: ['goblin'] });

        expect(brain.decideAllyAction).toHaveBeenCalledOnce();
        expect(result.details.events!.find(e => e.type === 'damage')).toMatchObject({
            attacker: 'Bram',
            target: 'Goblin',
            spell: 'Magic Missile',
            amount: 15,
            hp: 0,
            killed: true,
        });
        expect(result.details.events!.find(e => e.type === 'combat_end')).toMatchObject({ reason: 'victory' });
    });

    it('lets any speaker direct an AI ally out of combat, while still gating human PCs', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        const cora = addCharacter(db, campaignId, {
            name: 'Cora',
            class: 'cleric',
            race: 'human',
            stats: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 10 },
            inventory: { equipped: {}, items: [], gold: 10 },
        });
        db.setHpCurrent(cora.id, 4);
        const bram = addCharacter(db, campaignId, WIZARD);
        db.setAutoCombat(campaignId, cora.id, true);

        const ariaTurn = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]), playerAway: (id: string) => id === bram.id };
        restore = maxRolls();

        // Short rest for AI ally succeeds
        const restRes = await run(rest, ariaTurn, { rest_type: 'short', character_name: 'Cora', hit_dice: 1 });
        expect(restRes.text).toMatch(/Cora takes a short rest/);
        expect(db.getCharacter(cora.id)?.hp_current).toBe(10);

        // Out-of-combat spell cast by AI ally succeeds
        db.setHpCurrent(aria.id, 5);
        const healRes = await run(unitAction, ariaTurn, { character_name: 'Cora', action_type: 'cast', detail: 'Cure Wounds', target: 'Aria' });
        expect(healRes.text).toMatch(/Cure Wounds/);
        expect(db.getCharacter(aria.id)?.hp_current).toBe(12);

        // Gear transfer from AI ally succeeds
        const giveRes = await run(giveItem, ariaTurn, { from_character: 'Cora', to_character: 'Aria', item: 'gold', quantity: 5 });
        expect(giveRes.text).toMatch(/Cora gives 5gp/);

        // Away human PC is still gated out of combat
        const blocked = await run(rest, ariaTurn, { rest_type: 'short', character_name: 'Bram', hit_dice: 1 });
        expect(blocked.text).toMatch(/Can't act for Bram: this message is from Aria/);
    });

    it('still refuses manual combat actions for an AI ally during combat', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 16 } });
        const cora = addCharacter(db, campaignId, {
            ...FIGHTER,
            name: 'Cora',
            stats: { ...FIGHTER.stats!, dex: 8 },
            inventory: { equipped: {}, items: [{ index: 'potion-of-healing', name: 'Potion of Healing', quantity: 1, type: 'item' }], gold: 0 },
        });
        db.setAutoCombat(campaignId, cora.id, true);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: [] });

        const ariaTurn = { ...ctx, turn: createPlayerTurn('Aria', [aria.id]) };
        expect((await run(unitAction, ariaTurn, { character_name: 'Cora', action_type: 'attack', target: 'goblin' })).text)
            .toMatch(/Cora is an AI-controlled ally — their combat turns resolve automatically/);
        expect((await run(useConsumable, ariaTurn, { character_name: 'Cora', item: 'potion' })).text)
            .toMatch(/Cora is an AI-controlled ally — their combat turns resolve automatically/);
        expect((await run(useFeature, ariaTurn, { character_name: 'Cora', feature: 'second_wind' })).text)
            .toMatch(/Cora is an AI-controlled ally — their combat turns resolve automatically/);
    });

    it('does not let an AI ally act twice when starting combat and winning initiative', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, stats: { ...FIGHTER.stats!, dex: 8 } });
        const bram = addCharacter(db, campaignId, { ...WIZARD, stats: { ...WIZARD.stats!, dex: 20 } });
        db.setAutoCombat(campaignId, bram.id, true);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        const brain: NpcBrain = {
            decideEnemyAction: vi.fn(async () => null),
            decideAllyAction: vi.fn(async () => ({ action: 'attack' as const, target: 'Goblin' })),
        };
        restore = minRolls(); // Bram wins initiative (1+5=6 > Goblin 1+2=3 > Aria 1-1=0)
        const ariaTurn = { ...ctx, npcBrain: brain, turn: createPlayerTurn('Aria', [aria.id]) };
        const { text, result } = await run(unitAction, ariaTurn, { character_name: 'Bram', action_type: 'attack', target: 'Goblin' });

        expect(brain.decideAllyAction).toHaveBeenCalledOnce();
        const bramAttacks = (result.details.events ?? []).filter(e => e.type === 'attack' && e.attacker === 'Bram');
        expect(bramAttacks).toHaveLength(1);
        expect(text).toMatch(/It's Aria's turn/);
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].name).toBe('Aria');
    });
});

describe('damage, dying, and death', () => {
    it('drops to 0, fails death saves while dying, then dies', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        const c = new CombatEventCollector();

        expect(damagePC(aria, 12, false, state, { db }, c)).toEqual({ hp: 0, died: false });
        expect(state.dyingPCs?.[aria.id]).toEqual({ successes: 0, failures: 0, stable: false });

        damagePC(aria, 3, false, state, { db }, c);
        expect(state.dyingPCs?.[aria.id].failures).toBe(1);

        const final = damagePC(aria, 3, true, state, { db }, c); // crit = 2 failures
        expect(final.died).toBe(true);
        expect(db.getCharacter(aria.id)?.died_at).not.toBeNull();
        expect(types(c.events)).toEqual(expect.arrayContaining(['dying_start', 'death_save', 'character_died']));
    });

    it('kills instantly on massive damage', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const result = damagePC(aria, 24, false, db.loadGameState(campaignId), { db }, new CombatEventCollector());
        expect(result.died).toBe(true);
    });

    it('healing a dying character brings them back', () => {
        const { db, campaignId } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        const c = new CombatEventCollector();
        damagePC(aria, 12, false, state, { db }, c);
        expect(healPC(aria, 5, state, { db }, c)).toEqual({ hp: 5, hp_max: 12 });
        expect(state.dyingPCs?.[aria.id]).toBeUndefined();
        expect(c.events.at(-2)).toMatchObject({ type: 'dying_end', reason: 'healed' });
    });
});

describe('spells', async () => {
    it('enemy saving throws use the SRD monster ability score', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, WIZARD);
        const [bram] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        state.enemies = [{ id: 'g1', name: 'Goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25, srd_index: 'goblin' }];

        restore = maxRolls();
        const c = new CombatEventCollector();
        await resolveCast(bram, 'burning hands', 'goblin', state, [bram], ctx, c);

        // DC 8 + INT 3 + prof 2 = 13; goblin DEX 14 → +2; d20 20 + 2 = 22 saves for half of 18
        expect(c.events.find(e => e.type === 'save')).toMatchObject({ dc: 13, modifier: 2, total: 22, saved: true });
        expect(state.enemies[0].hp).toBe(0);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(1);
    });

    it('refuses leveled spells with no slots left', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, WIZARD);
        const [bram] = db.getCampaignCharacters(campaignId);
        db.useSpellSlot(bram.id, 1);
        db.useSpellSlot(bram.id, 1);
        const state = db.loadGameState(campaignId);
        state.enemies = [GOBLIN()];
        const c = new CombatEventCollector();
        expect(await resolveCast(bram, 'magic missile', 'goblin', state, [bram], ctx, c)).toBe(false);
        expect(c.textLines[0]).toMatch(/no level 1 spell slots remaining! Nothing happened; Bram can still act/);
        expect(state.enemies[0].hp).toBe(7);
    });

    it('checks the target before rolling or spending a slot', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, WIZARD);
        const [bram] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId); // an empty room

        const c = new CombatEventCollector();
        expect(await resolveCast(bram, 'fire bolt', 'lookout', state, [bram], ctx, c)).toBe(false);
        expect(await resolveCast(bram, 'magic missile', 'lookout', state, [bram], ctx, c)).toBe(false);
        expect(await resolveCast(bram, 'burning hands', undefined, state, [bram], ctx, c)).toBe(false);
        expect(await resolveCast(bram, 'cure wounds', 'Zed', state, [bram], ctx, c)).toBe(false);

        expect(types(c.events).filter(t => t !== 'text')).toEqual([]); // no rolls, no damage
        expect(c.textLines[0]).toBe('No target "lookout". No enemies are standing here. Nothing happened; Bram can still act.');
        expect(c.textLines[2]).toMatch(/can't cast Burning Hands: no enemies are standing here/);
        expect(c.textLines[3]).toMatch(/can't cast Cure Wounds on "Zed": no party member or NPC here by that name/);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);
    });

    it('a slain enemy is not a target', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const [aria] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        state.enemies = [{ ...GOBLIN(), hp: 0 }, { ...GOBLIN(), id: 'g2', name: 'Goblin Archer' }];

        const c = new CombatEventCollector();
        expect(await resolveAttack(aria, 'goblin', state, [aria], ctx, c)).toBe(true);
        expect(c.events.find(e => e.type === 'attack')).toMatchObject({ target: 'Goblin Archer' });

        state.enemies[1].hp = 0;
        const again = new CombatEventCollector();
        expect(await resolveAttack(aria, 'goblin', state, [aria], ctx, again)).toBe(false);
        expect(again.textLines[0]).toMatch(/No target "goblin". No enemies are standing here/);
    });

    it('floors weapon damage at 1 so negative modifiers never heal targets', async () => {
        const { db, campaignId, ctx } = setup();
        // STR 6 (-2) unarmed strike (damage '1'): raw damage is -1, must floor to 1.
        addCharacter(db, campaignId, {
            ...WIZARD,
            stats: { ...WIZARD.stats!, str: 6 },
            inventory: { equipped: {}, items: [], gold: 0 },
        });
        const [bram] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        state.enemies = [GOBLIN()];

        // Roll 19 on d20 (hits AC 15 with +0, not a crit)
        restore = setRandomSource(() => 0.94);
        const c = new CombatEventCollector();
        expect(await resolveAttack(bram, 'goblin', state, [bram], ctx, c)).toBe(true);
        expect(state.enemies[0].hp).toBe(6);
        expect(c.events.find(e => e.type === 'damage')).toMatchObject({ amount: 1 });
    });

    it('refuses spells the caster does not know and supports upcasting', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...WIZARD, level: 3 });
        addCharacter(db, campaignId, FIGHTER);
        const chars = db.getCampaignCharacters(campaignId);
        const [bram, aria] = chars;
        const state = db.loadGameState(campaignId);
        state.enemies = [GOBLIN()];

        // Wizard cannot cast Cleric's Cure Wounds on a valid party member
        const c1 = new CombatEventCollector();
        expect(await resolveCast(bram, 'cure wounds', 'Aria', state, chars, ctx, c1)).toBe(false);
        expect(c1.textLines[0]).toMatch(/doesn't know or have Cure Wounds prepared/);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);

        // Non-caster Fighter cannot cast Fire Bolt
        const c2 = new CombatEventCollector();
        expect(await resolveCast(aria, 'fire bolt', 'goblin', state, chars, ctx, c2)).toBe(false);
        expect(c2.textLines[0]).toMatch(/Aria cannot cast spells/);

        // Exhaust all level-1 slots on a level-3 Wizard; Magic Missile upcasts using a level-2 slot
        for (let i = 0; i < 4; i++) db.useSpellSlot(bram.id, 1);
        restore = minRolls();
        const c3 = new CombatEventCollector();
        expect(await resolveCast(bram, 'magic missile', 'goblin', state, chars, ctx, c3)).toBe(true);
        expect(c3.textLines[0]).toMatch(/level 2 spell slot \(upcasting Magic Missile\)/);
        expect(db.getSpellState(bram.id)?.slots[2].used).toBe(1);
    });

    it('prints "no damage on save" for save-or-nothing spells like Sacred Flame', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { name: 'Cora', race: 'Human', class: 'cleric', level: 1, stats: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 12 } });
        const [cora] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        state.enemies = [GOBLIN()];

        restore = maxRolls(); // Goblin saves -> 0 damage
        const c = new CombatEventCollector();
        expect(await resolveCast(cora, 'sacred flame', 'goblin', state, [cora], ctx, c)).toBe(true);
        expect(c.textLines[0]).toContain('(no damage on save)');
        expect(c.textLines[0]).not.toContain('(half on save)');
        expect(state.enemies[0].hp).toBe(7);
    });

    it('requires a target for single-target spells like Magic Missile and Sacred Flame without spending a slot', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, WIZARD);
        addCharacter(db, campaignId, { name: 'Cora', race: 'Human', class: 'cleric', level: 1, stats: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 12 } });
        const [bram, cora] = db.getCampaignCharacters(campaignId);
        const state = db.loadGameState(campaignId);
        state.enemies = [GOBLIN()];

        const c1 = new CombatEventCollector();
        expect(await resolveCast(bram, 'magic missile', undefined, state, [bram, cora], ctx, c1)).toBe(false);
        expect(c1.textLines[0]).toMatch(/at what target\? Nothing happened; Bram can still act/);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);
        expect(state.enemies[0].hp).toBe(7);
        expect(c1.events.filter(e => e.type !== 'text')).toEqual([]);

        const c2 = new CombatEventCollector();
        expect(await resolveCast(cora, 'sacred flame', undefined, state, [bram, cora], ctx, c2)).toBe(false);
        expect(c2.textLines[0]).toMatch(/at what target\? Nothing happened; Cora can still act/);
        expect(state.enemies[0].hp).toBe(7);

        // Area-of-effect spells still work without an explicit target
        restore = minRolls();
        const c3 = new CombatEventCollector();
        expect(await resolveCast(bram, 'burning hands', undefined, state, [bram, cora], ctx, c3)).toBe(true);
        expect(state.enemies[0].hp).toBeLessThan(7);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(1);
    });
});

describe('dodge, help, and XP persistence', () => {
    it('Dodge imposes disadvantage on incoming attacks and clears on the actor\'s next turn', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        // Fixed sequence: Aria init 20, Goblin init 1 -> Aria goes first.
        // Then Goblin attacks Aria with disadvantage: rolls [19, 2] -> takes 2 (MISS).
        const seq = [0.99, 0.0, 0.94, 0.06];
        let i = 0;
        restore = setRandomSource(() => seq[i++] ?? 0.5);

        await run(startCombat, ctx, { enemy_names: [] });
        const { result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'dodge' });
        const goblinAtk = result.details.events!.find(e => e.type === 'attack');
        expect(goblinAtk).toMatchObject({ attacker: 'Goblin', target: 'Aria', roll: 2, hit: false, rolls: [19, 2], rollMode: 'disadvantage' });
        expect(result.content[0].text).toContain('disadvantage: [19, 2] → 2');

        // Start of Aria's Round 2 turn: Dodge has expired
        expect(db.loadGameState(campaignId).combat?.dodging).toEqual([]);
    });

    it('Help grants advantage on the ally\'s next attack, then is consumed', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        addCharacter(db, campaignId, WIZARD);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        // Init: Aria 20, Bram 15, Goblin 1.
        // Aria helps Bram. Bram attacks with advantage: rolls [2, 18] -> takes 18 (HIT).
        const seq = [0.99, 0.72, 0.0, 0.06, 0.89, 0.5];
        let i = 0;
        restore = setRandomSource(() => seq[i++] ?? 0.5);

        await run(startCombat, ctx, { enemy_names: [] });
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'help', target: 'Bram' });
        expect(db.loadGameState(campaignId).combat?.helped).toHaveLength(1);

        const { result } = await run(unitAction, ctx, { character_name: 'Bram', action_type: 'cast', target: 'goblin', detail: 'Fire Bolt' });
        const bramAtk = result.details.events!.find(e => e.type === 'attack' && e.attacker === 'Bram');
        expect(bramAtk).toMatchObject({ attacker: 'Bram', roll: 18, hit: true, rolls: [2, 18], rollMode: 'advantage' });
        expect(result.content[0].text).toContain('advantage: [2, 18] → 18');
        expect(db.loadGameState(campaignId).combat?.helped).toEqual([]);
    });

    it('awards SRD monster XP to surviving characters and notes level-up readiness', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER);
        // Pre-load XP just under the level-2 threshold (300 XP)
        db.addXp(aria.id, 260);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });

        restore = maxRolls();
        const { text } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'goblin' });
        expect(db.getCharacter(aria.id)?.xp).toBe(310);
        expect(text).toContain('Level up ready: Aria (310/300 XP — ready for level 2!)');
    });
});

describe('campaign NPC combat and consequences', () => {
    it('attacking Elder Maren starts combat, killing her marks her dead, drops loot, and blocks talking/re-attacking', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, FIGHTER); // 10gp
        db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
        await run(moveTo, ctx, { location: 'millhaven' });

        // Aria attacks Elder Maren out of combat; maxRolls = crit 19 dmg vs 6 HP → instant kill.
        restore = maxRolls();
        const { text, result } = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Elder Maren' });
        expect(types(result.details.events)).toEqual(expect.arrayContaining(['combat_start', 'attack', 'damage', 'combat_end']));
        expect(text).toContain('Elder Maren is slain!');
        expect(text).toContain('Loot on Elder Maren: 50gp, Gnarled Walking Stick.');

        const after = db.loadGameState(campaignId);
        expect(after.combat?.active).toBe(false);
        expect(after.npcs?.elder_maren?.status).toBe('dead');
        expect(after.npcs?.elder_maren?.hp).toBe(0);

        // State note moves Elder Maren to Fallen NPCs and shows her dropped loot
        const note = buildStateNote(db, campaignId);
        expect(note).toContain('Fallen NPCs here: Elder Maren.');
        expect(note).not.toMatch(/^NPCs here:.*Elder Maren/m);
        expect(note).toContain('50gp (on Elder Maren)');
        expect(note).toContain('Gnarled Walking Stick (on Elder Maren)');

        // Can't trade with or re-attack dead Elder Maren
        expect((await run(tradeWithNpc, ctx, { action: 'browse', character_name: 'Aria', npc: 'Elder Maren' })).text).toContain('Elder Maren is dead.');
        expect((await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Elder Maren' })).text).toContain('already dead');

        // Can loot her 50gp and walking stick with take_item
        const lootGold = await run(takeItem, ctx, { character_name: 'Aria', item: '50gp' });
        expect(lootGold.text).toContain('+50gp (on Elder Maren)');
        expect(db.getCharacter(aria.id)?.inventory?.gold).toBe(60);

        const lootStick = await run(takeItem, ctx, { character_name: 'Aria', item: 'Gnarled Walking Stick' });
        expect(lootStick.text).toContain('Aria takes Gnarled Walking Stick.');
        expect(db.getCharacter(aria.id)?.inventory?.items.find(i => i.index === 'club')?.name).toBe('Gnarled Walking Stick');
    });

    it('pulls bystander NPCs into active combat and uses custom NPC attack stats', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...FIGHTER, hp_max: 30 });
        db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
        await run(moveTo, ctx, { location: 'millhaven' });

        // Start combat with Elder Maren (minRolls: Aria init 1+2=3, Maren init 1+1=2 → Aria goes first)
        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Elder Maren'] });
        expect(db.loadGameState(campaignId).combat?.enemies.map(e => e.name)).toEqual(['Elder Maren']);

        // DM pulls Brin the Smith into the ongoing fight (Brin has custom +5 / 1d8+3, NOT thug Mace +4 / 1d6+2)
        const joined = await run(startCombat, ctx, { enemy_names: ['Brin the Smith'] });
        expect(joined.text).toContain('Brin the Smith joins the fight');
        const combat = db.loadGameState(campaignId).combat!;
        expect(combat.enemies.map(e => e.name)).toEqual(['Elder Maren', 'Brin the Smith']);
        // Current turn still belongs to Aria
        expect(combat.initiative[combat.currentTurn].name).toBe('Aria');

        // Let Brin take a turn (maxRolls: Brin rolls 20 + 5 = 25 crit with 1d8+3 -> 8*2+3 = 19 damage)
        restore();
        restore = maxRolls();
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'dash' });
        const dodge = await run(endTurn, ctx, { character_name: 'Aria' });
        const brinAtk = dodge.result.details.events!.find(e => e.type === 'attack' && e.attacker === 'Brin the Smith');
        expect(brinAtk).toMatchObject({ attacker: 'Brin the Smith', modifier: 5, hit: true, crit: true });
        const brinDmg = dodge.result.details.events!.find(e => e.type === 'damage' && e.attacker === 'Brin the Smith');
        expect(brinDmg).toMatchObject({ attacker: 'Brin the Smith', formula: '1d8+3', amount: 19 });
    });

    it('persists NPC wounds and hostility when fleeing, and allows healing an NPC without starting combat', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, FIGHTER);
        const cleric = addCharacter(db, campaignId, {
            ...WIZARD,
            name: 'Cleric',
            class: 'cleric',
            hp_max: 30,
            stats: { str: 10, dex: 10, con: 12, int: 10, wis: 16, cha: 10 },
        });
        db.updateCharacter(cleric.id, {
            spell_state: { slots: { 1: { max: 2, used: 0 } }, knownSpells: ['cure-wounds'], preparedSpells: ['cure-wounds'], cantrips: [] },
        });
        db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
        await run(moveTo, ctx, { location: 'millhaven' });

        // Hit Brin (26 HP) with Aria's longsword (maxRolls: crit 21 dmg w/ Dueling → Brin 5/26 HP), then flee to Forest Trail
        restore = maxRolls();
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Brin' });
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith).toMatchObject({ status: 'alive', hp: 5, hp_max: 26, hostile: true });

        await run(moveTo, ctx, { location: 'forest_trail' });
        const back = await run(moveTo, ctx, { location: 'millhaven' });
        expect(back.text).toContain('**Brin the Smith** (merchant, HOSTILE, HP 5/26)');

        // Healing Brin out of combat does NOT start combat and restores his HP (8 + 3 WIS + 3 Disciple of Life = 14)
        const heal = await run(unitAction, ctx, { character_name: 'Cleric', action_type: 'cast', target: 'Brin', detail: 'Cure Wounds' });
        expect(heal.text).toContain('Cleric casts Cure Wounds on Brin the Smith');
        expect(heal.text).toContain('Brin the Smith HP: 19/26');
        expect(db.loadGameState(campaignId).combat?.active ?? false).toBe(false);
        expect(db.loadGameState(campaignId).npcs?.brin_the_smith?.hp).toBe(19);
    });
});

describe('class features in combat', () => {
    const BARBARIAN = {
        name: 'Poopman', race: 'Human', class: 'Barbarian', level: 1,
        stats: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
    };
    const ROGUE = {
        name: 'Vex', race: 'Elf', class: 'Rogue', level: 1,
        stats: { str: 10, dex: 16, con: 12, int: 12, wis: 10, cha: 14 },
    };

    it('Barbarian Rage is a bonus action (allows attacking same turn), adds +2 melee STR damage, halves physical damage, and clears on combat end', async () => {
        const { db, campaignId, ctx } = setup();
        const barb = addCharacter(db, campaignId, BARBARIAN);
        db.saveGameState(campaignId, {
            combat: null,
            enemies: [{ id: 'e1', name: 'Tough Brute', hp: 40, hp_max: 40, ac: 10, attack_bonus: 6, damage: '1d8+4', cr: 1 }],
        });

        // Start combat with Barbarian winning initiative
        let idx = 0;
        const initSeq = [0.95, 0.05]; // Barb 20+1, Brute 2+3 -> Barb goes first
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const turn = createPlayerTurn('Poopman', [barb.id]);
        const msgCtx = { ...ctx, turn };

        // 1) Bonus action Rage does NOT consume turn action
        const raged = await run(useFeature, msgCtx, { character_name: 'Poopman', feature: 'rage' });
        expect(raged.text).toContain('enters a Rage!');
        expect(raged.text).toContain('+2 melee STR damage');
        expect(raged.text).toContain('(1/2 uses left until long rest)');
        expect(turn.actionUsed).toBe(false);
        expect(buildStateNote(db, campaignId)).toContain('Poopman 14/14 HP (raging)');

        // 2) Attack in the SAME message: Greataxe 1d12 (roll 10) + STR 2 + Rage 2 = 14 damage;
        //    then Brute counterattacks for 1d8+4 (roll 6+4 = 10) -> halved by Rage to 5 damage!
        const combatSeq = [
            0.5,       // Poopman d20 = 11 (+4 = 15 vs AC 10 -> HIT)
            9 / 12,    // Greataxe d12 = 10 -> 10 + 2 STR + 2 Rage = 14 damage
            0.5,       // Brute d20 = 11 (+6 = 17 vs AC 13 -> HIT)
            5 / 8,     // Brute 1d8 = 6 + 4 = 10 raw -> halved to 5!
        ];
        idx = 0;
        restore = setRandomSource(() => combatSeq[idx++] ?? 0.5);
        const attacked = await run(unitAction, msgCtx, { character_name: 'Poopman', action_type: 'attack', target: 'Tough Brute' });
        expect(attacked.text).toContain('HIT for 14 damage (1d12+2 +2 Rage)');
        expect(attacked.text).toContain('HIT for 5 damage (halved from 10 by Rage)');
        expect(db.getCharacter(barb.id)?.hp_current).toBe(9); // 14 - 5 = 9
        restore();

        // 3) Finish combat -> Rage clears automatically
        const state = db.loadGameState(campaignId);
        state.combat!.enemies[0].hp = 1;
        db.saveGameState(campaignId, state);
        restore = maxRolls();
        await run(unitAction, ctx, { character_name: 'Poopman', action_type: 'attack', target: 'Tough Brute' });
        expect(db.loadGameState(campaignId).raging).toBeUndefined();
    });

    it('unit_action delegates feature names like "rage" to use_feature without wasting the turn', async () => {
        const { db, campaignId, ctx } = setup();
        const barb = addCharacter(db, campaignId, BARBARIAN);
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin' }] });
        let idx = 0;
        const initSeq = [0.95, 0.05]; // Poopman wins initiative
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const turn = createPlayerTurn('Poopman', [barb.id]);
        const res = await run(unitAction, { ...ctx, turn }, { character_name: 'Poopman', action_type: 'rage' });
        expect(res.text).toContain('enters a Rage!');
        expect(turn.actionUsed).toBe(false);
        expect(db.loadGameState(campaignId).raging).toContain(barb.id);
    });

    it('Barbarian L2 Reckless Attack grants advantage both ways and Danger Sense gives DEX save advantage', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, { ...BARBARIAN, level: 2 });
        db.saveGameState(campaignId, {
            combat: null,
            enemies: [{ id: 'e1', name: 'Brute', hp: 30, hp_max: 30, ac: 14, attack_bonus: 3, damage: '1d6+1', cr: 0.5 }],
        });

        let idx = 0;
        const initSeq = [0.95, 0.05];
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const reck = await run(useFeature, ctx, { character_name: 'Poopman', feature: 'reckless_attack' });
        expect(reck.text).toContain('activates Reckless Attack');

        // Barb attacks with advantage [3, 16] -> 16+4=20 HIT; Brute counterattacks with advantage [2, 18] -> 18+3=21 HIT
        const seq = [0.11, 0.76, 0.5, 0.06, 0.86, 0.5];
        idx = 0;
        restore = setRandomSource(() => seq[idx++] ?? 0.5);
        const atk = await run(unitAction, ctx, { character_name: 'Poopman', action_type: 'attack', target: 'Brute' });
        expect(atk.text).toContain('d20 advantage: [3, 16] → 16');
        expect(atk.text).toContain('d20 advantage: [2, 18] → 18');
        restore();

        // Danger Sense: DEX save rolls with advantage ([2, 17] -> 17 + 1 DEX = 18)
        const saveSeq = [0.06, 0.81];
        idx = 0;
        restore = setRandomSource(() => saveSeq[idx++] ?? 0.5);
        const [char] = db.getCampaignCharacters(campaignId);
        const save = rollPcSave(char, 'dex', 15, db.loadGameState(campaignId));
        expect(save.roll).toBe(17);
        expect(save.saved).toBe(true);
        expect(save).toMatchObject({ rolls: [2, 17], rollMode: 'advantage' });
    });

    it('Fighter Second Wind heals as a bonus action and Action Surge grants a second Action on the same turn', async () => {
        const { db, campaignId, ctx } = setup();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, level: 2 });
        db.setHpCurrent(aria.id, 5);
        db.saveGameState(campaignId, {
            combat: null,
            enemies: [{ id: 'e1', name: 'Ogre', hp: 50, hp_max: 50, ac: 10, attack_bonus: 2, damage: '1d4', cr: 1 }],
        });

        let idx = 0;
        const initSeq = [0.95, 0.05];
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const turn = createPlayerTurn('Aria', [aria.id]);
        const msgCtx = { ...ctx, turn };

        // Second Wind (bonus action): rolls 1d10(5) + 2 = 7 HP -> 12/20
        restore = setRandomSource(() => 0.45);
        const sw = await run(useFeature, msgCtx, { character_name: 'Aria', feature: 'second_wind' });
        expect(sw.text).toContain('uses Second Wind, recovering 7 HP');
        expect(db.getCharacter(aria.id)?.hp_current).toBe(12);
        expect(turn.actionUsed).toBe(false);

        // Action Surge (free): allows 2 attacks in the same message before enemy goes
        const surge = await run(useFeature, msgCtx, { character_name: 'Aria', feature: 'action_surge' });
        expect(surge.text).toContain('uses Action Surge');

        const first = await run(unitAction, msgCtx, { character_name: 'Aria', action_type: 'attack', target: 'Ogre' });
        expect(first.text).toContain('Action Surge: Aria gets another Action this turn!');
        expect(turn.actionUsed).toBe(false);

        const second = await run(unitAction, msgCtx, { character_name: 'Aria', action_type: 'attack', target: 'Ogre' });
        expect(second.text).toContain('Ogre attacks Aria');
        expect(turn.actionUsed).toBe(true);
    });

    it('Rogue Sneak Attack adds 1d6 with an ally present and L2 Cunning Action works as a bonus action', async () => {
        const { db, campaignId, ctx } = setup();
        const vex = addCharacter(db, campaignId, { ...ROGUE, level: 2 });
        addCharacter(db, campaignId, FIGHTER); // conscious ally enables Sneak Attack
        db.saveGameState(campaignId, {
            combat: null,
            enemies: [{ id: 'e1', name: 'Ogre', hp: 40, hp_max: 40, ac: 10, attack_bonus: 2, damage: '1d4', cr: 1 }],
        });

        let idx = 0;
        const initSeq = [0.95, 0.1, 0.05]; // Vex goes first
        restore = setRandomSource(() => initSeq[idx++] ?? 0.5);
        await run(startCombat, ctx, { enemy_names: [] });
        restore();

        const turn = createPlayerTurn('Vex', [vex.id]);
        const msgCtx = { ...ctx, turn };

        // Cunning Action: Disengage as bonus action doesn't end turn
        const cunning = await run(useFeature, msgCtx, { character_name: 'Vex', feature: 'cunning_disengage' });
        expect(cunning.text).toContain('uses Cunning Action and disengages');
        expect(cunning.text).toContain('as a bonus action');
        expect(turn.actionUsed).toBe(false);

        // Attack with Rapier (finesse): 1d8(4) + DEX 3 + 1d6(5) Sneak Attack = 12
        const atkSeq = [0.5, 3 / 8, 4 / 6];
        idx = 0;
        restore = setRandomSource(() => atkSeq[idx++] ?? 0.5);
        const hit = await run(unitAction, msgCtx, { character_name: 'Vex', action_type: 'attack', target: 'Ogre' });
        expect(hit.text).toContain('HIT for 12 damage (1d8+3 +5 Sneak Attack (1d6))');
    });

    it('Wizard Arcane Recovery restores expended spell slots out of combat once per long rest', async () => {
        const { db, campaignId, ctx } = setup();
        const bram = addCharacter(db, campaignId, WIZARD);
        db.useSpellSlot(bram.id, 1);
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(1);

        const rec = await run(useFeature, ctx, { character_name: 'Bram', feature: 'arcane_recovery' });
        expect(rec.text).toContain('uses Arcane Recovery, restoring spell slot: Level 1');
        expect(db.getSpellState(bram.id)?.slots[1].used).toBe(0);

        // Second use before long rest is refused
        db.useSpellSlot(bram.id, 1);
        const again = await run(useFeature, ctx, { character_name: 'Bram', feature: 'arcane_recovery' });
        expect(again.text).toContain('no Arcane Recovery uses left');
    });

    it('Cleric L2 Channel Divinity: Preserve Life heals a wounded ally up to half max HP', async () => {
        const { db, campaignId, ctx } = setup();
        addCharacter(db, campaignId, {
            name: 'Cora', race: 'Human', class: 'Cleric', level: 2,
            stats: { str: 12, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
        });
        const aria = addCharacter(db, campaignId, { ...FIGHTER, hp_max: 20 });
        db.setHpCurrent(aria.id, 2);

        const heal = await run(useFeature, ctx, { character_name: 'Cora', feature: 'preserve_life', target: 'Aria' });
        expect(heal.text).toContain('channels Preserve Life on Aria, restoring 8 HP'); // capped at half of 20 = 10 (2 + 8)
        expect(db.getCharacter(aria.id)?.hp_current).toBe(10);

        // Already at half HP -> refused without spending use (after recharging)
        const refused = await run(useFeature, ctx, { character_name: 'Cora', feature: 'preserve_life', target: 'Aria' });
        expect(refused.text).toContain('no Channel Divinity: Preserve Life uses left');
    });
});

function GOBLIN() {
    return { id: 'g1', name: 'Goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25, srd_index: 'goblin' };
}
