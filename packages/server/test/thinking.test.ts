import { describe, expect, it } from 'vitest';
import { assistantText, assistantThinking, bindingFromSettings, completeWith } from '../src/llm';
import { splitThinking, ThinkingSplitter } from '../src/thinking';
import { NarrationChunker, narrationChunks, speakable, voicedChunks } from '../src/tts';

describe('inline reasoning', () => {
    it('separates multiple blocks across every token boundary without losing narration', () => {
        const raw = 'The gate opens. <think>Secret plans.\nMore plans.</think>A guard appears.<THINK>Hidden clue.</THINK> Run!';
        for (let width = 1; width <= raw.length; width++) {
            let text = '', thinking = '';
            const split = new ThinkingSplitter((kind, delta) => { if (kind === 'text') text += delta; else thinking += delta; });
            for (let i = 0; i < raw.length; i += width) split.push(raw.slice(i, i + width));
            split.finish();
            expect(text).toBe('The gate opens. A guard appears. Run!');
            expect(thinking).toBe('Secret plans.\nMore plans.Hidden clue.');
        }
    });

    it('hides truncated blocks/tags and keeps ordinary comparisons intact', () => {
        expect(splitThinking('Hello. <think>Secret sentence. Still thinking.')).toEqual({ text: 'Hello.', thinking: 'Secret sentence. Still thinking.' });
        expect(splitThinking('Hello. <thi').text).toBe('Hello.');
        expect(splitThinking('The roll is < 10, but > 3.').text).toBe('The roll is < 10, but > 3.');
        expect(splitThinking('Secret thought.</think>Visible answer.')).toEqual({ text: 'Visible answer.', thinking: 'Secret thought.' });
    });

    it('keeps completed and interrupted thoughts out of live and replay narration', () => {
        const raw = '<think>Never read this. Nor this.</think>The guard nods. <think>Another secret.</think>Welcome inside.';
        const live: string[] = [];
        const chunker = new NarrationChunker(chunk => live.push(chunk.text));
        for (const char of raw) chunker.push(char);
        chunker.flush();
        expect(live.join(' ')).toBe('The guard nods. Welcome inside.');
        expect(voicedChunks(raw).map(c => c.text).join(' ')).toBe(live.join(' '));
        expect(narrationChunks(raw).join(' ')).toBe(live.join(' '));
        expect(voicedChunks('<think>Hidden without a closing tag.')).toEqual([]);
        expect(voicedChunks('Hidden.</think>Only this.').map(c => c.text)).toEqual(['Only this.']);
        expect(speakable('Hello. <think>Hidden forever.')).toBe('Hello.');
    });

    it('uses the same split for saved transcripts and one-shot model results', () => {
        const content = [{ type: 'thinking', thinking: 'Structured thought.' }, { type: 'text', text: 'Before. <think>Inline thought.</think>After.<think>Unfinished.' }];
        expect(assistantText(content)).toBe('Before. After.');
        expect(assistantThinking(content)).toBe('Structured thought.\n\nInline thought.\n\nUnfinished.');
        expect(assistantText('<think>Hidden.</think>Spoken.')).toBe('Spoken.');
    });
});

describe('Qwen4 request settings', () => {
    it.each([
        { enabled: true, requested: undefined, effort: 'low' },
        { enabled: true, requested: 'medium' as const, effort: 'low' },
        { enabled: true, requested: 'high' as const, effort: 'high' },
        { enabled: true, requested: 'xhigh' as const, effort: 'xhigh' },
        { enabled: false, requested: undefined, effort: 'off' },
    ])('requests $effort with a separate reasoning channel', async ({ enabled, requested, effort }) => {
        const binding = bindingFromSettings({ provider: 'openai-compatible', model: 'custom-local-alias',
            baseUrl: 'http://127.0.0.1:8080/v1', reasoning: enabled, thinkingFormat: 'qwen4' });
        let payload: unknown;
        await completeWith(binding, binding.getModel(), { messages: [{ role: 'user', content: 'Hello', timestamp: 0 }] }, {
            reasoning: requested,
            onPayload: value => { payload = value; throw new Error('Captured before network'); },
        });
        expect(payload).toMatchObject({ reasoning_format: 'deepseek',
            chat_template_kwargs: { enable_thinking: enabled, reasoning_effort: effort } });
    });
});
