import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@mariozechner/pi-ai';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import type { CampaignCharacter, Enemy } from '@agentic-dungeons/engine';
import { createCompactor, estimateTokens } from '../src/compaction';
import { describeComfyError, fillWorkflow } from '../src/images/comfyui';
import { matchExpression } from '../src/images/portraits';
import { resolveModel } from '../src/llm';
import { createLlmNpcBrain } from '../src/npc-brain';
import { toTranscript } from '../src/prompt';
import { loadSettings } from '../src/settings';
import { AudioCache, narrationChunks, SentenceChunker, speakable } from '../src/tts';
import { FAKE_MODEL, scriptedLlm } from './helpers';

describe('resolveModel', () => {
    it('uses the catalog entry for a known model', () => {
        const m = resolveModel({ provider: 'anthropic', model: 'claude-sonnet-4-6' });
        expect(m).toMatchObject({ id: 'claude-sonnet-4-6', api: 'anthropic-messages', provider: 'anthropic' });
    });

    it('supports models newer than the catalog by borrowing the provider settings', () => {
        const m = resolveModel({ provider: 'anthropic', model: 'claude-opus-5-5', contextWindow: 500_000 });
        expect(m).toMatchObject({ id: 'claude-opus-5-5', api: 'anthropic-messages', contextWindow: 500_000 });
        expect(m.baseUrl).toMatch(/anthropic/);
    });

    it('builds an OpenAI-compatible model for local servers', () => {
        const m = resolveModel({ provider: 'openai-compatible', model: 'qwen3:8b', baseUrl: 'http://localhost:11434/v1/', thinkingFormat: 'qwen' });
        expect(m).toMatchObject({ api: 'openai-completions', baseUrl: 'http://localhost:11434/v1', reasoning: false });
        expect(m.compat).toMatchObject({ maxTokensField: 'max_tokens', thinkingFormat: 'qwen' });
    });

    it('explains what to fix', () => {
        expect(() => resolveModel({ provider: 'openai-compatible', model: 'x' })).toThrow(/LLM_BASE_URL/);
        expect(() => resolveModel({ provider: 'nope', model: 'x' })).toThrow(/Unknown LLM_PROVIDER "nope"/);
    });
});

describe('loadSettings', () => {
    it('reads a local setup from the environment', () => {
        const s = loadSettings({
            LLM_PROVIDER: 'openai-compatible', LLM_MODEL: 'qwen', LLM_BASE_URL: 'http://localhost:8080/v1',
            LLM_CONTEXT_WINDOW: '65536', LLM_REASONING: 'true', COMFYUI_URL: 'http://127.0.0.1:8188/', PORT: '4000',
        });
        expect(s.llm).toMatchObject({ provider: 'openai-compatible', model: 'qwen', contextWindow: 65536, reasoning: true });
        expect(s.tts).toEqual({ provider: 'kokoro', voice: undefined });
        expect(s.images).toMatchObject({ provider: 'comfyui', url: 'http://127.0.0.1:8188', freeAfter: false });
        expect(loadSettings({ COMFYUI_URL: 'http://x', COMFYUI_FREE_AFTER: 'true' }).images).toMatchObject({ freeAfter: true });
        expect(s.port).toBe(4000);
        expect(s.combatPictures).toBe(true);
        expect(loadSettings({ COMBAT_PICTURES: 'false' }).combatPictures).toBe(false);
    });

    it('leaves the DM unset when no model is given', () => {
        expect(loadSettings({}).llm).toBeNull();
        expect(() => loadSettings({ TTS_PROVIDER: 'openai-compatible' })).toThrow(/TTS_BASE_URL/);
    });

    it('reads the GPU voice settings', () => {
        expect(loadSettings({ TTS_PROVIDER: 'kokoro-gpu' }).tts).toEqual({ provider: 'kokoro-gpu', voice: undefined, port: 3501 });
        expect(loadSettings({ TTS_PROVIDER: 'kokoro-gpu', TTS_GPU_PORT: '3600', TTS_VOICE: 'bm_fable' }).tts)
            .toEqual({ provider: 'kokoro-gpu', voice: 'bm_fable', port: 3600 });
        expect(() => loadSettings({ TTS_PROVIDER: 'gpu' })).toThrow(/kokoro-gpu/);
    });
});

describe('fillWorkflow', () => {
    it('fills exact placeholders with typed values and embedded ones as text', () => {
        const wf = { '3': { inputs: { seed: '{{seed}}', text: 'portrait of {{prompt}}', model: ['4', 0], untouched: '{{other}}' } } };
        expect(fillWorkflow(wf, { seed: 42, prompt: 'a dwarf' })).toEqual({
            '3': { inputs: { seed: 42, text: 'portrait of a dwarf', model: ['4', 0], untouched: '{{other}}' } },
        });
    });
});

