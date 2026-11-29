import { describe, expect, it } from 'vitest';
import { dialogueVoiceText, parseDialogueLine, splitDialogueBlocks } from '../src/play/dialogue';

describe('parseDialogueLine', () => {
    it('parses bold speaker prefixes with straight or curly quotes', () => {
        expect(parseDialogueLine('**Elder Maren:** "Those devils took my cow."')).toEqual({
            speaker: 'Elder Maren',
            text: '"Those devils took my cow."',
        });
        expect(parseDialogueLine('**Brin the Smith**: “Need something sharp?”')).toEqual({
            speaker: 'Brin the Smith',
            text: '“Need something sharp?”',
        });
        expect(parseDialogueLine('> **Brin:** "Fair prices."')).toEqual({
            speaker: 'Brin',
            text: '"Fair prices."',
        });
    });

    it('matches partial streaming dialogue lines as soon as the opening quote arrives', () => {
        expect(parseDialogueLine('**Elder Maren:** "Those')).toEqual({
            speaker: 'Elder Maren',
            text: '"Those',
        });
    });

    it('parses optional stage directions on dialogue lines', () => {
        expect(parseDialogueLine('**Brin** *(panicked, shouting)*: "Get back!"')).toEqual({
            speaker: 'Brin',
            direction: 'panicked, shouting',
            text: '"Get back!"',
        });
        expect(parseDialogueLine('**Elder Maren:** *(weary sigh)* “Third raid this month.”')).toEqual({
            speaker: 'Elder Maren',
            direction: 'weary sigh',
            text: '“Third raid this month.”',
        });
    });

    it('ignores non-dialogue bold labels and narrator prefixes', () => {
        expect(parseDialogueLine('**Loot:** A dented iron dagger.')).toBeNull();
        expect(parseDialogueLine('**A locked chest.** Iron. Old.')).toBeNull();
        expect(parseDialogueLine('**DM:** "Welcome."')).toBeNull();
        expect(parseDialogueLine('**Dungeon Master:** "Roll initiative."')).toBeNull();
    });
});

describe('splitDialogueBlocks', () => {
    it('interleaves narration and NPC dialogue callouts', () => {
        const text = [
            'Brin wipes soot from his hands.',
            '',
            '**Brin the Smith:** "Need something sharp?"',
            '',
            'He gestures toward the rack.',
        ].join('\n');
        expect(splitDialogueBlocks(text)).toEqual([
            { kind: 'narration', text: 'Brin wipes soot from his hands.' },
            { kind: 'dialogue', speaker: 'Brin the Smith', text: '"Need something sharp?"' },
            { kind: 'narration', text: 'He gestures toward the rack.' },
        ]);
    });

    it('merges consecutive lines from the same speaker and separates different speakers', () => {
        const text = [
            '**Elder Maren:** "Third raid this month."',
            '',
            '**Elder Maren:** "50 gold pieces to clear the cave."',
            '**Brin the Smith:** "I can sharpen your blades first."',
        ].join('\n');
        expect(splitDialogueBlocks(text)).toEqual([
            { kind: 'dialogue', speaker: 'Elder Maren', text: '"Third raid this month."\n\n"50 gold pieces to clear the cave."' },
            { kind: 'dialogue', speaker: 'Brin the Smith', text: '"I can sharpen your blades first."' },
        ]);
    });

    it('separates consecutive lines from the same speaker when their stage direction changes', () => {
        const text = [
            '**Brin** *(gruff, steady)*: "Keep your voice down."',
            '**Brin** *(panicked, shouting)*: "Watch out behind you!"',
        ].join('\n');
        expect(splitDialogueBlocks(text)).toEqual([
            { kind: 'dialogue', speaker: 'Brin', direction: 'gruff, steady', text: '"Keep your voice down."' },
            { kind: 'dialogue', speaker: 'Brin', direction: 'panicked, shouting', text: '"Watch out behind you!"' },
        ]);
    });

    it('does not parse bold lines inside fenced code blocks', () => {
        const text = '```\n**Elder Maren:** "Not a callout."\n```';
        expect(splitDialogueBlocks(text)).toEqual([{ kind: 'narration', text }]);
    });
});

describe('dialogueVoiceText', () => {
    it('prefixes each spoken paragraph with the character name for multi-voice TTS', () => {
        expect(dialogueVoiceText('Elder Maren', '"Third raid this month."')).toBe('**Elder Maren:** "Third raid this month."');
        expect(dialogueVoiceText('Elder Maren', '"Third raid this month."\n\n"50 gold pieces to clear the cave."')).toBe(
            '**Elder Maren:** "Third raid this month."\n**Elder Maren:** "50 gold pieces to clear the cave."',
        );
        expect(dialogueVoiceText('Brin', '"Get back!"', 'panicked, shouting')).toBe(
            '**Brin** *(panicked, shouting)*: "Get back!"',
        );
    });
});
