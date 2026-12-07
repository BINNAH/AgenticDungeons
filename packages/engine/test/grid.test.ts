import { afterEach, describe, expect, it } from 'vitest';
import {
    buildStateNote, checkLineOfSightAndCover, combatMove, computeAoeTiles, createPlayerTurn,
    DM_SYSTEM_PROMPT, endTurn, formatCoord, getCampaignTemplate, moveTo, parseCoord,
    spawnEnemies, startCombat, unitAction,
} from '../src';
import { addCharacter, FIGHTER, maxRolls, minRolls, run, setup, WIZARD } from './helpers';

const types = (events: { type: string }[] | undefined) => (events ?? []).map(e => e.type);

let restore: (() => void) | undefined;
afterEach(() => { restore?.(); restore = undefined; });

function setupMillhaven() {
    const base = setup();
    base.db.saveGameState(base.campaignId, { combat: null, enemies: [], templateId: 'goblin_cave' });
    return base;
}

describe('2D tactical combat grid (Millhaven & 5e spatial rules)', () => {
    it('loads Millhaven 15x10 grid on combat start, emits grid_init, and formats ASCII map in <game-state>', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });

        restore = minRolls(); // Aria init 3 > Elder Maren init 2
        const started = await run(startCombat, ctx, { enemy_names: ['Elder Maren'] });
        const events = started.result.details.events ?? [];
        expect(types(events)).toContain('grid_init');

        const state = db.loadGameState(campaignId);
        const grid = state.combat?.grid;
        expect(grid).toBeDefined();
        expect(grid!.width).toBe(15);
        expect(grid!.height).toBe(10);
        expect(grid!.background).toBe('goblin-cave/millhaven-grid.jpg');
        expect(grid!.tokens[aria.id]).toMatchObject({ x: 5, y: 5, speed: 30 });
        expect(state.combat?.movementRemaining).toBe(30);
        expect(state.combat?.actionUsed).toBe(false);

        const note = buildStateNote(db, campaignId);
        expect(note).toContain('Tactical Grid (15x10');
        expect(note).toContain('Turn budget (Aria): 30ft movement left, Action ready');
        expect(note).toContain('Village Well');
        expect(DM_SYSTEM_PROMPT).toContain('combat_move');
        expect(DM_SYSTEM_PROMPT).toContain('end_turn');
    });

    it('keeps turn open when only movement or only action is spent, auto-ends when both are spent, and supports end_turn', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, hp_max: 40 });
        await run(moveTo, ctx, { location: 'millhaven' });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Brin the Smith'] });
        const turn = createPlayerTurn('Aria', [aria.id]);
        const turnCtx = { ...ctx, turn };

        // Move 10 ft north toward Brin (F6 -> F4): Action still available, turn stays on Aria
        const moved = await run(combatMove, turnCtx, { character_name: 'Aria', destination: 'F4' });
        expect(moved.text).toContain('Aria moves 10 ft to F4 (20 ft movement left)');
        let combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].id).toBe(aria.id);
        expect(combat.movementRemaining).toBe(20);
        expect(combat.actionUsed).toBe(false);

        // Attack Brin (adjacent at G4 -> 5 ft): Action spent, still has 20 ft movement -> turn stays open!
        const swung = await run(unitAction, turnCtx, { character_name: 'Aria', action_type: 'attack', target: 'Brin' });
        expect(types(swung.result.details.events)).toContain('attack');
        combat = db.loadGameState(campaignId).combat!;
        expect(combat.initiative[combat.currentTurn].id).toBe(aria.id);
        expect(combat.actionUsed).toBe(true);
        expect(combat.movementRemaining).toBe(20);
        expect(turn.actionUsed).toBe(false); // Can still move or call end_turn in this message!

        // Can't take a second main Action on the same turn
        const doubleAtk = await run(unitAction, turnCtx, { character_name: 'Aria', action_type: 'dodge' });
        expect(doubleAtk.text).toContain('already used their Action this turn');

        // Calling end_turn advances to Brin's turn and wraps back to Round 2
        const ended = await run(endTurn, turnCtx, { character_name: 'Aria' });
        expect(ended.text).toContain('Aria ends their turn.');
        expect(types(ended.result.details.events)).toContain('round');
        combat = db.loadGameState(campaignId).combat!;
        expect(combat.round).toBe(2);
        expect(combat.initiative[combat.currentTurn].id).toBe(aria.id);
        expect(combat.movementRemaining).toBe(30);
        expect(combat.actionUsed).toBe(false);
        expect(turn.actionUsed).toBe(true); // Next round requires a fresh player message
    });

    it('auto-advances turn when both Action and all Movement are expended', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, hp_max: 40 });
        await run(moveTo, ctx, { location: 'millhaven' });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Brin the Smith'] });

        // Spend Action (Dodge) while 30 ft left -> stays open
        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'dodge' });
        expect(db.loadGameState(campaignId).combat!.round).toBe(1);

        // Spend all 30 ft moving west (F6 -> A6 = 25 ft, or south/west 30 ft) -> B6 is 20ft, let's move 30ft to J6? Wait: F6 (5,5) -> A5 (0,4) is 25 ft.
        // Move F6 (5,5) -> B6 (1,5) = 20 ft, then B6 -> D6 = 10 ft -> 0 ft left -> auto-ends turn!
        await run(combatMove, ctx, { character_name: 'Aria', destination: 'B6' });
        expect(db.loadGameState(campaignId).combat!.movementRemaining).toBe(10);
        expect(db.loadGameState(campaignId).combat!.round).toBe(1);

        const lastStep = await run(combatMove, ctx, { character_name: 'Aria', destination: 'D6' });
        expect(types(lastStep.result.details.events)).toContain('round');
        expect(db.loadGameState(campaignId).combat!.round).toBe(2);
    });

    it('enforces melee reach, line of sight walls, and +2 AC half cover behind the Village Well', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const aria = addCharacter(db, campaignId, {
            ...FIGHTER,
            inventory: {
                equipped: { weapon: 'longsword', armor: 'chain-mail', shield: true },
                items: [
                    { index: 'longsword', name: 'Longsword', quantity: 1, type: 'weapon' },
                    { index: 'shortbow', name: 'Shortbow', quantity: 1, type: 'weapon' },
                ],
                gold: 10,
            },
        });
        await run(moveTo, ctx, { location: 'millhaven' });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Brin the Smith'] });

        // Aria is at F6 (5,5), Brin is at G4 (6,3) -> 10 ft away -> Longsword (5 ft reach) refused!
        const tooFar = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Brin' });
        expect(tooFar.text).toContain('10 ft away (Longsword reach: 5 ft)');
        expect(db.loadGameState(campaignId).combat!.actionUsed).toBe(false);

        // Switch Aria to shortbow and position directly south of the Village Well (G6 -> G5 well -> G4 Brin)
        db.updateCharacter(aria.id, {
            inventory: {
                equipped: { weapon: 'shortbow', armor: 'chain-mail', shield: false },
                items: [{ index: 'shortbow', name: 'Shortbow', quantity: 1, type: 'weapon' }],
                gold: 10,
            },
        });
        await run(combatMove, ctx, { character_name: 'Aria', destination: 'G6' });
        const shot = await run(unitAction, ctx, { character_name: 'Aria', action_type: 'attack', target: 'Brin' });
        const atkEvt = shot.result.details.events?.find(e => e.type === 'attack');
        // Brin's base AC is 12; shooting across the Village Well at G5 grants +2 Half Cover -> AC 14!
        expect(atkEvt).toMatchObject({ type: 'attack', ac: 14, cover: 'half' });

        // Verify solid building wall '#' blocks line of sight completely
        const grid = db.loadGameState(campaignId).combat!.grid!;
        const blocked = checkLineOfSightAndCover(grid, { x: 4, y: 1 }, { x: 9, y: 1 }, new Set());
        expect(blocked.los).toBe(false);
    });

    it('charges 10 ft per square in Mill Creek difficult terrain and 5 ft on Creek Bridge', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const aria = addCharacter(db, campaignId, FIGHTER);
        await run(moveTo, ctx, { location: 'millhaven' });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Elder Maren'] });

        // Place Aria at K4 (10,3), adjacent to Mill Creek '~' at L4 (11,3)
        const state = db.loadGameState(campaignId);
        state.combat!.grid!.tokens[aria.id] = { x: 10, y: 3, speed: 30 };
        state.combat!.movementRemaining = 30;
        db.saveGameState(campaignId, state);

        // Stepping into L4 ('~' difficult terrain) costs 10 ft -> 20 ft left
        const creekStep = await run(combatMove, ctx, { character_name: 'Aria', destination: 'L4' });
        expect(creekStep.text).toContain('Aria moves 10 ft to L4 (20 ft movement left)');

        // Stepping onto L5 ('=' wooden bridge) costs 5 ft -> 15 ft left
        const bridgeStep = await run(combatMove, ctx, { character_name: 'Aria', destination: 'L5' });
        expect(bridgeStep.text).toContain('Aria moves 5 ft to L5 (15 ft movement left)');
    });

    it('triggers Opportunity Attacks (with player roll popup for PCs) and respects Disengage', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const aria = addCharacter(db, campaignId, { ...FIGHTER, hp_max: 40 });
        const wizard = addCharacter(db, campaignId, { ...WIZARD, hp_max: 30 });
        await run(moveTo, ctx, { location: 'millhaven' });

        // Spawn a goblin standing right next to Aria at F5, while wizard stands further back at C5
        await run(spawnEnemies, ctx, { enemies: [{ name: 'goblin', display_name: 'Goblin Runner' }] });
        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Goblin Runner'] });

        // Position Aria at F6 (5,5), Goblin at F5 (5,4), Wizard at C5 (2,4)
        const state = db.loadGameState(campaignId);
        const goblin = state.combat!.enemies[0];
        state.combat!.grid!.tokens[aria.id] = { x: 5, y: 5, speed: 30 };
        state.combat!.grid!.tokens[wizard.id] = { x: 2, y: 4, speed: 30 };
        state.combat!.grid!.tokens[goblin.id] = { x: 5, y: 4, speed: 30 };
        // Ensure Aria goes first; first test Disengage lets Aria leave Goblin's reach with NO OA
        db.saveGameState(campaignId, state);

        await run(unitAction, ctx, { character_name: 'Aria', action_type: 'disengage' });
        const safeRetreat = await run(combatMove, ctx, { character_name: 'Aria', destination: 'F8' });
        const oaOnDisengage = safeRetreat.result.details.events?.filter(e => e.type === 'attack' && e.opportunity);
        expect(oaOnDisengage ?? []).toHaveLength(0);

        // Now test PC Opportunity Attack popping up onPlayerRoll when an enemy walks away from Aria!
        const rollPrompts: string[] = [];
        const oaCtx = {
            ...ctx,
            onPlayerRoll: async (req: { label: string }) => { rollPrompts.push(req.label); },
        };
        const st2 = db.loadGameState(campaignId);
        // Put Aria at F5 (5,4) right next to Goblin at G5? Wait G5 is well! Put Aria at E5 (4,4), Goblin at F5 (5,4), Wizard at I5 (8,4)
        // Wait: if Goblin targets nearest PC (Aria), Goblin won't leave Aria's reach. Put Goblin targeting Wizard via npcBrain!
        st2.combat!.grid!.tokens[aria.id] = { x: 4, y: 4, speed: 30 };
        st2.combat!.grid!.tokens[goblin.id] = { x: 5, y: 4, speed: 30 };
        st2.combat!.grid!.tokens[wizard.id] = { x: 9, y: 4, speed: 30 };
        st2.combat!.reactionUsed = [];
        db.saveGameState(campaignId, st2);

        const brainCtx = {
            ...oaCtx,
            npcBrain: {
                decideEnemyAction: async () => ({ action: 'attack' as const, target: wizard.name }),
                decideAllyAction: async () => ({ action: 'skip' as const }),
            },
        };
        restore();
        restore = maxRolls(); // Ensure OA hits and pops up both attack + damage rolls!
        await run(endTurn, brainCtx, { character_name: 'Aria' });
        const wizEnd = await run(endTurn, brainCtx, { character_name: wizard.name });
        const oaEvt = wizEnd.result.details.events?.find(e => e.type === 'attack' && e.opportunity && e.attacker === 'Aria');
        expect(oaEvt).toBeDefined();
        expect(rollPrompts.some(l => l.includes('Opportunity Attack vs Goblin Runner'))).toBe(true);
    });

    it('computes AoE spell shapes (cone, sphere, cube, line) and hits only creatures inside the template', async () => {
        const { db, campaignId, ctx } = setupMillhaven();
        const wiz = addCharacter(db, campaignId, { ...WIZARD, level: 5, hp_max: 30 });
        db.updateCharacter(wiz.id, {
            spell_state: {
                slots: { 1: { max: 4, used: 0 }, 2: { max: 3, used: 0 }, 3: { max: 2, used: 0 } },
                knownSpells: ['burning-hands', 'fireball', 'thunderwave', 'lightning-bolt'],
                preparedSpells: ['burning-hands', 'fireball', 'thunderwave', 'lightning-bolt'],
                cantrips: ['fire-bolt'],
            },
        });
        await run(moveTo, ctx, { location: 'millhaven' });
        await run(spawnEnemies, ctx, {
            enemies: [
                { name: 'goblin', display_name: 'Goblin A' },
                { name: 'goblin', display_name: 'Goblin B' },
                { name: 'goblin', display_name: 'Goblin Far' },
            ],
        });

        restore = minRolls();
        await run(startCombat, ctx, { enemy_names: ['Goblin A', 'Goblin B', 'Goblin Far'] });

        const state = db.loadGameState(campaignId);
        const [gobA, gobB, gobFar] = state.combat!.enemies;
        // Put Wizard at D5 (3,4), GobA at E5 (4,4) and GobB at F5 (5,4) directly east (within 15ft cone), GobFar at N6 (13,5) far away
        state.combat!.grid!.tokens[wiz.id] = { x: 3, y: 4, speed: 30 };
        state.combat!.grid!.tokens[gobA.id] = { x: 4, y: 4, speed: 30 };
        state.combat!.grid!.tokens[gobB.id] = { x: 5, y: 4, speed: 30 };
        state.combat!.grid!.tokens[gobFar.id] = { x: 13, y: 5, speed: 30 };
        state.combat!.currentTurn = state.combat!.initiative.findIndex(e => e.id === wiz.id);
        state.combat!.actionUsed = false;
        db.saveGameState(campaignId, state);

        const castRes = await run(unitAction, ctx, {
            character_name: wiz.name,
            action_type: 'cast',
            detail: 'Burning Hands',
            target: 'Goblin A',
        });
        const events = castRes.result.details.events ?? [];
        const aoeEvt = events.find(e => e.type === 'aoe');
        expect(aoeEvt).toMatchObject({ type: 'aoe', spell: 'Burning Hands', shape: 'cone', sizeFt: 15 });

        const damagedNames = events.filter(e => e.type === 'damage').map(e => e.type === 'damage' ? e.target : '');
        expect(damagedNames).toContain('Goblin A');
        expect(damagedNames).toContain('Goblin B');
        expect(damagedNames).not.toContain('Goblin Far');

        // Also unit-test sphere, cube, and line geometry directly
        const grid = db.loadGameState(campaignId).combat!.grid!;
        const sphere = computeAoeTiles(grid, 'sphere', 20, { x: 3, y: 4 }, { x: 8, y: 5 }, false);
        expect(sphere.tiles.length).toBeGreaterThan(20);
        const cube = computeAoeTiles(grid, 'cube', 15, { x: 3, y: 4 }, { x: 4, y: 4 }, true);
        expect(cube.tiles.every(t => t.x >= 4 && t.x <= 6 && t.y >= 3 && t.y <= 5)).toBe(true);
        const line = computeAoeTiles(grid, 'line', 30, { x: 0, y: 5 }, { x: 5, y: 5 }, true);
        expect(line.tiles.some(t => t.x === 5 && t.y === 5)).toBe(true);
    });

    it('parses and formats coordinates cleanly and validates Millhaven template dimensions', () => {
        expect(formatCoord({ x: 0, y: 0 })).toBe('A1');
        expect(formatCoord({ x: 14, y: 9 })).toBe('O10');
        expect(parseCoord('G5')).toEqual({ x: 6, y: 4 });
        const tpl = getCampaignTemplate('goblin_cave');
        const millhaven = tpl?.locations.find(l => l.id === 'millhaven');
        expect(millhaven?.grid?.rows).toHaveLength(10);
        for (const row of millhaven!.grid!.rows) {
            expect(row).toHaveLength(15);
        }
    });
});
