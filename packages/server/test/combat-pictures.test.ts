import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameDB, type CombatEvent } from '@agentic-dungeons/engine';
import { CombatPictures, combatMoment, combatPrompt, combatPromptFromBrief, writeCombatBrief, type CombatSnapshot } from '../src/images/combat';
import { ImageQueue } from '../src/images/queue';
import type { ImageRequest } from '../src/images/comfyui';
import type { LlmBinding } from '../src/llm';
import { SessionStore } from '../src/store';
import { scriptedLlm, TINY_PNG } from './helpers';

const opening: CombatEvent[] = [
    { type: 'combat_start', round: 1 },
    { type: 'initiative', entries: [
        { name: 'Aria', characterType: 'pc', roll: 20, modifier: 4, total: 24 },
        { name: 'Goblin', characterType: 'npc', roll: 10, modifier: 2, total: 12 },
    ] },
];
const crit: CombatEvent = { type: 'attack', attacker: 'Aria', target: 'Goblin', roll: 20, modifier: 5, total: 25, ac: 15, hit: true, crit: true, spell: 'Fire Bolt' };
const kill: CombatEvent = { type: 'damage', attacker: 'Aria', target: 'Goblin', amount: 10, formula: '2d10', hp: 0, hp_max: 7, killed: true };

