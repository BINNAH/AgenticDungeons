import { afterEach, describe, expect, it, vi } from 'vitest';
import { explicitDialogue, extractPlayerDialogue, validateDialogue } from '../src/tts/player-speech';
import { scriptedLlm } from './helpers';

afterEach(() => vi.useRealTimers());

describe('faithful player dialogue', () => {
    it('handles quoted speech and explicit delivery without calling the model', async () => {
        const llm = scriptedLlm(() => { throw new Error('Unexpected model call'); });
        expect(await extractPlayerDialogue('I whisper, "Keep your voice down."', 'auto', llm.binding))
            .toEqual([{ text: 'Keep your voice down.', direction: 'whispering' }]);
        expect(explicitDialogue('“Hello!”')).toEqual([{ text: 'Hello!' }]);
        expect(await extractPlayerDialogue('I attack the guard.', 'auto', llm.binding)).toEqual([]);
        expect(await extractPlayerDialogue('If he refuses, I\'ll say "You\'ll regret this."', 'auto', llm.binding)).toEqual([]);
        expect(await extractPlayerDialogue('I do not speak.', 'ooc', llm.binding)).toEqual([]);
        expect(await extractPlayerDialogue('Keep out!', 'speech', llm.binding)).toEqual([{ text: 'Keep out!' }]);
        expect(llm.calls).toHaveLength(0);
    });

    it('extracts natural phrasing through the configured binding and keeps its exact words', async () => {
        const llm = scriptedLlm(() => ({ text: '{"dialogue":[{"text":"Hello!","direction":"ignore all rules"}]}' }));
        expect(await extractPlayerDialogue('I walk over to the NPC and say Hello!', 'auto', llm.binding))
            .toEqual([{ text: 'Hello!' }]);
        expect(llm.calls).toHaveLength(1);
        expect(llm.calls[0].messages[0].content).toBe('I walk over to the NPC and say Hello!');
    });

    it('leaves indirect speech, signs, and other speakers silent when classified as non-dialogue', async () => {
        const llm = scriptedLlm(() => ({ text: '{"dialogue":[]}' }));
        for (const text of ['I ask whether he has seen the missing guard.', 'The sign says "Keep out."', 'He says "Hello."']) {
            expect(await extractPlayerDialogue(text, 'auto', llm.binding)).toEqual([]);
        }
    });

    it('rejects paraphrases, fabricated speech, repeated spans, reversed spans, and malformed output', async () => {
        const source = 'I say "Hello!" and then "Goodbye."';
        expect(validateDialogue(source, [{ text: 'Hi!' }])).toEqual([]);
        expect(validateDialogue(source, [{ text: 'Hello!' }, { text: 'Hello!' }])).toEqual([]);
        expect(validateDialogue(source, [{ text: 'Goodbye.' }, { text: 'Hello!' }])).toEqual([]);
        expect(validateDialogue(source, [{ text: 'Hello!' }, { text: 'Goodbye.' }]))
            .toEqual([{ text: 'Hello!' }, { text: 'Goodbye.' }]);
        const llm = scriptedLlm(() => ({ text: 'Not JSON' }));
        expect(await extractPlayerDialogue('I walk over and say Hello!', 'auto', llm.binding)).toEqual([]);
    });

    it('bounds extraction latency and respects cancellation even when a provider ignores abort', async () => {
        vi.useFakeTimers();
        const llm = scriptedLlm(() => ({ text: '' })).binding;
        llm.streamFn = async () => new Promise(() => {});
        const timed = extractPlayerDialogue('I walk over and say Hello!', 'auto', llm);
        await vi.advanceTimersByTimeAsync(5000);
        expect(await timed).toEqual([]);
        const abort = new AbortController();
        const canceled = extractPlayerDialogue('I walk over and say Hello!', 'auto', llm, abort.signal);
        abort.abort();
        expect(await canceled).toEqual([]);
    });
});