describe('describeComfyError', () => {
    it('names the failing node and exception instead of the routine log entries', () => {
        const messages = [
            ['execution_start', { prompt_id: 'p', timestamp: 1 }],
            ['execution_cached', { nodes: [], prompt_id: 'p', timestamp: 2 }],
            ['execution_error', { prompt_id: 'p', node_id: '55', node_type: 'SamplerCustomAdvanced', exception_type: 'OSError', exception_message: '[Errno 22] Invalid argument\n', traceback: ['...'] }],
        ];
        expect(describeComfyError(messages)).toBe('SamplerCustomAdvanced #55 raised OSError: [Errno 22] Invalid argument');
        expect(describeComfyError(undefined)).toBe('[]');
    });
});

describe('SentenceChunker', () => {
    it('starts with a short chunk, then waits for longer ones, and flushes the rest', () => {
        const chunks: string[] = [];
        const c = new SentenceChunker(t => chunks.push(t), 6, 12);
        for (const piece of ['Hello ', 'there. ', 'The goblin ', 'snarls and lunges at you. ', 'It misses. ']) c.push(piece);
        expect(chunks).toEqual(['Hello there. The goblin snarls and lunges at you.']);
        c.push('Roll for initiative');
        c.flush();
        expect(chunks).toEqual(['Hello there. The goblin snarls and lunges at you.', 'It misses. Roll for initiative']);
    });

    it('strips markdown before speaking', () => {
        expect(speakable('**Bold** _move_. See [the map](x.png)\n- one')).toBe('Bold move. See the map one');
    });

    it('cuts a finished message the way it cut the stream, so a replay finds the cached audio', () => {
        const text = 'Maren leans on her walking stick, squinting at you with her one good eye.\n\n'
            + '"Figured you\'d show. Those green-skinned devils took my best dairy cow last night — third raid this month. We need someone to go to the source."\n\n'
            + '"50 gold to clear the cave northeast, past the old mill. Follow the creek upstream. You\'ll smell them before you see the entrance."\n\n'
            + 'She spits in the dirt. "Well? You in?"';
        const streamed: string[] = [];
        const live = new SentenceChunker(t => streamed.push(t));
        // Model-style deltas: a few characters at a time, whitespace leading the next token.
        for (const token of text.match(/\s*[^\s]{1,4}/g)!) live.push(token);
        live.flush();
        expect(streamed.length).toBeGreaterThan(1);
        expect(narrationChunks(text)).toEqual(streamed);
    });
});

