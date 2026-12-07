import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameDB } from '@agentic-dungeons/engine';
import type { ImageRequest } from '../src/images/comfyui';
import { ImageQueue } from '../src/images/queue';
import { ScenePictures, scenePrompt, type ScenePictureSnapshot } from '../src/images/scene';
import { SessionStore } from '../src/store';
import { scriptedLlm, TINY_PNG } from './helpers';

let dir: string;
let sqlite: Database.Database;
let store: SessionStore;
let sessionId: string;
let snapshot: ScenePictureSnapshot;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-scene-pictures-'));
    sqlite = new Database(':memory:');
    store = new SessionStore(sqlite);
    const db = new GameDB(sqlite);
    const campaign = db.createCampaign({ name: 'Test', dm_notes: 'SECRET villain plot' });
    const pc = db.createCharacter({
        name: 'Aria',
        gender: 'female',
        race: 'Elf',
        class: 'Fighter',
        appearance: 'copper braid, green eyes',
    });
    db.updateCharacter(pc.id, {
        inventory: {
            gold: 10,
            items: [],
            equipped: { weapon: 'Longsword', armor: 'Chain Mail', shield: true },
        },
    });
    db.addCharacterToCampaign(campaign.id, pc.id);
    sessionId = store.createSession(campaign.id, 'Test');
    snapshot = {
        state: {
            combat: null,
            enemies: [],
            templateId: 'goblin_cave',
            currentLocationId: 'millhaven',
            notes: [{ id: 1, text: 'SECRET trapdoor under the rug' }],
        },
        party: db.getCampaignCharacters(campaign.id),
    };
});

afterEach(() => {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
});

function setup(generate: (request: ImageRequest) => Promise<Buffer> = async () => TINY_PNG, retryMs = 60_000) {
    const images = { name: 'fake', generate: vi.fn(generate), release: vi.fn(async () => {}) };
    const updates = vi.fn();
    const queue = new ImageQueue(images);
    const pictures = new ScenePictures({ store, queue, dir, width: 128, height: 72, urlFor: f => `/scenes/${f}`, onUpdate: updates, retryMs });
    return { images, updates, queue, pictures };
}

describe('scenePrompt', () => {
    it('includes style, real location visuals, and matched PC/NPC descriptions without raw headers, names, combat gear, or secrets', () => {
        const prompt = scenePrompt({
            caption: 'The Obsidian Key',
            description: 'A glowing obsidian key resting on a cracked altar beside a weathered lantern.',
            characters: ['aria', 'ARIA', 'Elder Maren', 'Unnamed Peddler'],
        }, snapshot);
        expect(prompt).toContain('wide composition');
        expect(prompt).toContain('A glowing obsidian key resting on a cracked altar');
        expect(prompt).not.toContain('Subject:');
        expect(prompt).not.toContain('Setting context:');
        expect(prompt).toContain('village square with a well');
        expect(prompt).toContain('copper braid, green eyes');
        expect(prompt).not.toContain('wearing Chain Mail');
        expect(prompt).not.toContain('carrying a Longsword and a shield');
        expect(prompt).toContain('faded green shawl');
        expect(prompt).not.toContain('Elder Maren');
        expect(prompt).not.toContain('Unnamed Peddler');
        expect(prompt).not.toContain('SECRET');
        // Aria is only injected once despite duplicate entries.
        expect(prompt.match(/copper braid, green eyes/g)).toHaveLength(1);
    });

    it('auto-detects PCs and NPCs named in the description and resolves unambiguous partial names', () => {
        const prompt = scenePrompt({
            caption: 'Meeting at the Well',
            description: 'Aria whispers to Maren beside the mossy village well.',
            characters: ['Maren'],
        }, snapshot);
        expect(prompt).toContain('copper braid, green eyes');
        expect(prompt).toContain('faded green shawl');
        expect(prompt).not.toMatch(/\bAria\b/);
    });

    it('uses focused close-up framing for lone objects without dumping town scenery', () => {
        const prompt = scenePrompt({
            caption: 'The Obsidian Key',
            description: 'A close-up of a glowing obsidian key etched with ancient runes lying on velvet.',
        }, snapshot);
        expect(prompt).toContain('focused composition');
        expect(prompt).not.toContain('village square with a well');
    });

    it('uses unconventional character appearance without prepending conflicting humanoid race or gender', () => {
        const dogSnapshot: ScenePictureSnapshot = {
            ...snapshot,
            party: [{
                ...snapshot.party[0],
                name: 'Biscuit',
                gender: 'male',
                race: 'Halfling',
                class: 'Fighter',
                appearance: 'A small dog',
                appearance_expanded: 'A small scruffy terrier dog with floppy ears.',
            }],
        };
        const prompt = scenePrompt({
            caption: 'Biscuit Sniffs the Altar',
            description: 'Biscuit investigates a mossy stone altar.',
            characters: ['Biscuit'],
        }, dogSnapshot);
        expect(prompt).toContain('A small scruffy terrier dog with floppy ears.');
        expect(prompt).not.toMatch(/Halfling|male/i);
        expect(prompt).not.toMatch(/\bBiscuit\b/);
    });
});