let dir: string;
let sqlite: Database.Database;
let store: SessionStore;
let sessionId: string;
let snapshot: CombatSnapshot;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-combat-pictures-'));
    sqlite = new Database(':memory:');
    store = new SessionStore(sqlite);
    const db = new GameDB(sqlite);
    const campaign = db.createCampaign({ name: 'Test', dm_notes: 'SECRET villain' });
    const pc = db.createCharacter({ name: 'Aria', class: 'Fighter', appearance: 'copper braid, green eyes' });
    db.addCharacterToCampaign(campaign.id, pc.id);
    sessionId = store.createSession(campaign.id, 'Test');
    snapshot = { state: { combat: null, enemies: [], templateId: 'goblin_cave', currentLocationId: 'forest_trail', notes: [
        { id: 1, text: 'SECRET treasure' },
    ] }, party: db.getCampaignCharacters(campaign.id) };
});
afterEach(() => { sqlite.close(); rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

function setup(
    generate: (request: ImageRequest) => Promise<Buffer> = async () => TINY_PNG,
    opts?: { llm?: LlmBinding | null; hooks?: { before?: () => Promise<void>; after?: () => Promise<void> } },
) {
    const images = { name: 'fake', generate: vi.fn(generate), release: vi.fn(async () => {}) };
    const updates = vi.fn();
    const queue = new ImageQueue(images, opts?.hooks);
    const pictures = new CombatPictures({
        store, queue, llm: opts?.llm, dir, width: 96, height: 64, urlFor: f => `/pics/${f}`, onUpdate: updates,
    });
    const capture = (id: string, events: CombatEvent[], round = 1) => {
        const before = { ...snapshot, state: { ...snapshot.state, combat: { active: true, round, currentTurn: 0, enemies: [], initiative: [], log: [] } } };
        pictures.capture(sessionId, id, events, before, snapshot.state);
    };
    return { images, updates, queue, pictures, capture };
}

describe('combat artwork selection', () => {
    it('uses openings and resolved highlights, skipping normal hits and misses', () => {
        expect(combatMoment([{ ...crit, crit: false }])).toBeNull();
        expect(combatMoment([{ ...crit, hit: false }])).toBeNull();
        expect(combatMoment([{ type: 'text', content: 'A critical hit! Goblin dies!' }])).toBeNull();
        expect(combatMoment([crit])).toMatchObject({ kind: 'critical', eventIndex: 0 });
        expect(combatMoment([crit, kill])).toMatchObject({ kind: 'finisher', eventIndex: 1, action: expect.stringContaining('Fire Bolt') });
        expect(combatMoment([{ ...kill, spell: 'Magic Missile' }])).toMatchObject({ kind: 'finisher', action: expect.stringContaining('casts Magic Missile') });
        expect(combatMoment([...opening, crit, kill])).toMatchObject({
            kind: 'opening', actors: ['Aria', 'Goblin'], allies: ['Aria'], enemies: ['Goblin'],
        });
    });

    it('stages opposing sides separately, enriches SRD enemies, and excludes secrets', () => {
        const prompt = combatPrompt(combatMoment([...opening, kill])!, snapshot, snapshot.state);
        expect(prompt).toContain('Left side of frame');
        expect(prompt).toContain('Right side of frame');
        expect(prompt).toContain('copper braid, green eyes');
        expect(prompt).toContain('small hostile goblin');
        expect(prompt).toContain('scrawny green-skinned goblin');
        expect(prompt).toContain('scimitar');
        expect(prompt).toContain('Forest Trail');
        expect(prompt).toContain('before any attacks land');
        expect(prompt).not.toContain('Aria');
        expect(prompt).not.toContain('SECRET');
        expect(prompt).not.toContain('collapses defeated');
    });

    it('includes matching encounter positioning on openings and skips unrelated encounters', () => {
        const caveState = {
            ...snapshot.state,
            currentLocationId: 'cave_entrance',
            enemies: [{ id: 'g1', name: 'Goblin Lookout', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25, srd_index: 'goblin' }],
        };
        const lookoutOpening: CombatEvent[] = [
            { type: 'combat_start', round: 1 },
            { type: 'initiative', entries: [
                { name: 'Aria', characterType: 'pc', roll: 15, modifier: 2, total: 17 },
                { name: 'Goblin Lookout', characterType: 'npc', roll: 12, modifier: 2, total: 14 },
            ] },
        ];
        const matchingPrompt = combatPrompt(combatMoment(lookoutOpening)!, { ...snapshot, state: caveState }, caveState);
        expect(matchingPrompt).toContain('Enemy positioning: A single goblin crouches behind a rock near the entrance');
        expect(matchingPrompt).toContain('small hostile goblin');
        expect(matchingPrompt).not.toContain('Perception DC 12');

        const unrelatedOpening: CombatEvent[] = [
            { type: 'combat_start', round: 1 },
            { type: 'initiative', entries: [
                { name: 'Aria', characterType: 'pc', roll: 15, modifier: 2, total: 17 },
                { name: 'Wolf', characterType: 'npc', roll: 12, modifier: 2, total: 14 },
            ] },
        ];
        const unrelatedState = {
            ...snapshot.state,
            currentLocationId: 'cave_entrance',
            enemies: [{ id: 'w1', name: 'Wolf', hp: 11, hp_max: 11, ac: 13, attack_bonus: 4, damage: '2d4+2', cr: 0.25, srd_index: 'wolf' }],
        };
        const unrelatedPrompt = combatPrompt(combatMoment(unrelatedOpening)!, { ...snapshot, state: unrelatedState }, unrelatedState);
        expect(unrelatedPrompt).not.toContain('crouches behind a rock');
        expect(unrelatedPrompt).toContain('snarling gray timber wolf');
    });

    it('groups duplicate enemies cleanly and frames directional clashes for highlights', () => {
        const hordeOpening: CombatEvent[] = [
            { type: 'combat_start', round: 1 },
            { type: 'initiative', entries: [
                { name: 'Aria', characterType: 'pc', roll: 18, modifier: 2, total: 20 },
                { name: 'Goblin 1', characterType: 'npc', roll: 12, modifier: 2, total: 14 },
                { name: 'Goblin 2', characterType: 'npc', roll: 11, modifier: 2, total: 13 },
                { name: 'Goblin 3', characterType: 'npc', roll: 10, modifier: 2, total: 12 },
            ] },
        ];
        const openingPrompt = combatPrompt(combatMoment(hordeOpening)!, snapshot, snapshot.state);
        expect(openingPrompt).toContain('three small hostile goblins');
        expect(openingPrompt).not.toContain('Goblin 1');

        const critPrompt = combatPrompt(combatMoment([crit])!, snapshot, snapshot.state);
        expect(critPrompt).toContain('Attacker (left');
        expect(critPrompt).toContain('Target (right');
        expect(critPrompt).toContain('Fire Bolt');
        expect(critPrompt).not.toContain('Aria');
    });

    it('rewrites combat prompts through the optional LLM brief helper', async () => {
        const llm = scriptedLlm(() => ({ text: 'From over the fighter’s shoulder on the left, a small snarling goblin aims a shortbow across the mossy cavern.' }));
        const draft = combatPrompt(combatMoment(opening)!, snapshot, snapshot.state);
        const brief = await writeCombatBrief(llm.binding, draft);
        expect(brief).toContain('snarling goblin');
        expect(llm.calls[0].systemPrompt).toContain('opposing sides');
        const finalPrompt = combatPromptFromBrief(brief, 'opening');
        expect(finalPrompt).toContain('Dramatic fantasy battle illustration');
        expect(finalPrompt).toContain(brief);
    });

    it('keeps unconventional non-humanoid hero appearances instead of wrapping them in humanoid sheet race', () => {
        const dogSnapshot: CombatSnapshot = {
            ...snapshot,
            party: [{
                ...snapshot.party[0],
                name: 'Aria',
                gender: 'male',
                race: 'Halfling',
                class: 'Fighter',
                appearance: 'A small dog',
                appearance_expanded: 'A small scruffy brown dog with floppy ears and a leather collar. Loyal and quick.',
            }],
        };
        const prompt = combatPrompt(combatMoment(opening)!, dogSnapshot, dogSnapshot.state);
        expect(prompt).toContain('A small scruffy brown dog with floppy ears and a leather collar.');
        expect(prompt).not.toMatch(/halfling|male/i);
    });
});

describe('CombatPictures', () => {
    it('returns immediately, snapshots the prompt, and saves a ready picture for replay without regenerating', async () => {
        let finish!: (png: Buffer) => void;
        const { images, pictures, capture } = setup(() => new Promise(resolve => { finish = resolve; }));
        capture('start', opening);
        expect(pictures.list(sessionId)[0]).toMatchObject({ toolCallId: 'start', status: 'pending', url: null });
        snapshot.party[0].appearance = 'changed later';
        await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
        expect(images.generate.mock.calls[0][0].prompt).toContain('copper braid');
        finish(TINY_PNG);
        await pictures.idle();
        const saved = store.listCombatPictures(sessionId)[0];
        expect(existsSync(join(dir, saved.file))).toBe(true);
        expect(pictures.list(sessionId)[0]).toMatchObject({ status: 'ready', url: `/pics/${saved.file}` });
        capture('start', opening);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce();
        expect(new SessionStore(sqlite).listCombatPictures(sessionId)[0].status).toBe('ready');
    });

    it('limits highlights per encounter and round, survives service recreation, and resets on a new encounter', async () => {
        const first = setup();
        first.capture('start', opening);
        first.capture('crit1', [crit]);
        first.capture('kill1', [kill]); // same round
        await first.pictures.idle();
        const second = setup();
        second.capture('kill2', [kill], 2);
        second.capture('crit3', [crit], 3); // encounter cap
        second.capture('new-start', opening);
        second.capture('new-crit', [crit]);
        await second.pictures.idle();
        expect(store.listCombatPictures(sessionId).map(p => p.toolCallId)).toEqual(['start', 'crit1', 'kill2', 'new-start', 'new-crit']);
    });

    it('uses the round at the depicted event, before automatic turns advance it', async () => {
        const { capture, pictures } = setup();
        capture('start', opening);
        capture('crit', [crit, { type: 'round', number: 2 }]);
        capture('kill', [kill], 2);
        await pictures.idle();
        expect(store.listCombatPictures(sessionId).map(p => p.round)).toEqual([1, 1, 2]);
    });

    it('backs off after provider errors, settles pending pictures, and still allows gameplay', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { images, capture, pictures } = setup(async () => { throw new Error('offline'); });
        capture('start', opening);
        capture('crit', [crit]);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce();
        expect(pictures.list(sessionId).map(p => p.status)).toEqual(['failed', 'failed']);
        capture('next-start', opening);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce();
        expect(images.release).toHaveBeenCalled();
    });

    it('bounds the queue when several tables request images at once', async () => {
        let finish!: (png: Buffer) => void;
        const { images, pictures } = setup(() => new Promise(resolve => { finish = resolve; }));
        for (let i = 0; i < 10; i++) {
            const id = store.createSession('campaign', `Table ${i}`);
            pictures.capture(id, 'start', opening, snapshot, snapshot.state);
        }
        await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
        pictures.close();
        finish(TINY_PNG);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce();
        const rows = sqlite.prepare('SELECT data FROM combat_pictures').all() as { data: string }[];
        expect(rows.filter(r => JSON.parse(r.data).status === 'pending')).toHaveLength(8);
        expect(rows.filter(r => JSON.parse(r.data).status === 'failed')).toHaveLength(2);
        const restarted = new SessionStore(sqlite);
        expect(restarted.listCombatPictures(sessionId)).toEqual([]);
        expect((sqlite.prepare('SELECT data FROM combat_pictures').all() as { data: string }[])
            .every(r => JSON.parse(r.data).status === 'failed')).toBe(true);
    });

    it('discards images for deleted sessions and after shutdown', async () => {
        for (const close of [false, true]) {
            let finish!: (png: Buffer) => void;
            const { images, pictures, capture, updates } = setup(() => new Promise(resolve => { finish = resolve; }));
            sessionId = store.createSession('campaign', 'Later');
            capture('start', opening);
            await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
            const file = store.listCombatPictures(sessionId)[0].file;
            if (close) pictures.close();
            else store.deleteSession(sessionId);
            finish(TINY_PNG);
            await pictures.idle();
            expect(existsSync(join(dir, file))).toBe(false);
            expect(updates).toHaveBeenCalledOnce(); // pending only
        }
    });

    it('rewrites combat prompts via llm before running GPU unload hooks, and falls back on llm failure', async () => {
        const order: string[] = [];
        const llm = scriptedLlm(() => {
            order.push('llm-brief');
            return { text: 'The copper-braided fighter braces on the left as a snarling goblin aims from the cave shadows on the right.' };
        });
        const first = setup(async () => { order.push('paint'); return TINY_PNG; }, {
            llm: llm.binding,
            hooks: {
                before: async () => { order.push('gpu-before'); },
                after: async () => { order.push('gpu-after'); },
            },
        });
        first.capture('start', opening);
        await first.pictures.idle();
        expect(order).toEqual(['llm-brief', 'gpu-before', 'paint', 'gpu-after']);
        expect(first.images.generate.mock.calls[0][0].prompt).toContain('copper-braided fighter braces on the left');

        // Empty/failed brief falls back to structured prompt without failing the picture or tripping backoff.
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const brokenLlm = scriptedLlm(() => ({ text: '' }));
        const second = setup(async () => TINY_PNG, { llm: brokenLlm.binding });
        second.capture('start-2', opening);
        await second.pictures.idle();
        expect(second.images.generate).toHaveBeenCalledOnce();
        expect(second.images.generate.mock.calls[0][0].prompt).toContain('Left side of frame');
        expect(second.pictures.list(sessionId).find(p => p.toolCallId === 'start-2')?.status).toBe('ready');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('painting combat from structured prompt'));
    });
});

it('serializes GPU batches and runs cleanup even after a failed batch', async () => {
    const order: string[] = [];
    const images = { name: 'fake', generate: async () => TINY_PNG, release: async () => { order.push('release'); } };
    const queue = new ImageQueue(images, { before: async () => { order.push('before'); }, after: async () => { order.push('after'); } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = queue.run(async () => { order.push('portrait'); await gate; throw new Error('failed'); });
    const rejected = expect(first).rejects.toThrow('failed');
    const second = queue.run(async () => { order.push('combat'); });
    await vi.waitFor(() => expect(order).toEqual(['before', 'portrait']));
    release();
    await rejected;
    await second;
    expect(order).toEqual(['before', 'portrait', 'release', 'after', 'before', 'combat', 'release', 'after']);
});
