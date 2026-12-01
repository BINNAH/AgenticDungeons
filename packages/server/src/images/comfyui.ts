/**
 * Image generation through a running ComfyUI server.
 *
 * Workflows are ComfyUI "API format" JSON (Workflow → Export (API)) with
 * placeholders. A string that is exactly "{{name}}" is replaced by the value
 * with its type (so "{{seed}}" becomes a number); "{{name}}" inside a longer
 * string is substituted as text. Placeholders: prompt, negative, seed, width,
 * height, checkpoint.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomInt, randomUUID } from 'node:crypto';

export interface ImageRequest {
    prompt: string;
    negative?: string;
    width: number;
    height: number;
    seed?: number;
}

export interface ImageProvider {
    readonly name: string;
    /** Generate one PNG. */
    generate(req: ImageRequest): Promise<Buffer>;
    /** Release GPU memory after a batch, if the backend supports it. */
    release?(): Promise<void>;
}

export interface ComfyOptions {
    url: string;
    /** Path to an API-format workflow with placeholders. Defaults to the bundled SDXL workflow. */
    workflowPath?: string;
    /** Value for {{checkpoint}} in the default workflow. */
    checkpoint?: string;
    /** Free ComfyUI's VRAM after each batch. */
    freeAfter?: boolean;
    timeoutMs?: number;
}

export const DEFAULT_WORKFLOW_PATH = fileURLToPath(new URL('../../workflows/sdxl.json', import.meta.url));
const DEFAULT_NEGATIVE = 'blurry, lowres, deformed, extra limbs, extra fingers, bad anatomy, text, watermark, logo, signature';

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

/** Replace {{placeholders}} throughout a workflow. */
export function fillWorkflow(workflow: Json, values: Record<string, string | number>): Json {
    if (typeof workflow === 'string') {
        const exact = /^\{\{(\w+)\}\}$/.exec(workflow);
        if (exact && exact[1] in values) return values[exact[1]];
        return workflow.replace(/\{\{(\w+)\}\}/g, (all, key: string) => (key in values ? String(values[key]) : all));
    }
    if (Array.isArray(workflow)) return workflow.map(v => fillWorkflow(v, values));
    if (workflow && typeof workflow === 'object') {
        return Object.fromEntries(Object.entries(workflow).map(([k, v]) => [k, fillWorkflow(v, values)]));
    }
    return workflow;
}

interface HistoryEntry {
    outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
    status?: { status_str?: string; completed?: boolean; messages?: unknown[] };
}

/** The useful part of a failed run: which node broke and why (the log starts with routine entries). */
export function describeComfyError(messages: unknown[] | undefined): string {
    for (const m of messages ?? []) {
        if (!Array.isArray(m) || m[0] !== 'execution_error' || !m[1] || typeof m[1] !== 'object') continue;
        const e = m[1] as { node_id?: string; node_type?: string; exception_type?: string; exception_message?: string; traceback?: unknown };
        const node = [e.node_type, e.node_id && `#${e.node_id}`].filter(Boolean).join(' ');
        const why = [e.exception_type, e.exception_message?.trim()].filter(Boolean).join(': ');
        const summary = `${node || 'a node'} raised ${why || 'an error'}`.slice(0, 500);
        const frames = Array.isArray(e.traceback) ? e.traceback.filter((f): f is string => typeof f === 'string') : [];
        const lastFrame = frames.at(-1)?.replace(/\\/g, '/') ?? '';
        // On Windows, a detached console can break tqdm's stderr writes before sampling starts.
        // Errno 22 alone is ambiguous; only offer this fix when the traceback ends in console I/O.
        if (e.exception_type === 'OSError' && e.exception_message?.includes('[Errno 22]')
            && frames.some(f => /[\\/]tqdm[\\/]/.test(f))
            && /\/app\/logger\.py/.test(lastFrame) && /in (?:write|flush)\b/.test(lastFrame)) {
            return `${summary}. ComfyUI could not write its console progress output. Restart ComfyUI with stdout and stderr redirected to log files, then retry`;
        }
        return summary;
    }
    return JSON.stringify(messages ?? []).slice(-300);
}

export function createComfyUi(opts: ComfyOptions): ImageProvider {
    const url = opts.url.replace(/\/+$/, '');
    const workflowPath = opts.workflowPath ?? DEFAULT_WORKFLOW_PATH;
    const timeoutMs = opts.timeoutMs ?? 5 * 60_000;

    function loadWorkflow(): Json {
        try {
            const parsed = JSON.parse(readFileSync(workflowPath, 'utf8'));
            // Accept either the bare node map or {"prompt": {...}} as some exports produce.
            return parsed.prompt && typeof parsed.prompt === 'object' ? parsed.prompt : parsed;
        } catch (err) {
            throw new Error(`Can't read ComfyUI workflow ${workflowPath}: ${(err as Error).message}`);
        }
    }

    async function comfy(path: string, init?: RequestInit): Promise<Response> {
        try {
            return await fetch(`${url}${path}`, init);
        } catch (err) {
            throw new Error(`Can't reach ComfyUI at ${url} (${(err as Error).message}). Is it running? Check COMFYUI_URL.`);
        }
    }

    return {
        name: `comfyui:${url}`,

        async generate(req) {
            const workflow = fillWorkflow(loadWorkflow(), {
                prompt: req.prompt,
                negative: req.negative ?? DEFAULT_NEGATIVE,
                seed: req.seed ?? randomInt(0, 2 ** 48 - 1),
                width: req.width,
                height: req.height,
                checkpoint: opts.checkpoint ?? 'sd_xl_base_1.0.safetensors',
            });

            const submit = await comfy('/prompt', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: workflow, client_id: randomUUID() }),
            });
            const submitted = await submit.json().catch(() => ({})) as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown };
            if (!submit.ok || !submitted.prompt_id) {
                const detail = submitted.error?.message ?? JSON.stringify(submitted.node_errors ?? submitted).slice(0, 300);
                throw new Error(`ComfyUI rejected the workflow: ${detail}. Check COMFYUI_WORKFLOW and that its models (e.g. COMFYUI_CHECKPOINT) are installed.`);
            }

            const deadline = Date.now() + timeoutMs;
            while (Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 1000));
                const res = await comfy(`/history/${submitted.prompt_id}`);
                if (!res.ok) continue;
                const entry = (await res.json() as Record<string, HistoryEntry>)[submitted.prompt_id];
                if (!entry) continue;
                if (entry.status?.status_str === 'error') {
                    throw new Error(`ComfyUI failed while generating: ${describeComfyError(entry.status.messages)}. See the ComfyUI console or log for the full traceback.`);
                }
                const image = Object.values(entry.outputs ?? {}).flatMap(o => o.images ?? [])[0];
                if (!image) {
                    if (entry.status?.completed) throw new Error('ComfyUI finished but the workflow produced no image. Does it end in a SaveImage node?');
                    continue;
                }
                const params = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
                const view = await comfy(`/view?${params}`);
                if (!view.ok) throw new Error(`ComfyUI /view failed: HTTP ${view.status}`);
                return Buffer.from(await view.arrayBuffer());
            }
            throw new Error(`ComfyUI didn't finish within ${Math.round(timeoutMs / 1000)}s.`);
        },

        async release() {
            if (!opts.freeAfter) return;
            await comfy('/free', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ unload_models: true, free_memory: true }),
            }).catch(() => {});
        },
    };
}
