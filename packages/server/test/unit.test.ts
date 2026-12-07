import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@mariozechner/pi-ai';
import type { AgentMessage } from '@mariozechner/pi-agent-core';
import { GameDB, startCampaignFromTemplate, type CampaignCharacter, type Enemy } from '@agentic-dungeons/engine';
import { createCompactor, estimateTokens } from '../src/compaction';
import { describeComfyError, fillWorkflow } from '../src/images/comfyui';
import { classifyPlayerExpression, expandAppearance, EXPRESSION_VARIANTS, MAIN_VARIANT, matchExpression, pickStyle, portraitPrompt } from '../src/images/portraits';
import { expressionEditPrompt } from '../src/portrait-expressions';
import { PortraitService } from '../src/images/service';
import { bindingFromSettings, completeWith, resolveModel } from '../src/llm';
import { createLlmNpcBrain } from '../src/npc-brain';
import { toTranscript } from '../src/prompt';
import { loadSettings } from '../src/settings';
import { SessionStore } from '../src/store';
import { AudioCache, NarrationChunker, narrationChunks, parseWavPcm, SentenceChunker, speakable, voicedChunks, type TtsProvider, type TtsVoice, type VoicedChunk } from '../src/tts';
import { createVoiceCaster, DEFAULT_DM_STYLE } from '../src/tts/voices';
import { FAKE_MODEL, scriptedLlm, TINY_PNG } from './helpers';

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

    it('sends configured OpenRouter exclusions in the actual provider request', async () => {
        const settings = loadSettings({
            LLM_PROVIDER: 'openrouter', LLM_MODEL: 'deepseek/deepseek-chat', LLM_API_KEY: 'test-only',
            OPENROUTER_IGNORE_PROVIDERS: ' wafer, , example/test, wafer ',
        }).llm!;
        const binding = bindingFromSettings(settings);
        let payload: unknown;
        const response = await completeWith(binding, binding.getModel(), {
            messages: [{ role: 'user', content: 'Hello', timestamp: 0 }],
        }, {
            onPayload: value => {
                payload = value;
                throw new Error('Stop before making a network request');
            },
        });
        expect(response.stopReason).toBe('error');
        expect(payload).toMatchObject({ provider: { ignore: ['wafer', 'example/test'] } });

        const local = resolveModel({ provider: 'openai-compatible', model: 'local', baseUrl: 'http://localhost/v1', openRouterIgnoreProviders: ['wafer'] });
        expect(local.compat).not.toHaveProperty('openRouterRouting');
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
        expect(s.arenaBackgrounds).toBe(true);
        expect(loadSettings({ ARENA_BACKGROUNDS: 'false' }).arenaBackgrounds).toBe(false);
        expect(loadSettings({ COMBAT_PICTURES: 'false' }).combatPictures).toBe(false);
        expect(s.scenePictures).toBe(true);
        expect(loadSettings({ SCENE_PICTURES: 'false' }).scenePictures).toBe(false);
    });

    it('leaves the DM unset when no model is given', () => {
        expect(loadSettings({}).llm).toBeNull();
        expect(() => loadSettings({ TTS_PROVIDER: 'openai-compatible' })).toThrow(/TTS_BASE_URL/);
    });

    it('reads the GPU voice settings', () => {
        expect(loadSettings({ TTS_PROVIDER: 'kokoro-gpu' }).tts).toEqual({ provider: 'kokoro-gpu', voice: undefined, port: 3501 });
        expect(loadSettings({ TTS_PROVIDER: 'kokoro-gpu', TTS_GPU_PORT: '3600', TTS_VOICE: 'bm_fable' }).tts)
            .toEqual({ provider: 'kokoro-gpu', voice: 'bm_fable', port: 3600 });
        expect(loadSettings({ TTS_PROVIDER: 'qwen3-tts' }).tts)
            .toEqual({ provider: 'qwen3-tts', voice: undefined, port: 3502, model: undefined });
        expect(loadSettings({
            TTS_PROVIDER: 'qwen3-tts',
            TTS_GPU_PORT: '3602',
            TTS_VOICE: 'narrator_female',
            TTS_MODEL: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',
        }).tts).toEqual({
            provider: 'qwen3-tts',
            voice: 'narrator_female',
            port: 3602,
            model: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',
        });
        expect(() => loadSettings({ TTS_PROVIDER: 'gpu' })).toThrow(/qwen3-tts/);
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

    const progressFailure = {
        node_id: '55', node_type: 'SamplerCustomAdvanced', exception_type: 'OSError',
        exception_message: '[Errno 22] Invalid argument\n',
        traceback: [
            '  File "C:\\ComfyUI\\python_embeded\\Lib\\site-packages\\tqdm\\std.py", line 452, in fp_write\n    fp.write(str(s))\n',
            '  File "C:\\ComfyUI\\custom_nodes\\comfyui-manager\\prestartup_script.py", line 275, in wrapper_stderr\n    original_stderr.write(msg)\n',
            '  File "C:\\ComfyUI\\app\\logger.py", line 70, in write\n    super().write(data)\n',
        ],
    };

    it('explains how to recover from a console progress-write failure without exposing local paths', () => {
        const message = describeComfyError([['execution_error', progressFailure]]);
        expect(message).toContain('SamplerCustomAdvanced #55 raised OSError: [Errno 22] Invalid argument');
        expect(message).toContain('Restart ComfyUI with stdout and stderr redirected to log files, then retry');
        expect(message).not.toContain('C:\\ComfyUI');
    });

    it.each([
        { traceback: ['  File "/ComfyUI/comfy/samplers.py", line 1005, in sample\n'] },
        { traceback: [...progressFailure.traceback, '  File "/ComfyUI/custom_nodes/other.py", line 10, in sample\n'] },
        { exception_message: '[Errno 28] No space left on device\n' },
        { traceback: undefined },
        { traceback: 'invalid traceback' },
        { traceback: [null, 42] },
    ])('does not suggest a console fix without a matching traceback and exception (%j)', change => {
        expect(describeComfyError([['execution_error', { ...progressFailure, ...change }]]))
            .not.toContain('Restart ComfyUI');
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

    it('breaks a long opening sentence at a clause boundary so TTS starts quickly, matching replay', () => {
        const text = 'The late afternoon sun leans low over the dusty village square, casting long amber shadows from the blacksmith awning across the cobblestones.';
        const streamed: string[] = [];
        const live = new SentenceChunker(t => streamed.push(t));
        for (const token of text.match(/\s*[^\s]{1,4}/g)!) live.push(token);
        live.flush();
        expect(streamed).toEqual([
            'The late afternoon sun leans low over the dusty village square,',
            'casting long amber shadows from the blacksmith awning across the cobblestones.',
        ]);
        expect(narrationChunks(text)).toEqual(streamed);
    });

    it('resets fast first-chunk pacing on NarrationChunker.resetSegment() after a tool call', () => {
        const chunks: VoicedChunk[] = [];
        const c = new NarrationChunker(chunk => chunks.push(chunk));
        c.push('Let us see if you spot anything hidden here. ');
        c.resetSegment();
        c.push('A loose stone shifts. Below it lies a narrow iron-bound coffer buried in centuries of cold ash and dust.');
        c.flush();
        expect(chunks.map(x => x.text)).toEqual([
            'Let us see if you spot anything hidden here.',
            'A loose stone shifts.',
            'Below it lies a narrow iron-bound coffer buried in centuries of cold ash and dust.',
        ]);
    });
});

describe.each(['sentence', 'paragraph'] as const)('NarrationChunker (%s)', chunking => {
    it('separates DM narration and spoken NPC lines, stripping the speaker label from speech', () => {
        const text = [
            'Maren leans on her walking stick.',
            '',
            '**Elder Maren:** "Those green-skinned devils took my best dairy cow."',
            '**Brin the Smith**: “Need something sharp? Prices are fair.”',
            '',
            'Smoke rises from the forge.',
        ].join('\n');
        const streamed: VoicedChunk[] = [];
        const live = new NarrationChunker(c => streamed.push(c), chunking);
        for (const token of text.match(/\s*[^\s]{1,4}/g)!) live.push(token);
        live.flush();
        expect(streamed).toEqual([
            { speaker: null, text: 'Maren leans on her walking stick.' },
            { speaker: 'Elder Maren', text: '"Those green-skinned devils took my best dairy cow."' },
            { speaker: 'Brin the Smith', text: '“Need something sharp? Prices are fair.”' },
            { speaker: null, text: 'Smoke rises from the forge.' },
        ]);
        // Replay must produce identical chunks so AudioCache hits.
        expect(voicedChunks(text, chunking)).toEqual(streamed);
    });

    it('keeps non-dialogue bold labels, narrator labels, and code blocks as DM narration', () => {
        const text = [
            '**Loot:** A dented iron dagger.',
            '**A locked chest.** Iron. Old.',
            '**DM:** "Welcome to Millhaven."',
            '```',
            '**Elder Maren:** "Not dialogue inside code."',
            '```',
        ].join('\n');
        const chunks = voicedChunks(text, chunking);
        expect(chunks.every(c => c.speaker === null)).toBe(true);
        expect(chunks.map(c => c.text).join(' ')).toContain('Loot: A dented iron dagger.');
        expect(chunks.map(c => c.text).join(' ')).toContain('A locked chest.');
    });

    it('parses stage directions on NPC dialogue and narration lines, stripping cues from speech', () => {
        const text = [
            '*(hushed, ominous)* The torchlight dies three paces down the stair.',
            '',
            '**Brin** *(panicked, shouting)*: "Get back! The chains are giving way!"',
            '**Elder Maren:** *(weary sigh)* "We warned you not to touch the seal."',
            '',
            'Dust rains from the ceiling.',
        ].join('\n');
        const streamed: VoicedChunk[] = [];
        const live = new NarrationChunker(c => streamed.push(c), chunking);
        for (const token of text.match(/\s*[^\s]{1,3}/g)!) live.push(token);
        live.flush();
        expect(streamed).toEqual([
            { speaker: null, direction: 'hushed, ominous', text: 'The torchlight dies three paces down the stair.' },
            { speaker: 'Brin', direction: 'panicked, shouting', text: '"Get back! The chains are giving way!"' },
            { speaker: 'Elder Maren', direction: 'weary sigh', text: '"We warned you not to touch the seal."' },
            { speaker: null, text: 'Dust rains from the ceiling.' },
        ]);
        expect(voicedChunks(text, chunking)).toEqual(streamed);
    });

    it('strips explicit [mood] portrait tags while keeping speaker and voice direction during streaming', () => {
        const text = [
            '**Elder Maren** [angry] *(voice like gravel, very quiet)*: "Twenty years I kept this town alive."',
            '**Brin** [confused]: "Wait, what did he just do?"',
        ].join('\n');
        const streamed: VoicedChunk[] = [];
        const live = new NarrationChunker(c => streamed.push(c), chunking);
        for (const token of text.match(/\s*[^\s]{1,3}/g)!) live.push(token);
        live.flush();
        expect(streamed).toEqual([
            { speaker: 'Elder Maren', direction: 'voice like gravel, very quiet', text: '"Twenty years I kept this town alive."' },
            { speaker: 'Brin', text: '"Wait, what did he just do?"' },
        ]);
        expect(voicedChunks(text, chunking)).toEqual(streamed);
    });
});

describe('paragraph narration', () => {
    it('keeps sentences and clauses together until a paragraph ends, including soft line wraps', () => {
        const first = 'The late afternoon sun leans low over the dusty village square, casting long amber shadows.\nA bell rings. Nobody stirs.';
        const second = 'Then a shutter opens. Someone is watching you.';
        const chunks: VoicedChunk[] = [];
        const live = new NarrationChunker(c => chunks.push(c), 'paragraph');
        for (const ch of first) live.push(ch);
        expect(chunks).toEqual([]);
        for (const ch of '\r\n \t\r\n') live.push(ch);
        expect(chunks).toEqual([{ speaker: null, text: speakable(first) }]);
        live.push(second);
        expect(chunks).toHaveLength(1);
        live.flush();
        expect(chunks).toEqual([
            { speaker: null, text: speakable(first) },
            { speaker: null, text: second },
        ]);
        expect(voicedChunks(`${first}\r\n \t\r\n${second}`, 'paragraph')).toEqual(chunks);
    });

    it('flushes at tool calls and clears delivery cues for the following segment', () => {
        const chunks: VoicedChunk[] = [];
        const live = new NarrationChunker(c => chunks.push(c), 'paragraph');
        live.push('*(hushed)* You lift the latch. The door resists.');
        expect(chunks).toEqual([]);
        live.resetSegment();
        expect(chunks).toEqual([{ speaker: null, direction: 'hushed', text: 'You lift the latch. The door resists.' }]);
        live.push('The lock gives way. Beyond it lies an empty room.');
        expect(chunks).toHaveLength(1);
        live.flush();
        expect(chunks[1]).toEqual({ speaker: null, text: 'The lock gives way. Beyond it lies an empty room.' });
    });

    it('bounds long passages without losing words, with identical splits for live text and replay', () => {
        const sentence = 'The winding road leads past the old mill and into a forest of ancient trees. ';
        const texts = [
            sentence.repeat(24),
            'fog '.repeat(260), // no sentence boundary: fall back to whole words
            'weather-beaten '.repeat(160), // character ceiling before the word ceiling
            `${'fog '.repeat(119)}mist\n\n${sentence}`, // paragraph at the size ceiling
            `${sentence}${'weather-beaten '.repeat(60)}\n${' '.repeat(50)}\n${sentence}`, // padded paragraph break near the character ceiling
        ];
        for (const text of texts) {
            const replay = voicedChunks(text, 'paragraph');
            expect(replay.length).toBeGreaterThan(1);
            expect(replay.map(c => c.text).join(' ')).toBe(speakable(text));
            expect(replay.every(c => c.text.length <= 1000 && c.text.split(/\s+/).length <= 120)).toBe(true);
            for (const size of [1, 4, 73, text.length]) {
                const chunks: VoicedChunk[] = [];
                const live = new NarrationChunker(c => chunks.push(c), 'paragraph');
                for (let i = 0; i < text.length; i += size) live.push(text.slice(i, i + size));
                live.flush();
                expect(chunks).toEqual(replay);
            }
        }
        expect(voicedChunks(sentence.repeat(24), 'paragraph').every(c => c.text.endsWith('.'))).toBe(true);
    });
});

describe('createVoiceCaster', () => {
    function fakeTts(voices: TtsVoice[], defaultVoice = 'af_heart'): TtsProvider {
        return {
            name: 'fake',
            defaultVoice,
            listVoices: async () => voices,
            synthesize: async () => ({ data: Buffer.alloc(0), extension: 'wav' }),
        };
    }

    const kokoroVoices: TtsVoice[] = [
        { id: 'af_heart', name: 'Heart', gender: 'Female', accent: 'American' },
        { id: 'bf_alice', name: 'Alice', gender: 'Female', accent: 'British' },
        { id: 'bf_emma', name: 'Emma', gender: 'Female', accent: 'British' },
        { id: 'bm_george', name: 'George', gender: 'Male', accent: 'British' },
        { id: 'bm_daniel', name: 'Daniel', gender: 'Male', accent: 'British' },
        { id: 'am_onyx', name: 'Onyx', gender: 'Male', accent: 'American' },
    ];

    it('uses DM voice for narration, casts template NPCs by hint, and matches short names', async () => {
        const db = new GameDB(':memory:');
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            const caster = createVoiceCaster(db, campaign.id, fakeTts(kokoroVoices));

            expect(await caster.voiceFor(null)).toBe('af_heart');
            expect(await caster.voiceFor('Elder Maren')).toBe('bf_alice');
            expect(await caster.voiceFor('Maren')).toBe('bf_alice');
            expect(await caster.voiceFor('Brin the Smith')).toBe('bm_george');
            expect(await caster.voiceFor('Brin')).toBe('bm_george');
            expect(db.loadGameState(campaign.id).npcVoices).toEqual({
                elder_maren: 'bf_alice',
                brin_the_smith: 'bm_george',
            });
        } finally {
            db.close();
        }
    });

    it('avoids colliding with the DM voice and degrades cleanly on other providers', async () => {
        const db = new GameDB(':memory:');
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            db.setDmVoiceSettings({ voice: 'bf_alice' });
            const caster = createVoiceCaster(db, campaign.id, fakeTts(kokoroVoices));

            // Elder Maren's preferred voice is taken by the DM -> picks another British Female voice.
            expect(await caster.voiceFor('Elder Maren')).toBe('bf_emma');

            // Different provider without Kokoro IDs -> falls back to matching gender/accent.
            const otherCampaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            const otherVoices: TtsVoice[] = [
                { id: 'narrator', name: 'Narrator', gender: 'Female', accent: 'American' },
                { id: 'uk_woman', name: 'UK Woman', gender: 'Female', accent: 'British' },
                { id: 'uk_man', name: 'UK Man', gender: 'Male', accent: 'British' },
            ];
            const otherCaster = createVoiceCaster(db, otherCampaign.id, fakeTts(otherVoices, 'narrator'));
            expect(await otherCaster.voiceFor('Elder Maren')).toBe('uk_woman');
            expect(await otherCaster.voiceFor('Brin the Smith')).toBe('uk_man');
        } finally {
            db.close();
        }
    });

    it('casts persistent distinct voices for improvised NPCs and respects saved PC voices', async () => {
        const db = new GameDB(':memory:');
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            const pc = db.createCharacter({ name: 'Aria', class: 'fighter' });
            db.addCharacterToCampaign(campaign.id, pc.id);
            db.setCharacterVoice(pc.id, 'am_onyx');

            const caster = createVoiceCaster(db, campaign.id, fakeTts(kokoroVoices));
            expect(await caster.voiceFor('Aria')).toBe('am_onyx');

            const garrett = await caster.voiceFor('Old Garrett');
            expect(garrett).not.toBe('af_heart');
            expect(await caster.voiceFor('Old Garrett')).toBe(garrett);
            const goblin = await caster.voiceFor('Goblin Lookout');
            expect(goblin).not.toBe('af_heart');
            expect(goblin).not.toBe(garrett);
        } finally {
            db.close();
        }
    });

    it('uses character gender as a voice hint when a PC has no saved voice', async () => {
        const db = new GameDB(':memory:');
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            const pcMale = db.createCharacter({ name: 'Bram', gender: 'Male', class: 'fighter' });
            const pcFemale = db.createCharacter({ name: 'Lyra', gender: 'Female', class: 'wizard' });
            db.addCharacterToCampaign(campaign.id, pcMale.id);
            db.addCharacterToCampaign(campaign.id, pcFemale.id);

            const caster = createVoiceCaster(db, campaign.id, fakeTts(kokoroVoices));
            const maleVoice = await caster.voiceFor('Bram');
            const femaleVoice = await caster.voiceFor('Lyra');
            expect(kokoroVoices.find(v => v.id === maleVoice)?.gender).toBe('Male');
            expect(kokoroVoices.find(v => v.id === femaleVoice)?.gender).toBe('Female');
        } finally {
            db.close();
        }
    });

    it('shares DM settings across existing/new campaigns and restarts, while keeping NPC tuning separate', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-voices-'));
        const path = join(dir, 'game.db');
        let db = new GameDB(path);
        const provider: TtsProvider = { ...fakeTts(kokoroVoices), supportsInstructions: true };
        try {
            const first = startCampaignFromTemplate(db, 'goblin_cave')!;
            const second = startCampaignFromTemplate(db, 'goblin_cave')!;
            // Existing campaign overrides must not shadow later global edits.
            db.setCampaignDmVoice(second.id, 'bf_alice');
            db.setVoiceProfile(second.id, '__dm__', { speed: 0.8, style: 'Old style' });
            const firstCaster = createVoiceCaster(db, first.id, provider);
            const secondCaster = createVoiceCaster(db, second.id, provider);
            await firstCaster.update('Brin', { voice: 'am_onyx', speed: 0.9, style: 'Gruff' });
            const saved = { voice: 'bm_daniel', speed: 1.2, style: 'Quick and warm' };
            await firstCaster.update(null, saved);
            expect(await secondCaster.resolve(null, 'hushed')).toMatchObject({
                ...saved, instructions: 'Quick and warm. Delivery: hushed.',
            });
            const third = db.createCampaign({ name: 'New campaign' });
            expect(await createVoiceCaster(db, third.id, provider).resolve(null)).toMatchObject(saved);
            expect(await firstCaster.resolve('Brin')).toMatchObject({ voice: 'am_onyx', speed: 0.9, style: 'Gruff' });
            expect(await secondCaster.resolve('Brin')).toMatchObject({ speed: 1, style: '' });

            db.close();
            db = new GameDB(path);
            const reopened = createVoiceCaster(db, second.id, provider);
            expect(await reopened.resolve(null)).toMatchObject(saved);
            // Partial edits preserve the other values, and empty style explicitly opts out.
            expect(await reopened.update(null, { style: '' })).toMatchObject({ ...saved, style: '' });
            expect((await reopened.resolve(null)).instructions).toBeUndefined();
            const defaults = { voice: provider.defaultVoice, speed: 1, style: DEFAULT_DM_STYLE };
            expect(await reopened.update(null, { voice: null, speed: null, style: null })).toMatchObject(defaults);
            db.close();
            db = new GameDB(path);
            expect(await createVoiceCaster(db, first.id, provider).resolve(null)).toMatchObject(defaults);
        } finally {
            db.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('defaults the DM to a brisk baseline style on instruction-capable providers and persists per-speaker tuning', async () => {
        const db = new GameDB(':memory:');
        try {
            const campaign = startCampaignFromTemplate(db, 'goblin_cave')!;
            const expressiveTts: TtsProvider = { ...fakeTts(kokoroVoices), supportsInstructions: true };
            const caster = createVoiceCaster(db, campaign.id, expressiveTts);

            const dmDefault = await caster.resolve(null);
            expect(dmDefault.speed).toBe(1);
            expect(dmDefault.style).toBe(DEFAULT_DM_STYLE);
            expect(dmDefault.instructions).toBe(DEFAULT_DM_STYLE);

            const dmDirected = await caster.resolve(null, 'hushed, ominous');
            expect(dmDirected.instructions).toBe(`${DEFAULT_DM_STYLE}. Delivery: hushed, ominous.`);

            // Non-instruction providers (like Kokoro) don't emit baseline DM instructions unless a direction is given.
            const plainCaster = createVoiceCaster(db, campaign.id, fakeTts(kokoroVoices));
            expect((await plainCaster.resolve(null)).instructions).toBeUndefined();

            // Update DM and an NPC independently.
            const dmUpdated = await caster.update(null, { voice: 'bm_daniel', speed: 1.25, style: 'Fast, lively narration' });
            expect(dmUpdated).toMatchObject({ voice: 'bm_daniel', speed: 1.25, style: 'Fast, lively narration' });

            const brinUpdated = await caster.update('Brin', { voice: 'am_onyx', speed: 1.15, style: 'Gruff, clipped' });
            expect(brinUpdated).toMatchObject({ key: 'brin_the_smith', voice: 'am_onyx', speed: 1.15, style: 'Gruff, clipped' });
            expect((await caster.resolve('Brin the Smith', 'impatient')).instructions).toBe('Gruff, clipped. Delivery: impatient.');
            // DM tuning stays separate from NPC tuning.
            expect((await caster.resolve(null)).speed).toBe(1.25);
        } finally {
            db.close();
        }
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

    it('keys cached audio by delivery instructions and forwards them to the provider', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-audio-'));
        try {
            const cache = new AudioCache(dir);
            const synthesize = vi.fn(async (text: string, _voice: string, opts?: { instructions?: string }) => ({
                data: Buffer.from(`${text}|${opts?.instructions ?? ''}`),
                extension: 'wav' as const,
            }));
            const provider = { name: 'fake', defaultVoice: 'a', listVoices: async () => [], synthesize };
            const plain = await cache.get(provider, 'Run.', 'a');
            const whisper = await cache.get(provider, 'Run.', 'a', { instructions: 'whispering' });
            const shout = await cache.get(provider, 'Run.', 'a', { instructions: 'shouting' });
            expect(whisper).not.toBe(plain);
            expect(shout).not.toBe(whisper);
            expect(await cache.get(provider, 'Run.', 'a', { instructions: 'whispering' })).toBe(whisper);
            expect(synthesize).toHaveBeenCalledTimes(3);
            expect(synthesize).toHaveBeenNthCalledWith(2, 'Run.', 'a', { instructions: 'whispering' });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('streams PCM live to multiple subscribers and writes a reusable WAV file to cache', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-audio-'));
        try {
            const cache = new AudioCache(dir);
            let releaseSecond!: () => void;
            const secondReady = new Promise<void>(r => { releaseSecond = r; });
            const chunk1 = Buffer.from([0x10, 0x00, 0x20, 0x00]);
            const chunk2 = Buffer.from([0x30, 0x00, 0x40, 0x00]);
            const synthesizeStream = vi.fn(async (_text: string, voice: string) => {
                if (voice !== 'a') throw new Error(`Unknown voice ${voice}`);
                return {
                    sampleRate: 24000,
                    channels: 1,
                    chunks: (async function* () {
                        yield chunk1;
                        await secondReady;
                        yield chunk2;
                    })(),
                };
            });
            const provider: TtsProvider = {
                name: 'streaming-fake',
                defaultVoice: 'a',
                listVoices: async () => [],
                synthesize: async () => ({ data: Buffer.alloc(0), extension: 'wav' }),
                synthesizeStream,
            };

            // Invalid voice falls back to defaultVoice and starts live streaming immediately.
            const res = await cache.narrateStream(provider, 'Roll initiative.', 'missing');
            expect(res.kind).toBe('live');
            if (res.kind !== 'live') throw new Error('expected live stream');

            const hit = cache.resolveLive(res.hash);
            expect(hit?.kind).toBe('live');
            if (!hit || hit.kind !== 'live') throw new Error('expected active live stream');

            const subA: Buffer[] = [];
            let subAEnded = false;
            hit.stream.subscribe({
                onChunk: c => subA.push(c),
                onEnd: () => { subAEnded = true; },
                onError: () => {},
            });

            // Wait for chunk1 to arrive, then attach a second late subscriber.
            await vi.waitFor(() => expect(subA.length).toBe(1));
            const subB: Buffer[] = [];
            let subBEnded = false;
            hit.stream.subscribe({
                onChunk: c => subB.push(c),
                onEnd: () => { subBEnded = true; },
                onError: () => {},
            });

            releaseSecond();
            const file = await res.done;
            expect(file).toBe(`${res.hash}.wav`);
            expect(subAEnded).toBe(true);
            expect(subBEnded).toBe(true);
            expect(Buffer.concat(subA)).toEqual(Buffer.concat([chunk1, chunk2]));
            expect(Buffer.concat(subB)).toEqual(Buffer.concat([chunk1, chunk2]));

            // Cached WAV is valid and reused on subsequent calls without re-streaming.
            const cached = cache.read(file);
            expect(cached?.contentType).toBe('audio/wav');
            const parsed = parseWavPcm(cached!.data);
            expect(parsed).toEqual({ sampleRate: 24000, channels: 1, pcm: Buffer.concat([chunk1, chunk2]) });

            const second = await cache.narrateStream(provider, 'Roll initiative.', 'a');
            expect(second).toEqual({ kind: 'file', file });
            expect(synthesizeStream).toHaveBeenCalledTimes(2); // 1 rejected 'missing' + 1 'a'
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
            { kind: 'player', speaker: 'Aria', text: 'I open the door.', timestamp: 1, messageIndex: 0 },
            { kind: 'tool', toolCallId: 't1', name: 'skill_check', args: { skill: 'athletics' }, result: 'PASS', isError: false, details: undefined, timestamp: 3 },
            { kind: 'dm', text: 'It swings open.', timestamp: 4, messageIndex: 3 },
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
            { kind: 'dm', text: 'Roll stealth.', thinking: 'They want to sneak.', timestamp: 1, messageIndex: 0 },
            { kind: 'dm', text: 'They snore.', thinking: 'Goblins are asleep.', timestamp: 2, messageIndex: 1 },
            { kind: 'dm', text: 'Plain reply.', timestamp: 3, messageIndex: 2 },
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
        expect(matchExpression('I tell the guard about the angry dragon.', all)).toBeNull();
        expect(matchExpression('I am not scared.', all)).toBeNull();
        expect(matchExpression('*smiles* Thank you.', all)).toBe('happy');
    });
});

describe('classifyPlayerExpression', () => {
    const all = new Set(['main', 'laughing', 'happy', 'angry', 'skeptical', 'hurt']);

    it('returns the classified expression from a tiny non-reasoning LLM call', async () => {
        let seenMaxTokens: number | undefined;
        const llm = scriptedLlm(() => ({ text: 'Laughing.' }));
        const origStream = llm.binding.streamFn!;
        llm.binding.streamFn = (m, ctx, opts) => {
            seenMaxTokens = opts?.maxTokens;
            return origStream(m, ctx, opts);
        };
        const key = await classifyPlayerExpression(llm.binding, 'I tell WizardGuy a super funny joke', all);
        expect(key).toBe('laughing');
        expect(seenMaxTokens).toBeGreaterThanOrEqual(1000);
        expect(llm.calls).toHaveLength(1);
    });

    it('returns null for neutral, unknown labels, or characters with no emotion variants', async () => {
        const neutralLlm = scriptedLlm(() => ({ text: 'neutral' }));
        expect(await classifyPlayerExpression(neutralLlm.binding, 'I walk north.', all)).toBeNull();
        expect(await classifyPlayerExpression(neutralLlm.binding, 'I tell a joke!', new Set(['main', 'hurt']))).toBeNull();
        // Skips the LLM completely when there are no emotion variants.
        expect(neutralLlm.calls).toHaveLength(1);

        const unknownLlm = scriptedLlm(() => ({ text: 'smug' }));
        expect(await classifyPlayerExpression(unknownLlm.binding, 'Haha.', all)).toBeNull();
    });
});

describe('portrait appearance expansion', () => {
    it('gives reasoning models generous maxTokens and reports stopReason when empty', async () => {
        let seenMaxTokens: number | undefined;
        const llm = scriptedLlm(() => ({ text: '' }));
        const origStream = llm.binding.streamFn!;
        llm.binding.streamFn = (m, ctx, opts) => {
            seenMaxTokens = opts?.maxTokens;
            return origStream(m, ctx, opts);
        };
        await expect(expandAppearance(llm.binding, { race: 'Elf', class: 'Wizard', appearance: 'Tall and tired' }))
            .rejects.toThrow(/stopped: stop/);
        expect(seenMaxTokens).toBeGreaterThanOrEqual(2000);
    });

    it('falls back to the written appearance when expansion fails, so portraits still paint', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-portraits-'));
        const sqlite = new Database(':memory:');
        const db = new GameDB(sqlite);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const store = new SessionStore(sqlite);
            const char = db.createCharacter({ name: 'Bram', race: 'Dwarf', class: 'Fighter', appearance: 'Braided auburn beard and a chipped nose' });
            const llm = scriptedLlm(() => ({ text: '' }));
            const generate = vi.fn(async () => TINY_PNG);
            const events: unknown[] = [];
            const service = new PortraitService({
                db, store, llm: llm.binding,
                images: { name: 'fake', generate, release: async () => {} },
                dir, size: 64,
                emit: msg => events.push(msg),
            });
            service.start(char.id, 'preview');
            await vi.waitFor(() => expect(events).toContainEqual({ type: 'portrait_done', characterId: char.id }));

            expect(generate).toHaveBeenCalledOnce();
            expect((generate.mock.calls as unknown as [{ prompt: string }][])[0][0].prompt).toContain('Braided auburn beard and a chipped nose');
            expect(db.getCharacter(char.id)?.portrait).toMatch(new RegExp(`^portraits/portrait-${char.id}-[\\w-]+-main\\.png$`));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('painting from written appearance'));
        } finally {
            warn.mockRestore();
            db.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('makes player appearance authoritative over humanoid sheet defaults and avoids forced armor or hands', async () => {
        const llm = scriptedLlm(() => ({ text: 'A small scruffy brown terrier dog with floppy ears, dark button eyes, and a worn leather collar.' }));
        const expanded = await expandAppearance(llm.binding, {
            gender: 'male',
            race: 'Halfling',
            class: 'Fighter',
            appearance: 'A small dog',
        });
        expect(expanded).toContain('terrier dog');
        expect(llm.calls[0].systemPrompt).toMatch(/highest authority/i);
        expect(llm.calls[0].systemPrompt).toMatch(/non-humanoid/i);
        const userText = llm.calls[0].messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
        expect(userText).toContain('Player\'s description (authoritative — follow this first): "A small dog"');
        expect(userText).toContain('fallback only if it fits');

        const prompt = portraitPrompt(
            { gender: 'male', race: 'Halfling', class: 'Fighter', appearance: 'A small dog', appearance_expanded: expanded },
            MAIN_VARIANT,
            pickStyle(),
        );
        expect(prompt).toContain('terrier dog');
        expect(prompt).toMatch(/close-up/i);
        expect(prompt).not.toMatch(/plate armor|natural hands|chest up|head and shoulders|waist up|halfling/i);

        // Explicit custom art styles are not overridden by the default painterly style.
        const cartoonPrompt = portraitPrompt(
            { gender: 'male', race: 'Halfling', class: 'Fighter', appearance: 'A small cartoon dog', appearance_expanded: null },
            MAIN_VARIANT,
            { shot: 'shot', background: 'bg', lighting: 'light', style: 'classical oil painting' },
        );
        expect(cartoonPrompt).toContain('A small cartoon dog');
        expect(cartoonPrompt).not.toContain('classical oil painting');
        expect(cartoonPrompt).not.toMatch(/plate armor|halfling/i);

        // Empty appearance still falls back to sheet traits and class gear.
        const fallbackPrompt = portraitPrompt(
            { gender: 'female', race: 'Elf', class: 'Ranger', appearance: null, appearance_expanded: null },
            MAIN_VARIANT,
            pickStyle(),
        );
        expect(fallbackPrompt).toContain('female Elf');
        expect(fallbackPrompt).toContain('pointed ears');
        expect(fallbackPrompt).toContain('hooded green cloak');
    });

    it('builds lively expression edit prompts with distinct moods and preserved traits', () => {
        const moods = new Set(EXPRESSION_VARIANTS.map(v => v.mood));
        expect(moods.size).toBe(EXPRESSION_VARIANTS.length);
        for (const variant of EXPRESSION_VARIANTS) {
            const prompt = expressionEditPrompt(variant.mood);
            expect(prompt).toContain(variant.mood);
            expect(prompt).toContain('Actively repose the head, torso, shoulders, limbs, and any held weapon or prop');
            expect(prompt).toContain('without adding or removing permanent traits');
            expect(prompt).not.toMatch(/Edit the reference portrait|Change only the facial expression|framing, camera, background, lighting|\bhorns\b|\beyepatches\b/i);
        }
        expect(expressionEditPrompt('happy', 'solid black leather eyepatch')).toContain('Preserve these exact visual traits: solid black leather eyepatch.');
    });

    it('re-expands appearance on new portraits while keeping it stable for expressions', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-portraits-'));
        const sqlite = new Database(':memory:');
        const db = new GameDB(sqlite);
        try {
            const store = new SessionStore(sqlite);
            const char = db.createCharacter({ name: 'Biscuit', race: 'Halfling', class: 'Fighter', appearance: 'A small dog' });
            db.updateCharacter(char.id, { appearance_expanded: 'Old humanoid description' });
            const llm = scriptedLlm(() => ({ text: 'A small scruffy brown dog with bright eyes.' }));
            const generate = vi.fn(async () => TINY_PNG);
            const events: unknown[] = [];
            const service = new PortraitService({
                db, store, llm: llm.binding,
                images: { name: 'fake', generate, release: async () => {} },
                dir, size: 64,
                emit: msg => events.push(msg),
            });

            service.start(char.id, 'preview');
            await vi.waitFor(() => expect(events).toContainEqual({ type: 'portrait_done', characterId: char.id }));
            expect(llm.calls).toHaveLength(1);
            expect(db.getCharacter(char.id)?.appearance_expanded).toBe('A small scruffy brown dog with bright eyes.');

            // Expressions reuse the pinned-down look without calling expansion again.
            events.length = 0;
            service.start(char.id, 'expressions');
            await vi.waitFor(() => expect(events).toContainEqual({ type: 'portrait_done', characterId: char.id }));
            expect(llm.calls).toHaveLength(1);
        } finally {
            db.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('emits character_portraits incrementally as each expression finishes', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-portraits-'));
        const sqlite = new Database(':memory:');
        const db = new GameDB(sqlite);
        try {
            const store = new SessionStore(sqlite);
            const char = db.createCharacter({ name: 'Pip', race: 'Halfling', class: 'Rogue', appearance: 'Bright green hood and mischievous grin' });
            const generate = vi.fn(async () => TINY_PNG);
            const events: { type: string; characterId?: string; portraits?: { key: string; url: string }[] }[] = [];
            const service = new PortraitService({
                db, store, llm: null,
                images: { name: 'fake', generate, release: async () => {} },
                dir, size: 64,
                portraitUrl: (file, v) => `/api/${file}?v=${v}`,
                emit: msg => events.push(msg as typeof events[number]),
            });

            service.start(char.id, 'full');
            await vi.waitFor(() => expect(events).toContainEqual({ type: 'portrait_done', characterId: char.id }));

            const updates = events.filter(e => e.type === 'character_portraits');
            expect(updates).toHaveLength(13);
            expect(updates[0].portraits?.map(p => p.key)).toEqual(['main']);
            expect(updates[1].portraits?.map(p => p.key)).toEqual(['laughing', 'main']);
            expect(updates[2].portraits?.map(p => p.key)).toEqual(['excited', 'laughing', 'main']);
            expect(updates[12].portraits).toHaveLength(13);
            const doneIndex = events.findIndex(e => e.type === 'portrait_done');
            const lastUpdateIndex = events.map(e => e.type).lastIndexOf('character_portraits');
            expect(lastUpdateIndex).toBeLessThan(doneIndex);
        } finally {
            db.close();
            rmSync(dir, { recursive: true, force: true });
        }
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
