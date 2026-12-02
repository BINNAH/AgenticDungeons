import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DEFAULT_DICE_APPEARANCE, GameDB, isDiceAppearance, setRandomSource } from '../src';

it('persists character choices across reopen and ordinary sheet edits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dice-styles-'));
    let db = new GameDB(join(dir, 'game.db'));
    try {
        const character = db.createCharacter({ name: 'Aria' });
        expect(character.dice_appearance).toBeNull();
        const appearance = { color: 'ruby', background: 'stars' } as const;
        db.setCharacterDiceAppearance(character.id, appearance);
        expect(db.updateCharacter(character.id, { name: 'Aria Dawn' })?.dice_appearance).toEqual(appearance);
        db.close(); db = new GameDB(join(dir, 'game.db'));
        expect(db.getCharacter(character.id)?.dice_appearance).toEqual(appearance);
        expect(() => db.setCharacterDiceAppearance(character.id, { color: 'unknown', background: 'stars' } as any)).toThrow(/available styles/);
        expect(db.getCharacter(character.id)?.dice_appearance).toEqual(appearance);
        db.connection.prepare('UPDATE characters SET dice_appearance = ? WHERE id = ?').run('{bad json', character.id);
        expect(db.getCharacter(character.id)?.dice_appearance).toBeNull();
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('assigns AI companions at campaign start once, preserving player choices and rules randomness', () => {
    const db = new GameDB(':memory:');
    const random = vi.fn(() => .5), restore = setRandomSource(random);
    try {
        const campaign = db.createCampaign({ name: 'Styles' });
        const player = db.createCharacter({ name: 'Player' });
        const ally = db.createCharacter({ name: 'Companion' });
        const chosen = db.createCharacter({ name: 'Customized companion' });
        for (const c of [player, ally, chosen]) db.addCharacterToCampaign(campaign.id, c.id);
        for (const c of [ally, chosen]) db.setAutoCombat(campaign.id, c.id, true);
        db.setCharacterDiceAppearance(chosen.id, DEFAULT_DICE_APPEARANCE);
        expect(db.startCampaign(campaign.id)).toEqual([ally.id]);
        const assigned = db.getCharacter(ally.id)!.dice_appearance;
        expect(isDiceAppearance(assigned)).toBe(true);
        expect(db.getCharacter(player.id)?.dice_appearance).toBeNull();
        expect(db.getCharacter(chosen.id)?.dice_appearance).toEqual(DEFAULT_DICE_APPEARANCE);
        expect(db.startCampaign(campaign.id)).toEqual([]);
        expect(db.getCharacter(ally.id)?.dice_appearance).toEqual(assigned);
        const late = db.createCharacter({ name: 'Late companion' });
        db.addCharacterToCampaign(campaign.id, late.id); db.setAutoCombat(campaign.id, late.id, true);
        expect(db.startCampaign(campaign.id)).toEqual([late.id]);
        expect(random).not.toHaveBeenCalled();
    } finally { restore(); db.close(); }
});
