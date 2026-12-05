import { afterEach, expect, it, vi } from 'vitest';
import { savingThrow, setRandomSource, skillCheck, type PlayerRollRequest } from '../src';
import { pcSaveCheck, rollPcSave } from '../src/rules/combat';
import { addActiveEffect, addCondition } from '../src/rules/effects';
import { addCharacter, FIGHTER, run, setup } from './helpers';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

it('previews Guidance without drawing dice or consuming the effect when canceled', async () => {
    const { db, ctx, campaignId } = setup();
    const char = addCharacter(db, campaignId, FIGHTER);
    const state = db.loadGameState(campaignId);
    addActiveEffect(state, char.id, {
        id: 'guidance', spell: 'guidance', spellName: 'Guidance', casterId: char.id,
        slotLevel: 0, skillCheckBonusDice: '1d4',
    });
    db.saveGameState(campaignId, state);
    const random = vi.fn(() => .999);
    restore = setRandomSource(random);
    const onPlayerRoll = vi.fn(async (request: PlayerRollRequest) => {
        expect(request.check).toMatchObject({ dc: 18, modifier: 2, rollMode: 'normal', bonus: { dice: '1d4', label: 'Guidance' } });
        expect(random).not.toHaveBeenCalled();
        throw new Error('Canceled');
    });
    await expect(run(skillCheck, { ...ctx, onPlayerRoll }, { character_name: char.name, skill: 'perception', dc: 18 })).rejects.toThrow('Canceled');
    expect(db.loadGameState(campaignId)).toEqual(state);
    expect(random).not.toHaveBeenCalled();
    db.close();
});

it('previews the same advantage and Bless used by saving throw resolution', async () => {
    const { db, ctx, campaignId } = setup();
    addCharacter(db, campaignId, { ...FIGHTER, class: 'barbarian' });
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    state.raging = [char.id];
    addActiveEffect(state, char.id, {
        id: 'bless', spell: 'bless', spellName: 'Bless', casterId: char.id,
        slotLevel: 1, attackSaveBonusDice: '1d4',
    });
    db.saveGameState(campaignId, state);
    const random = vi.fn(() => .999);
    restore = setRandomSource(random);
    const onPlayerRoll = vi.fn(async (request: PlayerRollRequest) => {
        expect(request.check).toEqual(pcSaveCheck(char, 'str', 18, state));
        expect(request.check).toMatchObject({ rollMode: 'advantage', bonus: { dice: '1d4', label: 'Bless' } });
        expect(random).not.toHaveBeenCalled();
    });
    await run(savingThrow, { ...ctx, onPlayerRoll }, { character_name: char.name, ability: 'str', dc: 18 });
    expect(onPlayerRoll).toHaveBeenCalledOnce();
    expect(random).toHaveBeenCalledTimes(3);
    db.close();
});

it('matches saving throw disadvantage, cancellation, and automatic failure without preview rolls', () => {
    const { db, campaignId } = setup();
    addCharacter(db, campaignId, FIGHTER);
    const [char] = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    const random = vi.fn(() => .999);
    restore = setRandomSource(random);
    addCondition(state, char.id, { condition: 'restrained' });
    expect(pcSaveCheck(char, 'dex', 15, state).rollMode).toBe('disadvantage');
    addActiveEffect(state, char.id, { id: 'haste', spell: 'haste', spellName: 'Haste', casterId: char.id, slotLevel: 3 });
    expect(pcSaveCheck(char, 'dex', 15, state).rollMode).toBe('normal');
    addCondition(state, char.id, { condition: 'paralyzed' });
    const check = pcSaveCheck(char, 'dex', 15, state);
    expect(check.autoFailReason).toBeTruthy();
    expect(rollPcSave(char, 'dex', 15, state)).toMatchObject({ saved: false, autoFailReason: check.autoFailReason });
    expect(random).not.toHaveBeenCalled();
    db.close();
});
