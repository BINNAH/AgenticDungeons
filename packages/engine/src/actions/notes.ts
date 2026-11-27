/**
 * scene_note: lasting facts the rules don't track (a barred door, an NPC's
 * grudge, a promise). The DM records them so the story's state survives past
 * the turn it was narrated in; the <game-state> note shows them every turn.
 */
import { Type } from '@sinclair/typebox';
import { getCampaignTemplate } from '../campaigns';
import { formatNotes, notesAt, sceneKey } from '../rules/scene';
import { defineAction, NO_CAMPAIGN, textResult } from './types';

/** Notes per scope (this location, or everywhere). Keeps the per-message state note short. */
export const MAX_NOTES = 12;
const MAX_NOTE_LENGTH = 200;

export const sceneNote = defineAction({
    name: 'scene_note',
    label: 'Scene Note',
    description: 'Record a lasting fact that no other tool tracks, so it stays true in later turns: a barred door, a fire in the hall, an NPC\'s grudge, a deal the party struck. Notes show in the game state with their #id from then on. When a note stops being true, remove it (you can remove and add in one call). Not for HP, items, gold, location, or enemies: those have their own tools.',
    parameters: Type.Object({
        add: Type.Optional(Type.String({ description: 'The fact, in one short sentence' })),
        everywhere: Type.Optional(Type.Boolean({ description: 'true if it matters wherever the party goes (a grudge, a curse, a promise). Default: it belongs to the current location.' })),
        remove: Type.Optional(Type.Array(Type.Integer(), { description: 'Ids of notes that are no longer true' })),
    }),
    async execute(ctx, params) {
        const { db, campaignId } = ctx;
        if (!campaignId) return NO_CAMPAIGN;

        const state = db.loadGameState(campaignId);
        const key = sceneKey(state);
        const lines: string[] = [];
        let notes = state.notes ?? [];

        const removeIds = params.remove ?? [];
        if (removeIds.length) {
            const gone = notes.filter(n => removeIds.includes(n.id));
            const missing = removeIds.filter(id => !gone.some(n => n.id === id));
            notes = notes.filter(n => !removeIds.includes(n.id));
            if (gone.length) lines.push(`Removed ${gone.map(n => `#${n.id}`).join(', ')}.`);
            if (missing.length) lines.push(`No note ${missing.map(id => `#${id}`).join(', ')}.`);
        }

        const text = params.add?.trim();
        if (text) {
            const everywhere = params.everywhere === true;
            const sameScope = notes.filter(n => (everywhere ? n.scene === undefined : n.scene === key));
            if (text.length > MAX_NOTE_LENGTH) {
                lines.push(`Not added: keep a note to one short sentence (under ${MAX_NOTE_LENGTH} characters).`);
            } else if (sameScope.length >= MAX_NOTES) {
                lines.push(`Not added: there are already ${MAX_NOTES} notes ${everywhere ? 'for everywhere' : 'here'}. Remove ones that are no longer true first.`);
            } else {
                const id = state.nextNoteId ?? Math.max(0, ...notes.map(n => n.id)) + 1;
                const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
                notes = [...notes, everywhere ? { id, text: sentence } : { id, text: sentence, scene: key }];
                state.nextNoteId = id + 1;
                lines.push(`Noted #${id} (${everywhere ? 'everywhere' : `here, at ${placeName(state)}`}): ${sentence}`);
            }
        }

        if (!lines.length) {
            const current = notesAt(state, key);
            const all = [...current.here, ...current.everywhere];
            return textResult(all.length
                ? `Notes: ${formatNotes(all)}\nPass "add" to record a fact, or "remove" with ids that are no longer true.`
                : 'No notes yet. Pass "add" with a lasting fact to record it.');
        }

        state.notes = notes;
        db.saveGameState(campaignId, state);
        return textResult(lines.join(' '));
    },
});

function placeName(state: { templateId?: string; currentLocationId?: string }): string {
    const template = state.templateId ? getCampaignTemplate(state.templateId) : undefined;
    return template?.locations.find(l => l.id === state.currentLocationId)?.name ?? 'the current scene';
}