describe('ScenePictures', () => {
    it('rejects empty caption or description without queuing a job', () => {
        const { images, pictures } = setup();
        expect(pictures.request(sessionId, 'c1', { caption: '   ', description: 'A glowing door' }, snapshot)).toMatchObject({ queued: false });
        expect(pictures.request(sessionId, 'c2', { caption: 'Glowing Door', description: '' }, snapshot)).toMatchObject({ queued: false });
        expect(images.generate).not.toHaveBeenCalled();
        expect(pictures.list(sessionId)).toEqual([]);
    });

    it('returns immediately, snapshots the prompt, saves PNG, and stays idempotent per toolCallId', async () => {
        let finish!: (png: Buffer) => void;
        const { images, pictures } = setup(() => new Promise(resolve => { finish = resolve; }));

        const res = pictures.request(sessionId, 'call-1', {
            caption: 'The Glowing Relic',
            description: 'Aria holds up a glowing blue crystal.',
            characters: ['Aria'],
        }, snapshot);
        expect(res).toEqual({ queued: true, caption: 'The Glowing Relic' });
        expect(pictures.list(sessionId)[0]).toMatchObject({ toolCallId: 'call-1', caption: 'The Glowing Relic', status: 'pending', url: null });

        // Later character edits cannot alter the already-snapshotted prompt.
        snapshot.party[0].appearance = 'changed later';
        await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
        expect(images.generate.mock.calls[0][0].prompt).toContain('copper braid');
        expect(images.generate.mock.calls[0][0]).toMatchObject({ width: 128, height: 72 });

        finish(TINY_PNG);
        await pictures.idle();

        const saved = store.listScenePictures(sessionId)[0];
        expect(existsSync(join(dir, saved.file))).toBe(true);
        expect(pictures.list(sessionId)[0]).toMatchObject({ status: 'ready', url: `/scenes/${saved.file}` });

        // Duplicate toolCallId returns queued without regenerating.
        expect(pictures.request(sessionId, 'call-1', { caption: 'Again', description: 'Again' }, snapshot)).toEqual({ queued: true, caption: 'The Glowing Relic' });
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce();
        expect(new SessionStore(sqlite).listScenePictures(sessionId)[0].status).toBe('ready');
    });

    it('backs off after provider errors and settles pending pictures to failed', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { images, pictures } = setup(async () => { throw new Error('comfy offline'); });
        const first = pictures.request(sessionId, 'call-1', { caption: 'Runes', description: 'Carved runes glow softly.' }, snapshot);
        expect(first.queued).toBe(true);
        await pictures.idle();
        expect(pictures.list(sessionId)[0]).toMatchObject({ status: 'failed', error: 'comfy offline' });
        expect(images.release).toHaveBeenCalled();

        const second = pictures.request(sessionId, 'call-2', { caption: 'Door', description: 'A heavy iron door.' }, snapshot);
        expect(second).toMatchObject({ queued: false, systemError: true });
        expect(second.queued === false && second.reason).toContain('comfy offline');
        expect(images.generate).toHaveBeenCalledOnce();
    });

    it('waitForQuickFailure surfaces fast failures immediately without blocking slow renders', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        // Immediate failure is returned right away.
        const failing = setup(async () => { throw new Error('ComfyUI unreachable'); });
        failing.pictures.request(sessionId, 'fast-fail', { caption: 'Well', description: 'A stone well.' }, snapshot);
        expect(await failing.pictures.waitForQuickFailure(sessionId, 'fast-fail', 500)).toBe('ComfyUI unreachable');

        // Fast success resolves to null right away.
        const fastOk = setup(async () => TINY_PNG);
        fastOk.pictures.request(sessionId, 'fast-ok', { caption: 'Well', description: 'A stone well.' }, snapshot);
        expect(await fastOk.pictures.waitForQuickFailure(sessionId, 'fast-ok', 500)).toBeNull();

        // Slow render times out quickly and keeps rendering in the background.
        let finish!: (png: Buffer) => void;
        const slow = setup(() => new Promise(resolve => { finish = resolve; }));
        slow.pictures.request(sessionId, 'slow-ok', { caption: 'Keep', description: 'A distant keep.' }, snapshot);
        expect(await slow.pictures.waitForQuickFailure(sessionId, 'slow-ok', 30)).toBeNull();
        expect(slow.pictures.list(sessionId).find(p => p.toolCallId === 'slow-ok')?.status).toBe('pending');
        finish(TINY_PNG);
        await slow.pictures.idle();
        expect(slow.pictures.list(sessionId).find(p => p.toolCallId === 'slow-ok')?.status).toBe('ready');
    });

    it('bounds queued jobs and marks leftover pending rows failed on store restart', async () => {
        let finish!: (png: Buffer) => void;
        const { images, pictures } = setup(() => new Promise(resolve => { finish = resolve; }));
        const results = [];
        for (let i = 0; i < 10; i++) {
            results.push(pictures.request(sessionId, `call-${i}`, { caption: `Scene ${i}`, description: `Detail ${i}` }, snapshot));
        }
        expect(results.filter(r => r.queued)).toHaveLength(8);
        expect(results.filter(r => !r.queued)).toHaveLength(2);
        await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());

        pictures.close();
        finish(TINY_PNG);
        await pictures.idle();

        const restarted = new SessionStore(sqlite);
        const rows = restarted.listScenePictures(sessionId);
        expect(rows).toHaveLength(8);
        expect(rows.every(r => r.status === 'failed' && !!r.error)).toBe(true);
    });

    it('discards files for deleted sessions and after shutdown', async () => {
        for (const close of [false, true]) {
            let finish!: (png: Buffer) => void;
            const { images, pictures, updates } = setup(() => new Promise(resolve => { finish = resolve; }));
            const sid = store.createSession('campaign', 'Ephemeral');
            pictures.request(sid, 'call-1', { caption: 'Portal', description: 'A swirling arcane portal.' }, snapshot);
            await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
            const file = store.listScenePictures(sid)[0].file;
            if (close) pictures.close();
            else store.deleteSession(sid);
            finish(TINY_PNG);
            await pictures.idle();
            expect(existsSync(join(dir, file))).toBe(false);
            expect(updates).toHaveBeenCalledOnce(); // pending only
        }
    });

    it('streams live progress updates for pending scene illustrations and clears them on ready', async () => {
        const { pictures, updates } = setup(async req => {
            req.onProgress?.({ status: 'Encoding prompt…' });
            req.onProgress?.({ status: 'Step 3/4', step: 3, totalSteps: 4 });
            req.onProgress?.({ status: 'Decoding image…', step: 4, totalSteps: 4 });
            return TINY_PNG;
        });
        pictures.request(sessionId, 'scene-prog', { caption: 'Obsidian Key', description: 'A dark obsidian key.' }, snapshot);
        await pictures.idle();

        const emitted = updates.mock.calls.map(c => c[1]);
        expect(emitted.some(p => p.progress?.status === 'Painting "Obsidian Key" · Step 3/4' && p.progress?.step === 3)).toBe(true);
        expect(emitted.some(p => p.progress?.status === 'Decoding image…')).toBe(true);
        expect(emitted.at(-1)).toMatchObject({ status: 'ready' });
        expect(emitted.at(-1)?.progress).toBeUndefined();
    });

    it('rewrites prompts through the art director LLM before rendering, and skips rewrite for prewritten briefs', async () => {
        const llm = scriptedLlm(() => ({ text: 'A copper-braided warrior holds a shimmering violet crystal beside a mossy stone well while villagers gasp.' }));
        const images = { name: 'fake', generate: vi.fn(async (_req: ImageRequest) => TINY_PNG) };
        const queue = new ImageQueue(images);
        const pictures = new ScenePictures({
            store, queue, llm: llm.binding, dir, width: 128, height: 72,
            urlFor: f => `/scenes/${f}`, onUpdate: vi.fn(),
        });

        pictures.request(sessionId, 'rewritten', {
            caption: 'Crystal at the Well',
            description: 'Aria holds up a glowing crystal at the village well.',
            characters: ['Aria'],
        }, snapshot);
        await pictures.idle();

        expect(llm.calls).toHaveLength(1);
        expect(images.generate.mock.calls[0][0].prompt).toContain('copper-braided warrior holds a shimmering violet crystal');

        pictures.request(sessionId, 'auto-scene:4', {
            caption: 'Already Written',
            description: 'A mischievous goblin-like hero balances precariously on the stone rim of a village well.',
            characters: ['Aria'],
        }, snapshot, { messageIndex: 4, auto: true, prewrittenBrief: true });
        await pictures.idle();

        // Prewritten brief does not trigger a redundant LLM call and preserves auto/messageIndex metadata.
        expect(llm.calls).toHaveLength(1);
        expect(pictures.list(sessionId).find(p => p.toolCallId === 'auto-scene:4')).toMatchObject({
            auto: true,
            messageIndex: 4,
            status: 'ready',
        });
    });

    it('uses up to 3 individual portrait refs for character scenes without locking to the wide location shot, and uses location ref for scenery-only scenes', async () => {
        const portraitDir = join(dir, 'portraits');
        const locFile = join(dir, 'millhaven.png');
        const ariaPortrait = join(portraitDir, 'aria.png');
        const ally1Portrait = join(portraitDir, 'ally1.png');
        const ally2Portrait = join(portraitDir, 'ally2.png');
        const ally3Portrait = join(portraitDir, 'ally3.png');
        const locBuf = Buffer.from([1, 2, 3, 4]);
        const p1 = Buffer.from([10, 11, 12]);
        const p2 = Buffer.from([20, 21, 22]);
        const p3 = Buffer.from([30, 31, 32]);
        const p4 = Buffer.from([40, 41, 42]);
        const { mkdirSync } = await import('node:fs');
        mkdirSync(portraitDir, { recursive: true });
        writeFileSync(locFile, locBuf);
        writeFileSync(ariaPortrait, p1);
        writeFileSync(ally1Portrait, p2);
        writeFileSync(ally2Portrait, p3);
        writeFileSync(ally3Portrait, p4);

        const richSnapshot: ScenePictureSnapshot = {
            ...snapshot,
            party: [
                { ...snapshot.party[0], portrait: 'portraits/aria.png' },
                { ...snapshot.party[0], id: 'p2', name: 'Bram', appearance: 'stocky dwarf', portrait: 'portraits/ally1.png' },
                { ...snapshot.party[0], id: 'p3', name: 'Pip', appearance: 'nimble halfling', portrait: 'portraits/ally2.png' },
                { ...snapshot.party[0], id: 'p4', name: 'Dax', appearance: 'tall elf mage', portrait: 'portraits/ally3.png' },
            ],
        };
        const images = { name: 'flux-klein', supportsEdit: true, generate: vi.fn(async (_req: ImageRequest) => TINY_PNG) };
        const llm = scriptedLlm(ctx => {
            const input = ctx.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
            expect(input).toContain('[reference: image 1]');
            expect(input).toContain('[reference: image 2]');
            expect(input).toContain('[reference: image 3]');
            expect(input).not.toContain('tall elf mage');
            return {
                text: 'Medium three-quarter shot centered on a mossy stone village well. The copper-braided warrior from image 1 argues beside the stocky dwarf from image 2 while the nimble halfling from image 3 recoils.',
            };
        });
        const queue = new ImageQueue(images);
        const pictures = new ScenePictures({
            store, queue, llm: llm.binding, portraitDir, locationFileFor: () => locFile,
            dir, width: 128, height: 72, urlFor: f => `/scenes/${f}`, onUpdate: vi.fn(),
        });

        pictures.request(sessionId, 'edit-scene', {
            caption: 'Town Square Chaos',
            description: 'Aria, Bram, Pip, and Dax cause a commotion around the stone well.',
            characters: ['Aria', 'Bram', 'Pip', 'Dax'],
        }, richSnapshot);
        await pictures.idle();

        const req = images.generate.mock.calls[0][0];
        // Character scenes pass individual portrait refs (capped at 3) and omit the wide location shot.
        expect(req.images).toEqual([p1, p2, p3]);
        expect(req.prompt).toContain('from image 1');
        expect(req.prompt).toContain('from image 2');
        expect(req.prompt).toContain('from image 3');
        // Inline references are not duplicated in a trailing cast list.
        expect(req.prompt).not.toContain('Character references:');
        expect(req.prompt).not.toContain('No text, letters');

        // Scenery-only beat with no pictured characters uses the location reference image.
        pictures.request(sessionId, 'scenery-beat', {
            caption: 'Eerie Fog Over Millhaven',
            description: 'A strange pale mist creeps across the empty village square at dusk.',
        }, richSnapshot, { prewrittenBrief: true });
        await pictures.idle();
        const sceneryReq = images.generate.mock.calls[1][0];
        expect(sceneryReq.images).toEqual([locBuf]);
        expect(sceneryReq.prompt).toContain('environment and painterly style of image 1');

        // Isolated object close-up with no characters skips edit mode so the location isn't pasted in.
        pictures.request(sessionId, 'closeup-item', {
            caption: 'The Obsidian Key',
            description: 'A close-up of a dark obsidian key etched with runes lying on velvet.',
        }, richSnapshot, { prewrittenBrief: true });
        await pictures.idle();
        expect(images.generate.mock.calls[2][0].images).toBeUndefined();
    });
});
