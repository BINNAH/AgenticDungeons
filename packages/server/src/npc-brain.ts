/**
 * LLM-driven NPC turns: implements the engine's NpcBrain by asking the model
 * to call take_action / skip_turn. Any failure returns null, and the engine
 * falls back to its built-in attack, so a slow or flaky model never stalls combat.
 */
import type { AssistantMessage, Message, Tool } from '@mariozechner/pi-ai';
import {
    ALLY_CHAT_RETRY_NUDGE, ALLY_CHAT_SYSTEM_PROMPT, ALLY_CHAT_TOOLS,
    ALLY_PROACTIVE_SYSTEM_PROMPT, ALLY_SYSTEM_PROMPT, ALLY_VOTE_RETRY_NUDGE, ALLY_VOTE_SYSTEM_PROMPT, ALLY_VOTE_TOOLS,
    ENEMY_SYSTEM_PROMPT, NPC_DECISION_TOOLS, NPC_RETRY_NUDGE,
    buildAllyChatPrompt, buildAllyProactivePrompt, buildAllyPrompt, buildAllyVotePrompt, buildEnemyPrompt,
    parseAllyChatReply, parseAllyVoteChoice, parseNpcDecision,
    type AllyChatInput, type AllyChatReply, type AllyProactiveInput, type AllyVoteChoice, type AllyVoteInput, type NpcBrain, type NpcDecision,
} from '@agentic-dungeons/engine';
import { completeWith, type LlmBinding } from './llm';

export interface NpcBrainOptions {
    /** Attempts before giving up and letting the engine fall back. */
    maxAttempts?: number;
    /** Per-attempt timeout. */
    timeoutMs?: number;
}

export function createLlmNpcBrain(llm: LlmBinding, opts: NpcBrainOptions = {}): NpcBrain {
    const maxAttempts = opts.maxAttempts ?? 3;
    const timeoutMs = opts.timeoutMs ?? 30_000;

    async function callTool<T>(
        label: string,
        systemPrompt: string,
        userPrompt: string,
        tools: Tool[],
        retryNudge: string,
        parse: (name: string, args: Record<string, unknown> | undefined) => { ok: true; value: T } | null,
    ): Promise<T | null> {
        // Quick decisions: skip extended thinking even on reasoning models.
        const model = { ...llm.getModel(), reasoning: false };
        const messages: Message[] = [{ role: 'user', content: userPrompt, timestamp: Date.now() }];

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            let result: AssistantMessage;
            try {
                result = await completeWith(llm, model, { systemPrompt, messages, tools }, {
                    // Plenty of room for models that think first before emitting a tool call.
                    maxTokens: 2000,
                    signal: AbortSignal.timeout(timeoutMs),
                });
            } catch (err) {
                console.warn(`[npc] ${label}: model call failed (${(err as Error).message})`);
                return null;
            }
            if (result.stopReason === 'error' || result.stopReason === 'aborted') {
                console.warn(`[npc] ${label}: ${result.errorMessage ?? result.stopReason}`);
                return null;
            }

            const call = result.content.find(c => c.type === 'toolCall');
            const parsed = call ? parse(call.name, call.arguments) : null;
            if (parsed) return parsed.value;

            // Answered in prose: show it its reply and insist on a tool call.
            messages.push(result, { role: 'user', content: retryNudge, timestamp: Date.now() });
        }
        return null;
    }

    function decide(label: string, systemPrompt: string, userPrompt: string): Promise<NpcDecision | null> {
        return callTool(label, systemPrompt, userPrompt, NPC_DECISION_TOOLS, NPC_RETRY_NUDGE, (name, args) => {
            const decision = parseNpcDecision(name, args);
            return decision ? { ok: true, value: decision } : null;
        });
    }

    function respondAsAlly(input: AllyChatInput): Promise<AllyChatReply | null> {
        return callTool(
            `${input.character.name} (ally chat)`,
            ALLY_CHAT_SYSTEM_PROMPT,
            buildAllyChatPrompt(input),
            ALLY_CHAT_TOOLS,
            ALLY_CHAT_RETRY_NUDGE,
            (name, args) => {
                if (name === 'stay_quiet') return { ok: true, value: null };
                const reply = parseAllyChatReply(name, args);
                return reply ? { ok: true, value: reply } : null;
            },
        );
    }

    function respondProactivelyAsAlly(input: AllyProactiveInput): Promise<AllyChatReply | null> {
        return callTool(
            `${input.character.name} (proactive ally)`,
            ALLY_PROACTIVE_SYSTEM_PROMPT,
            buildAllyProactivePrompt(input),
            ALLY_CHAT_TOOLS,
            ALLY_CHAT_RETRY_NUDGE,
            (name, args) => {
                if (name === 'stay_quiet') return { ok: true, value: null };
                const reply = parseAllyChatReply(name, args);
                return reply ? { ok: true, value: reply } : null;
            },
        );
    }

    function decideAllyVote(input: AllyVoteInput): Promise<AllyVoteChoice | null> {
        return callTool(
            `${input.character.name} (ally vote)`,
            ALLY_VOTE_SYSTEM_PROMPT,
            buildAllyVotePrompt(input),
            ALLY_VOTE_TOOLS,
            ALLY_VOTE_RETRY_NUDGE,
            (name, args) => {
                const choice = parseAllyVoteChoice(name, args, input.options, input.allowAbstain);
                return choice ? { ok: true, value: choice } : null;
            },
        );
    }

    return {
        decideEnemyAction: input => decide(input.enemy.name, ENEMY_SYSTEM_PROMPT, buildEnemyPrompt(input)),
        decideAllyAction: input => decide(`${input.character.name} (ally)`, ALLY_SYSTEM_PROMPT, buildAllyPrompt(input)),
        respondAsAlly,
        respondProactivelyAsAlly,
        decideAllyVote,
    };
}
