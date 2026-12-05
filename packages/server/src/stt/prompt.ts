import { getCampaignTemplate, listSpells, type GameDB } from '@agentic-dungeons/engine';

/** A bounded glossary, never story instructions or conversation text. Rebuilt for every recording. */
export function transcriptionPrompt(db: GameDB, campaignId: string): string {
    const party = db.getCampaignCharacters(campaignId);
    const state = db.loadGameState(campaignId);
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    const spells = new Map(listSpells().map(spell => [spell.index, spell.name]));
    const groups = [
        party.map(c => c.name),
        party.flatMap(c => [...(c.spell_state?.preparedSpells ?? []), ...(c.spell_state?.cantrips ?? [])]).map(id => spells.get(id) ?? id.replace(/-/g, ' ')),
        template?.npcs.map(npc => npc.name) ?? [],
        [...(template?.locations.filter(l => l.id === state.currentLocationId) ?? []), ...(template?.locations ?? [])].map(l => l.name),
        state.enemies.map(enemy => enemy.name),
    ];
    // Round-robin keeps large NPC lists from crowding out locations/spells.
    const names = new Set<string>();
    let prompt = 'Fantasy adventure vocabulary: ';
    for (let i = 0; i < Math.max(...groups.map(g => g.length)); i++) {
        for (const group of groups) {
            const name = group[i]?.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
            if (!name || names.has(name.toLowerCase())) continue;
            names.add(name.toLowerCase());
            if (prompt.length + name.length + 2 <= 900) prompt += `${name}, `;
        }
    }
    return prompt.replace(/, $/, '.');
}
