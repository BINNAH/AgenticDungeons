import { expect, it } from 'vitest';
import { DEFAULT_DICE_APPEARANCE, GameDB, isDiceAppearance, type CombatEvent } from '@agentic-dungeons/engine';
import { withDiceAppearance } from '../src/dice-appearance';

it('captures the rolling character for attacks, saves, death saves, initiative, and AI enemies', () => {
    const db = new GameDB(':memory:');
    try {
        const a = db.createCharacter({ name: 'Aria' }), b = db.createCharacter({ name: 'Bram' });
        const appearance = { color: 'glacier', background: 'tavern' } as const;
        db.setCharacterDiceAppearance(a.id, appearance);
        const party = db.listCharacters();
        const events: CombatEvent[] = [
            { type: 'attack', attacker: 'Aria', target: 'Bram', roll: 15, modifier: 2, total: 17, ac: 12, hit: true },
            { type: 'save', target: 'Bram', ability: 'dex', dc: 12, roll: 9, modifier: 0, total: 9, saved: false },
            { type: 'death_save', characterId: a.id, name: 'Aria', roll: 12, result: 'success' },
            { type: 'initiative', entries: [{ name: 'Aria', characterType: 'pc', roll: 5, modifier: 2, total: 7 }] },
            { type: 'attack', attacker: 'Goblin', target: 'Aria', roll: 4, modifier: 2, total: 6, ac: 18, hit: false },
            { type: 'damage', attacker: 'Aria', target: 'Bram', amount: 6, formula: '1d6', hp: 4, hp_max: 10 },
        ];
        const original = { content: [{ type: 'text' as const, text: 'Rules results' }], details: { events } };
        const result = withDiceAppearance(original, party, 'campaign', 'unit_action', {});
        expect(result.content).toEqual(original.content);
        expect(result.details.events![0].diceAppearance).toEqual(appearance);
        expect(result.details.events![1].diceAppearance).toEqual(DEFAULT_DICE_APPEARANCE);
        expect(result.details.events![2].diceAppearance).toEqual(appearance);
        expect(result.details.events![3]).toMatchObject({ entries: [{ diceAppearance: appearance }] });
        expect(isDiceAppearance(result.details.events![4].diceAppearance)).toBe(true);
        expect(result.details.events![5].diceAppearance).toEqual(appearance);
        expect(withDiceAppearance(original, party, 'campaign', '', {}).details.events![4]).toEqual(result.details.events![4]);
        expect(events[0]).not.toHaveProperty('diceAppearance');
        db.setCharacterDiceAppearance(a.id, { color: 'rose', background: 'forest' });
        expect(result.details.events![0].diceAppearance).toEqual(appearance);
        const skill = withDiceAppearance({ content: [], details: {} }, party, 'campaign', 'skill_check', { character_name: 'ari' });
        expect(skill.details.diceAppearance).toEqual(appearance);
        expect(b.dice_appearance).toBeNull();
    } finally { db.close(); }
});
