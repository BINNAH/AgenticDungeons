import { describe, expect, it } from 'vitest';
import { combatOutcomes, combatOutcomeText } from '../src/combat-outcomes';
import type { CombatEvent } from '../src/events';

const attack: CombatEvent = { type: 'attack', attacker: 'Aria', target: 'Wolf', roll: 16, modifier: 4, total: 20, ac: 13, hit: true };
const damage: CombatEvent = { type: 'damage', attacker: 'Aria', target: 'Wolf', amount: 4, formula: '1d6+2', hp: 7, hp_max: 11 };
const text = (content: string): CombatEvent => ({ type: 'text', content });
const spoken = (events: CombatEvent[]) => combatOutcomeText(combatOutcomes(events));

describe('chat combat outcomes', () => {
    it('speaks each attack once with its damage, without rolls, formulas, AC or current HP', () => {
        expect(spoken([
            attack, damage, text('Aria attacks Wolf: rolled 20 vs AC 13. HIT for 4 damage. Wolf HP: 7/11.'),
            { ...attack, hit: false }, { type: 'miss', attacker: 'Aria', target: 'Wolf' },
            text('Aria attacks Wolf: rolled 5 vs AC 13. MISS.'),
            { ...attack, crit: true }, { ...damage, amount: 8, hp: 0, killed: true },
        ])).toBe('Aria hits Wolf for 4 damage!\nAria attacks Wolf and misses!\nAria hits Wolf for 8 damage — critical hit! Wolf is slain!');
    });

    it('keeps spell targets and repeated attacks separate, omitting save arithmetic', () => {
        const save: CombatEvent = { type: 'save', target: 'Wolf', ability: 'dex', dc: 12, roll: 14, modifier: 2, total: 16, saved: true };
        expect(spoken([
            text('Aria casts Burning Hands! DC 12 DEX save. Damage: 8 fire (half on save).'),
            save, { ...damage, spell: 'Burning Hands' }, text('Wolf SAVES (rolled 16) — takes 4 damage. HP: 7/11.'),
            { ...save, target: 'Wolf 2', saved: false }, { ...damage, target: 'Wolf 2', amount: 8, spell: 'Burning Hands' },
            attack, damage, attack, damage,
        ])).toBe('Aria hits Wolf with Burning Hands for 4 damage!\nAria hits Wolf 2 with Burning Hands for 8 damage!\nAria hits Wolf for 4 damage!\nAria hits Wolf for 4 damage!');
    });

    it('includes knockouts, healing and death without duplicating their consequences', () => {
        expect(spoken([
            attack, damage, { type: 'dying_start', characterId: 'w', name: 'Wolf' },
            { type: 'dying_end', characterId: 'w', name: 'Wolf', reason: 'healed' },
            text('Wolf regains consciousness.'),
            { type: 'heal', caster: 'Bram', target: 'Wolf', amount: 5, formula: '1d8+2', hp: 5, hp_max: 11 },
            { type: 'death_save', characterId: 'a', name: 'Aria', roll: 1, result: 'nat_1_fail', failures: 3 },
            text('Aria death save: NAT 1! +2 failures (3/3).'),
            { type: 'character_died', characterId: 'a', name: 'Aria' }, text('Aria has died.'),
        ])).toBe('Aria hits Wolf for 4 damage! Wolf falls unconscious!\nBram heals Wolf for 5 HP! Wolf regains consciousness!\nAria has died.');
    });

    it('keeps milestones and defensive actions, leaving bookkeeping in the battlefield', () => {
        expect(spoken([
            { type: 'combat_start', round: 1 }, text('COMBAT BEGINS! Round 1.'),
            { type: 'initiative', entries: [] }, { type: 'party_status', members: [] }, { type: 'enemy_status', enemies: [] },
            { type: 'round', number: 2 }, text('--- Round 2 ---'),
            { type: 'turn_prompt', name: 'Bram', characterType: 'pc' }, text("Bram's turn. What do you do?"),
            text('Bram takes the Dodge action. Attacks against Bram have disadvantage until next turn.'),
            text('Aria disengages. Aria can move without provoking opportunity attacks.'),
            text('Bram dashes. Movement speed doubled this turn.'),
            text('Aria takes the Help action, giving Bram advantage on their next ability check or attack.'),
            text('Bram expends a level 1 spell slot.'),
            { type: 'combat_end', reason: 'victory', xp_total: 50, xp_each: 25 }, text('All enemies defeated! Total XP: 50.'),
        ])).toBe('Combat begins!\nBram takes the Dodge action.\nAria disengages.\nBram dashes.\nAria helps Bram.\nVictory! All enemies are defeated.');
    });

    it('does not attach a later turn’s damage to an earlier attack', () => {
        expect(spoken([attack, { type: 'turn_prompt', name: 'Bram', characterType: 'pc' }, damage]))
            .toBe('Aria hits Wolf!\nAria hits Wolf for 4 damage!');
    });
});