describe('AudioCache', () => {
    it('synthesizes a line once, even when it is asked for again while still in progress', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-audio-'));
        try {
            const cache = new AudioCache(dir);
            const synthesize = vi.fn(async (text: string) => ({ data: Buffer.from(text), extension: 'wav' as const }));
            const provider = { name: 'fake', defaultVoice: 'a', listVoices: async () => [], synthesize };
            const [one, two] = await Promise.all([cache.get(provider, 'Hello.', 'a'), cache.get(provider, 'Hello.', 'a')]);
            expect(one).toBe(two);
            expect(await cache.get(provider, 'Hello.', 'a')).toBe(one);
            expect(synthesize).toHaveBeenCalledOnce();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("falls back to the provider's default voice for narration in a voice it doesn't have", async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-audio-'));
        try {
            const cache = new AudioCache(dir);
            const synthesize = vi.fn(async (text: string, voice: string) => {
                if (voice !== 'a') throw new Error(`Unknown voice ${voice}`);
                return { data: Buffer.from(text), extension: 'wav' as const };
            });
            const provider = { name: 'fake', defaultVoice: 'a', listVoices: async () => [], synthesize };
            expect(await cache.narrate(provider, 'Hi.', 'other')).toBe(await cache.get(provider, 'Hi.', 'a'));
            await expect(cache.narrate(provider, 'Hi.', 'a')).resolves.toBeTruthy();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('toTranscript', () => {
    it('separates speaker, hides the state block, and pairs tool calls with results', () => {
        const messages = [
            { role: 'user', content: '[Aria]: I open the door.\n\n<game-state>\nLocation: X\n</game-state>', timestamp: 1 },
            { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'skill_check', arguments: { skill: 'athletics' } }], timestamp: 2 },
            { role: 'toolResult', toolCallId: 't1', toolName: 'skill_check', content: [{ type: 'text', text: 'PASS' }], isError: false, timestamp: 3 },
            { role: 'assistant', content: [{ type: 'text', text: 'It swings open.' }], timestamp: 4 },
        ] as unknown as AgentMessage[];
        expect(toTranscript(messages)).toEqual([
            { kind: 'player', speaker: 'Aria', text: 'I open the door.', timestamp: 1 },
            { kind: 'tool', toolCallId: 't1', name: 'skill_check', args: { skill: 'athletics' }, result: 'PASS', isError: false, details: undefined, timestamp: 3 },
            { kind: 'dm', text: 'It swings open.', timestamp: 4 },
        ]);
    });
});

describe('toTranscript thinking', () => {
    it("keeps the model's reasoning apart from what it said, including leaked <think> text", () => {
        const messages = [
            { role: 'assistant', content: [{ type: 'thinking', thinking: 'They want to sneak.' }, { type: 'text', text: 'Roll stealth.' }], timestamp: 1 },
            { role: 'assistant', content: [{ type: 'text', text: '<think>Goblins are asleep.</think>\n\nThey snore.' }], timestamp: 2 },
            { role: 'assistant', content: [{ type: 'text', text: 'Plain reply.' }], timestamp: 3 },
        ] as unknown as AgentMessage[];
        expect(toTranscript(messages)).toEqual([
            { kind: 'dm', text: 'Roll stealth.', thinking: 'They want to sneak.', timestamp: 1 },
            { kind: 'dm', text: 'They snore.', thinking: 'Goblins are asleep.', timestamp: 2 },
            { kind: 'dm', text: 'Plain reply.', timestamp: 3 },
        ]);
    });
});

describe('matchExpression', () => {
    const all = new Set(['main', 'happy', 'angry', 'scared', 'hurt']);
    it('matches what the player said, preferring "hurt" when badly wounded', () => {
        expect(matchExpression('I charge the orc!', all)).toBe('angry');
        expect(matchExpression('We flee!', all)).toBe('scared');
        expect(matchExpression('I charge the orc!', all, { current: 3, max: 12 })).toBe('hurt');
        expect(matchExpression('I look around.', all)).toBeNull();
        expect(matchExpression('I laugh', new Set(['main']))).toBeNull();
    });
});

describe('LLM NPC brain', () => {
    const enemy: Enemy = { id: 'g1', name: 'Goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25, srd_index: 'goblin' };
    const pc = { id: 'p1', name: 'Aria', hp_current: 12, hp_max: 12, ac: 18, class: 'fighter' } as CampaignCharacter;

    it('turns a tool call into a decision', async () => {
        const { binding, calls } = scriptedLlm(() => ({ toolCalls: [{ name: 'take_action', args: { action: 'attack', target: 'Aria', detail: 'Scimitar' } }] }));
        const brain = createLlmNpcBrain(binding);
        const decision = await brain.decideEnemyAction({ enemy, livingPCs: [pc], allyEnemies: [], round: 1 });
        expect(decision).toEqual({ action: 'attack', target: 'Aria', actionName: 'Scimitar', spell: undefined });
        expect(calls[0].messages[0].content).toMatch(/CREATURE: Goblin/);
        expect(calls[0].tools?.map(t => t.name)).toEqual(['take_action', 'skip_turn']);
    });

    it('nudges a model that answers in prose, then gives up to the fallback', async () => {
        let n = 0;
        const { binding } = scriptedLlm(() => (++n === 1 ? { text: 'The goblin attacks!' } : { toolCalls: [{ name: 'skip_turn', args: {} }] }));
        expect(await createLlmNpcBrain(binding).decideEnemyAction({ enemy, livingPCs: [pc], allyEnemies: [], round: 1 })).toEqual({ action: 'skip' });

        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const chatty = scriptedLlm(() => ({ text: 'I refuse to use tools.' }));
        expect(await createLlmNpcBrain(chatty.binding, { maxAttempts: 2 }).decideEnemyAction({ enemy, livingPCs: [pc], allyEnemies: [], round: 1 })).toBeNull();
        expect(chatty.calls).toHaveLength(2);
        vi.restoreAllMocks();
    });
});

describe('compaction', () => {
    function longSession(turns: number): AgentMessage[] {
        const out: Message[] = [];
        for (let i = 0; i < turns; i++) {
            out.push({ role: 'user', content: `[Aria]: turn ${i} ${'blah '.repeat(60)}`, timestamp: i });
            out.push({ role: 'assistant', content: [{ type: 'text', text: `reply ${i} ${'words '.repeat(60)}` }], api: 'x', provider: 'x', model: 'x', usage: {} as never, stopReason: 'stop', timestamp: i } as Message);
        }
        return out;
    }

    it('leaves short sessions alone', async () => {
        const { binding, calls } = scriptedLlm(() => ({ text: 'summary' }));
        const compact = createCompactor({ llm: binding, getModel: () => FAKE_MODEL, loadSummary: () => null, saveSummary: () => {} });
        const messages = longSession(3);
        expect(await compact(messages)).toBe(messages);
        expect(calls).toHaveLength(0);
    });

    it('summarizes older messages near the context limit, keeping the recent ones verbatim', async () => {
        const small = { ...FAKE_MODEL, contextWindow: 2000 };
        const { binding, calls } = scriptedLlm(() => ({ text: 'The party reached the cave.' }));
        const saved: unknown[] = [];
        const compact = createCompactor({ llm: binding, getModel: () => small, loadSummary: () => null, saveSummary: s => saved.push(s) });
        const messages = longSession(20);
        expect(estimateTokens(messages)).toBeGreaterThan(2000 * 0.7);

        const sent = await compact(messages) as Message[];
        expect(calls).toHaveLength(1);
        expect(sent.length).toBeLessThan(messages.length);
        expect(sent[0].role).toBe('user');
        expect(sent[0].content).toMatch(/^\[Story so far[\s\S]*The party reached the cave\.[\s\S]*\[Aria\]: turn \d+/);
        expect(sent.slice(1)).toEqual(messages.slice(messages.length - sent.length + 1));
        expect(saved).toHaveLength(1);
        expect(estimateTokens(sent)).toBeLessThan(estimateTokens(messages));
    });
});
