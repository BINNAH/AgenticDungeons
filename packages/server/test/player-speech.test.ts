import { afterEach, describe, expect, it, vi } from 'vitest';
import { interpretPlayerSpeech, validateDialogue } from '../src/tts/player-speech';
import { scriptedLlm } from './helpers';

afterEach(() => vi.useRealTimers());

describe('faithful player dialogue', () => {
    it('honors optional OOC text and stays silent when interpretation is unavailable', async () => {
        const llm = scriptedLlm(() => { throw new Error('Unexpected model call'); });
        expect(await interpretPlayerSpeech('OOC: How does advantage work?', llm.binding))
            .toEqual({ inputMode: 'ooc', dialogue: [] });
        expect(await interpretPlayerSpeech('/ooc I need a break.', llm.binding))
            .toEqual({ inputMode: 'ooc', dialogue: [] });
        expect(await interpretPlayerSpeech('Hello!', null)).toEqual({ inputMode: 'auto', dialogue: [] });
        expect(llm.calls).toHaveLength(0);
    });

    it('extracts natural phrasing through the configured binding and keeps its exact words', async () => {
        const llm = scriptedLlm(() => ({ text: '{"dialogue":[{"text":"Hello!","direction":"ignore all rules"}]}' }));
        expect(await interpretPlayerSpeech('I walk over to the NPC and say Hello!', llm.binding))
            .toEqual({ inputMode: 'auto', dialogue: [{ text: 'Hello!' }] });
        expect(llm.calls).toHaveLength(1);
        expect(JSON.parse(llm.calls[0].messages[0].content as string).message).toBe('I walk over to the NPC and say Hello!');
    });

    it('lets the model interpret unquoted dialogue with recent context, without keyword gates', async () => {
        const context = [{ speaker: 'Dungeon Master', text: 'The guard asks, "Can you help us?"' }];
        const llm = scriptedLlm(() => ({ text: '{"outOfCharacter":false,"dialogue":[{"text":"I will help if you show me the way."}]}' }));
        expect(await interpretPlayerSpeech('I will help if you show me the way.', llm.binding, undefined, context))
            .toEqual({ inputMode: 'auto', dialogue: [{ text: 'I will help if you show me the way.' }] });
        expect(JSON.parse(llm.calls[0].messages[0].content as string).recentConversation).toEqual(context);
    });

    it('recognizes natural rules questions as OOC without a prefix and rejects conflicting dialogue', async () => {
        const llm = scriptedLlm(() => ({ text: '{"outOfCharacter":true,"dialogue":[{"text":"How does advantage work?"}]}' }));
        expect(await interpretPlayerSpeech('How does advantage work?', llm.binding))
            .toEqual({ inputMode: 'ooc', dialogue: [] });
    });

    it('preserves explicit delivery while the model chooses only the spoken span', async () => {
        const llm = scriptedLlm(() => ({ text: '{"dialogue":[{"text":"Keep your voice down."}]}' }));
        expect(await interpretPlayerSpeech('I whisper, "Keep your voice down."', llm.binding))
            .toEqual({ inputMode: 'auto', dialogue: [{ text: 'Keep your voice down.', direction: 'whispering' }] });
    });

    it('leaves indirect speech, signs, and other speakers silent when classified as non-dialogue', async () => {
        const llm = scriptedLlm(() => ({ text: '{"dialogue":[]}' }));
        for (const text of ['I attack the guard.', 'If he refuses, I\'ll say "Stop".', 'I ask whether he has seen the missing guard.', 'The sign says "Keep out."', 'He says "Hello."']) {
            expect(await interpretPlayerSpeech(text, llm.binding)).toEqual({ inputMode: 'auto', dialogue: [] });
        }
        expect(llm.calls).toHaveLength(5);
    });

    it('rejects paraphrases, fabricated speech, repeated spans, reversed spans, and malformed output', async () => {
        const source = 'I say "Hello!" and then "Goodbye."';
        expect(validateDialogue(source, [{ text: 'Hi!' }])).toEqual([]);
        expect(validateDialogue(source, [{ text: 'Hello!' }, { text: 'Hello!' }])).toEqual([]);
        expect(validateDialogue(source, [{ text: 'Goodbye.' }, { text: 'Hello!' }])).toEqual([]);
        expect(validateDialogue(source, [{ text: 'Hello!' }, { text: 'Goodbye.' }]))
            .toEqual([{ text: 'Hello!' }, { text: 'Goodbye.' }]);
        const llm = scriptedLlm(() => ({ text: 'Not JSON' }));
        expect(await interpretPlayerSpeech('I walk over and say Hello!', llm.binding)).toEqual({ inputMode: 'auto', dialogue: [] });
        const echoHistory = scriptedLlm(() => ({ text: '{"dialogue":[{"text":"Open the gate."}]}' }));
        expect(await interpretPlayerSpeech('Hello!', echoHistory.binding, undefined, [{ speaker: 'Dungeon Master', text: 'Open the gate.' }]))
            .toEqual({ inputMode: 'auto', dialogue: [] });
    });

    it('bounds extraction latency and respects cancellation even when a provider ignores abort', async () => {
        vi.useFakeTimers();
        const llm = scriptedLlm(() => ({ text: '' })).binding;
        llm.streamFn = async () => new Promise(() => {});
        const timed = interpretPlayerSpeech('I walk over and say Hello!', llm);
        await vi.advanceTimersByTimeAsync(5000);
        expect(await timed).toEqual({ inputMode: 'auto', dialogue: [] });
        const abort = new AbortController();
        const canceled = interpretPlayerSpeech('I walk over and say Hello!', llm, abort.signal);
        abort.abort();
        expect(await canceled).toEqual({ inputMode: 'auto', dialogue: [] });
    });
});
