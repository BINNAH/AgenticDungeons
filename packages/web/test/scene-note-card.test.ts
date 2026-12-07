import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ToolCard } from '../src/play/items';
import { parseSceneNote, SceneNoteCard } from '../src/play/SceneNoteCard';
import { isStoryTile, type ToolItem } from '../src/play/story-tiles';

function noteTool(result: string | null, isError = false): ToolItem {
    return { kind: 'tool', key: 'note-1', name: 'scene_note', result, args: {}, isError, events: [], live: false, timestamp: 1 };
}

it('parses local, global, replaced, and cleared scene_note results', () => {
    expect(parseSceneNote('Noted #1 (here, at Millhaven): The well is fouled; the villagers want it cleaned.')).toEqual({
        kind: 'added',
        id: 1,
        scope: 'Millhaven',
        everywhere: false,
        text: 'The well is fouled; the villagers want it cleaned.',
        removedIds: [],
    });

    expect(parseSceneNote('Noted #4 (everywhere): The party promised to return.')).toEqual({
        kind: 'added',
        id: 4,
        scope: 'Everywhere',
        everywhere: true,
        text: 'The party promised to return.',
        removedIds: [],
    });

    expect(parseSceneNote('Removed #2, #5. Noted #6 (here, at Millhaven): The well is clean.')).toEqual({
        kind: 'updated',
        id: 6,
        scope: 'Millhaven',
        everywhere: false,
        text: 'The well is clean.',
        removedIds: [2, 5],
    });

    expect(parseSceneNote('Removed #3.')).toEqual({
        kind: 'cleared',
        removedIds: [3],
    });
});

it('returns null for refusals, missing notes, or partial warnings so nothing is swallowed', () => {
    for (const result of [
        'Not added: there are already 12 notes here.',
        'Not added: keep a note to one short sentence (under 200 characters).',
        'No note #9.',
        'Removed #2. Not added: there are already 12 notes here.',
        'Removed #2. No note #9. Noted #3 (everywhere): Something.',
        'No notes yet. Pass "add" with a lasting fact to record it.',
    ]) {
        expect(parseSceneNote(result)).toBeNull();
    }
});

it('renders scene_note as a quiet strip outside StoryTiles with the full text inline', () => {
    const longFact = 'Millhaven\'s town well has been desecrated by Poop the Goblin, leaving the village water foul and undrinkable.';
    const item = noteTool(`Noted #1 (here, at Millhaven): ${longFact}`);
    expect(isStoryTile(item)).toBe(false);

    const html = renderToStaticMarkup(createElement(ToolCard, { item }));
    expect(html).toContain('scene-note-strip');
    expect(html).not.toContain('story-tile');
    expect(html).toContain('Scene note');
    expect(html).toContain('Millhaven');
    expect(html).toContain('leaving the village water foul and undrinkable.');
    expect(html).not.toContain('Fact recorded');
});

it('renders updated and cleared scene notes cleanly', () => {
    const updated = parseSceneNote('Removed #2. Noted #3 (here, at Millhaven): The well is clean.')!;
    const updatedHtml = renderToStaticMarkup(createElement(SceneNoteCard, { note: updated, toolKey: 'n2' }));
    expect(updatedHtml).toContain('Scene note updated');
    expect(updatedHtml).toContain('replaced #2');
    expect(updatedHtml).toContain('The well is clean.');

    const cleared = parseSceneNote('Removed #3, #4.')!;
    const clearedHtml = renderToStaticMarkup(createElement(SceneNoteCard, { note: cleared, toolKey: 'n3' }));
    expect(clearedHtml).toContain('Note cleared');
    expect(clearedHtml).toContain('Removed notes #3, #4.');
});

it('falls back to the refusal tool card when a scene_note is rejected or errored', () => {
    const refused = renderToStaticMarkup(createElement(ToolCard, {
        item: noteTool('Not added: there are already 12 notes here.'),
    }));
    expect(refused).not.toContain('scene-note-strip');
    expect(refused).toContain('border-amber-500/25');
    expect(refused).toContain('there are already 12 notes here');

    const failed = renderToStaticMarkup(createElement(ToolCard, {
        item: noteTool('Database error.', true),
    }));
    expect(failed).not.toContain('scene-note-strip');
    expect(failed).toContain('border-red-500/25');
});
