import { describe, expect, it } from 'vitest';
import type { CombatEvent } from '../src/lib/types';
import { combatLogRows } from '../src/components/combat/combat-log';

const attack: CombatEvent = { type: 'attack', attacker: 'Aria', target: 'Goblin 1', roll: 16, modifier: 4, total: 20, ac: 15, hit: true };
const damage: CombatEvent = { type: 'damage', attacker: 'Aria', target: 'Goblin 1', amount: 7, formula: '1d8+2', hp: 0, hp_max: 7, killed: true };
const text = (content: string): CombatEvent => ({ type: 'text', content });

describe('compact combat log', () => {
    it('combines an attack, damage and duplicate narration into one action with expandable arithmetic', () => {
        const rows = combatLogRows([attack, damage, text('Aria attacks Goblin 1 with a sword: rolled 20 vs AC 15. HIT for 7 damage.')]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ key: 0, actor: 'Aria', action: 'attacks', target: 'Goblin 1', result: '7 damage · Slain', roll: '20 vs AC 15', tone: 'damage' });
        expect(rows[0].details.join('\n')).toContain('16+4 = 20');
        expect(rows[0].details.join('\n')).toContain('1d8+2');
    });

    it('shows a miss once and keeps distinct attacks separate, even against the same target', () => {
        const miss: CombatEvent = { ...attack, hit: false, roll: 1, total: 5, fumble: true };
        const rows = combatLogRows([miss, { type: 'miss', attacker: 'Aria', target: 'Goblin 1' }, text('Aria attacks Goblin 1: rolled 5 vs AC 15. MISS.'), attack, damage]);
        expect(rows).toHaveLength(2);
        expect(rows.map(r => r.result)).toEqual(['Miss', '7 damage · Slain']);
    });

    it('combines a spell preamble, saving throw and damage without hiding another target', () => {
        const save: CombatEvent = { type: 'save', target: 'Goblin 1', ability: 'dex', dc: 12, roll: 14, modifier: 2, total: 16, saved: true };
        const spellDamage: CombatEvent = { ...damage, spell: 'Burning Hands', amount: 3, hp: 4, killed: false };
        const rows = combatLogRows([
            text('Aria casts Burning Hands! DC 12 DEX save. Damage: 6 fire (half on save).'),
            save, spellDamage, text('Goblin 1 SAVES (rolled 16) — takes 3 damage. HP: 4/7.'),
            { ...save, target: 'Goblin 2', saved: false }, { ...spellDamage, target: 'Goblin 2', amount: 6, hp: 1 },
        ]);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ actor: 'Aria', action: 'casts Burning Hands at', target: 'Goblin 1', result: '3 damage · Saved', roll: '16 vs DC 12' });
        expect(rows[1]).toMatchObject({ target: 'Goblin 2', result: '6 damage · Failed save' });
    });

    it('combines healing with the preceding recovery event and retains feature-use details', () => {
        const rows = combatLogRows([
            { type: 'dying_end', characterId: 'a', name: 'Aria', reason: 'healed' }, text('Aria regains consciousness.'),
            { type: 'heal', caster: 'Bram', target: 'Aria', amount: 5, formula: '5', hp: 5, hp_max: 12 },
            text('Bram channels Preserve Life on Aria, restoring 5 HP. Aria HP: 5/12. (0/1 left until short or long rest)'),
        ]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actor: 'Bram', action: 'heals', target: 'Aria', result: '+5 HP · Back up', tone: 'heal' });
        expect(rows[0].details.join('\n')).toContain('0/1 left');
    });

    it('keeps death-save consequences together, and keeps distinct text-only actions visible', () => {
        const rows = combatLogRows([
            { type: 'death_save', characterId: 'a', name: 'Aria', roll: 1, result: 'nat_1_fail', failures: 3 },
            text('Aria death save: NAT 1! +2 failures (3/3).'),
            { type: 'character_died', characterId: 'a', name: 'Aria' }, text('Aria has died.'),
            text('Bram takes the Dodge action. Attacks against Bram have disadvantage until next turn.'),
            { type: 'turn_prompt', name: 'Seren', characterType: 'pc' }, text("Seren's turn. What do you do?"),
            text('Action Surge: Seren gets another Action this turn!'),
        ]);
        expect(rows).toHaveLength(3);
        expect(rows[0].result).toBe('Two failures · Slain');
        expect(rows[1].action).toBe('Bram takes the Dodge action.');
        expect(rows[1].details[0]).toContain('disadvantage');
        expect(rows[2].action).toContain('Action Surge');
    });

    it('omits roster dumps, separates rounds, and updates a revealed action without future damage', () => {
        expect(combatLogRows([{ type: 'party_status', members: [] }, { type: 'enemy_status', enemies: [] }])).toEqual([]);
        const partial = combatLogRows([attack]);
        const complete = combatLogRows([attack, damage, { type: 'round', number: 2 }, text('--- Round 2 ---')]);
        expect(partial[0].result).toBe('Hit');
        expect(partial[0].details.join('\n')).not.toContain('7 damage');
        expect(complete[0].key).toBe(partial[0].key);
        expect(complete).toHaveLength(2);
        expect(complete[1]).toMatchObject({ kind: 'round', action: 'Round 2' });
    });

    it('never merges consequences across a turn boundary', () => {
        const rows = combatLogRows([attack, { type: 'turn_prompt', name: 'Bram', characterType: 'ally' }, damage]);
        expect(rows).toHaveLength(2);
    });
});
