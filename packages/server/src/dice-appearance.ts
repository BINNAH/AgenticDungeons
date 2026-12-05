import { assignedDiceAppearance, DEFAULT_DICE_APPEARANCE, findCharacter,
    type ActionResult, type Character, type DiceAppearance } from '@agentic-dungeons/engine';

export function rollerAppearance(party: Character[], campaignId: string, name: string, id?: string): DiceAppearance {
    const character = id ? party.find(c => c.id === id) : party.find(c => c.name === name);
    return { ...(character ? character.dice_appearance ?? DEFAULT_DICE_APPEARANCE : assignedDiceAppearance(`${campaignId}:${name}`)) };
}

/** Persist cosmetics in tool details, so live viewers and saved history share the same roll. */
export function withDiceAppearance(result: ActionResult, party: Character[], campaignId: string, name: string, params: unknown,
    initiative: readonly { name: string; diceAppearance?: DiceAppearance }[] = []): ActionResult {
    const appearance = (who: string, id?: string) => rollerAppearance(party, campaignId, who, id);
    const events = result.details.events?.map(event => {
        if (event.type === 'attack' || event.type === 'damage') return { ...event, diceAppearance: appearance(event.attacker) };
        if (event.type === 'save') return { ...event, diceAppearance: appearance(event.target) };
        if (event.type === 'death_save') return { ...event, diceAppearance: appearance(event.name, event.characterId) };
        if (event.type === 'initiative') return { ...event, entries: event.entries.map(entry => ({ ...entry,
            diceAppearance: initiative.find(e => e.name === entry.name)?.diceAppearance ?? appearance(entry.name) })) };
        return event;
    });
    const query = (params as { character_name?: unknown } | null)?.character_name;
    const character = name === 'skill_check' && typeof query === 'string' ? findCharacter(party, query) : null;
    return { ...result, details: { ...result.details, ...(events && { events }),
        ...(character && { diceAppearance: appearance(character.name, character.id) }) } };
}
