import { describe, expect, it } from 'vitest';
import type { CampaignCharacter, GameState } from '@agentic-dungeons/engine';
import { buildMomentDirectorInput, evaluateNonCombatMoment, parseMomentDecision } from '../src/images/moments';
import { scriptedLlm } from './helpers';

const baseState: GameState = {
    combat: null,
    enemies: [],
    templateId: 'goblin_cave',
    currentLocationId: 'millhaven',
    notes: [{ id: 1, text: 'SECRET cult stash under the tavern' }],
};

const baseParty: CampaignCharacter[] = [{
    id: 'pc-1',
    name: 'PoopMan',
    gender: 'male',
    race: 'Goblin',
    class: 'Rogue',
    level: 1,
    xp: 0,
    hp_max: 10,
    hp_current: 10,
    ac: 13,
    stats: null,
    inventory: null,
    spell_state: null,
    appearance: 'chaotic mud-splattered rogue with a wicked grin',
    appearance_expanded: null,
    backstory: null,
    portrait: null,
    voice_id: null,
    fighting_style: null,
    dice_appearance: null,
    created_at: 0,
    updated_at: 0,
    joined_at: 0,
    player: 'PoopMan',
    is_active: true,
    auto_combat: false,
    died_at: null,
}];

describe('parseMomentDecision', () => {
    it('parses valid JSON decisions including markdown code fences', () => {
        const parsed = parseMomentDecision('```json\n{"illustrate":true,"caption":"The Village Well Incident","description":"A chaotic rogue perches absurdly on a stone well while villagers gasp.","characters":["PoopMan","Elder Maren"],"includeLocation":true}\n```');
        expect(parsed).toEqual({
            caption: 'The Village Well Incident',
            description: 'A chaotic rogue perches absurdly on a stone well while villagers gasp.',
            characters: ['PoopMan', 'Elder Maren'],
            includeLocation: true,
        });
    });

    it('returns null for illustrate: false, missing fields, or plain non-JSON prose', () => {
        expect(parseMomentDecision('{"illustrate": false}')).toBeNull();
        expect(parseMomentDecision('{"illustrate": true, "caption": "Only caption"}')).toBeNull();
        expect(parseMomentDecision('The room falls silent.')).toBeNull();
    });
});

describe('buildMomentDirectorInput & evaluateNonCombatMoment', () => {
    it('builds secret-free context and returns the LLM decision', async () => {
        const input = buildMomentDirectorInput({
            speaker: 'PoopMan',
            playerText: 'I climb onto the village well and drop my trousers in front of everyone.',
            dmText: 'Elder Maren drops her walking stick in sheer horror as villagers scatter!',
            toolNotes: ['Elder Maren is now hostile (defiled the village well).'],
            state: baseState,
            party: baseParty,
        });
        expect(input).toContain('Millhaven');
        expect(input).toContain('PoopMan');
        expect(input).toContain('Elder Maren');
        expect(input).toContain('drops her walking stick');
        expect(input).not.toContain('SECRET');

        const yesLlm = scriptedLlm(() => ({
            text: JSON.stringify({
                illustrate: true,
                caption: 'Horror at the Village Well',
                description: 'A wild-eyed rogue perches absurdly atop a mossy stone village well while an elderly one-eyed woman drops her walking stick and villagers recoil in shock.',
                characters: ['PoopMan', 'Elder Maren'],
                includeLocation: true,
            }),
        }));
        const decision = await evaluateNonCombatMoment(yesLlm.binding, {
            speaker: 'PoopMan',
            playerText: 'I climb onto the village well.',
            dmText: 'Everyone gasps in horror!',
            toolNotes: [],
            state: baseState,
            party: baseParty,
        });
        expect(decision?.caption).toBe('Horror at the Village Well');
        expect(decision?.characters).toEqual(['PoopMan', 'Elder Maren']);

        const noLlm = scriptedLlm(() => ({ text: '{"illustrate": false}' }));
        expect(await evaluateNonCombatMoment(noLlm.binding, {
            speaker: 'PoopMan',
            playerText: 'I ask for the price of rope.',
            dmText: 'Brin says one gold.',
            toolNotes: [],
            state: baseState,
            party: baseParty,
        })).toBeNull();
    });
});
