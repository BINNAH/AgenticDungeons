import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameDB, type CombatEvent } from '@agentic-dungeons/engine';
import {
    buildCombatEditSnapshot,
    buildHighlightEdit,
    buildOpeningEnemyEdit,
    buildOpeningPartyEdit,
    CombatPictures,
    combatMoment,
    combatPrompt,
    combatPromptFromBrief,
    composeContactStrip,
    writeCombatBrief,
    type CombatSnapshot,
} from '../src/images/combat';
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

    it('trims long expanded appearances on word boundaries and avoids raw quest_giver role slugs', () => {
        const longAppearance = 'A large glossy brown pile of classic cartoon poop with a smooth rounded base, wide oval eyes, chunky muscular arms, crossed leather weapon straps, a tiny dented iron helmet, and twin gleaming steel broadswords ready for tabletop mayhem every single turn';
        const marenOpening: CombatEvent[] = [
            { type: 'combat_start', round: 1 },
            { type: 'initiative', entries: [
                { name: 'Aria', characterType: 'pc', roll: 18, modifier: 2, total: 20 },
                { name: 'Elder Maren', characterType: 'npc', roll: 8, modifier: 0, total: 8 },
            ] },
        ];
        const marenSnapshot: CombatSnapshot = {
            state: { ...snapshot.state, currentLocationId: 'millhaven', enemies: [] },
            party: [{ ...snapshot.party[0], appearance_expanded: longAppearance }],
        };
        const prompt = combatPrompt(combatMoment(marenOpening)!, marenSnapshot, marenSnapshot.state);
        expect(prompt).not.toContain('quest_giver');
        expect(prompt).toContain('hostile opponent');
        expect(prompt).toContain('village elder in her sixties');
        expect(prompt).not.toMatch(/\btabletop\s+mayhe\b/);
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

    it('uses two-pass edit mode with instigator up front, allies contact strip, and enemy portraits on openings', async () => {
        const portraitDir = join(dir, 'portraits');
        const arenaFile = join(dir, 'arena-millhaven.png');
        mkdirSync(portraitDir, { recursive: true });
        writeFileSync(arenaFile, Buffer.from('arena-png'));
        writeFileSync(join(portraitDir, 'poop.png'), Buffer.from('poop-png'));
        writeFileSync(join(portraitDir, 'cleric.png'), Buffer.from('cleric-png'));
        writeFileSync(join(portraitDir, 'rogue.png'), Buffer.from('rogue-png'));
        writeFileSync(join(portraitDir, 'wizard.png'), Buffer.from('wizard-png'));

        const db = new GameDB(sqlite);
        const campaign = db.createCampaign({ name: 'Millhaven Fight' });
        const cleric = db.createCharacter({ name: 'ClericPerson', race: 'Gnome', class: 'Cleric', appearance: 'spiky red hair' });
        const rogue = db.createCharacter({ name: 'RogueKid', race: 'Gnome', class: 'Rogue', appearance: 'hooded red hair' });
        const poop = db.createCharacter({ name: 'Poop Man', race: 'Human', class: 'Fighter', appearance: 'cartoon poop warrior' });
        const wizard = db.createCharacter({ name: 'WizardGuy', race: 'Elf', class: 'Wizard', appearance: 'silver-haired elf' });
        db.updateCharacter(cleric.id, { portrait: 'portraits/cleric.png' });
        db.updateCharacter(rogue.id, { portrait: 'portraits/rogue.png' });
        db.updateCharacter(poop.id, { portrait: 'portraits/poop.png' });
        db.updateCharacter(wizard.id, { portrait: 'portraits/wizard.png' });
        for (const c of [cleric, rogue, poop, wizard]) db.addCharacterToCampaign(campaign.id, c.id);
        const fightSession = store.createSession(campaign.id, 'Millhaven');

        const llm = scriptedLlm(() => ({ text: 'should not be called for edit mode' }));
        const pass1Output = Buffer.from('pass1-png');
        const pass2Output = TINY_PNG;
        const calls: ImageRequest[] = [];
        const images = {
            name: 'fake-klein',
            supportsEdit: true,
            generate: vi.fn(async (req: ImageRequest) => {
                calls.push(req);
                return calls.length === 1 ? pass1Output : pass2Output;
            }),
            release: vi.fn(async () => {}),
        };
        const stripBuf = Buffer.from('allies-strip-png');
        const composeStrip = vi.fn(async (_portraits: Buffer[]) => stripBuf);
        const queue = new ImageQueue(images);
        const pictures = new CombatPictures({
            store,
            queue,
            llm: llm.binding,
            dir,
            portraitDir,
            arenaFileFor: () => arenaFile,
            composeStrip,
            width: 1344,
            height: 768,
            urlFor: f => `/pics/${f}`,
            onUpdate: () => {},
        });

        const millhavenState = {
            combat: null,
            enemies: [{ id: 'maren', name: 'Elder Maren', npcId: 'elder_maren', hp: 6, hp_max: 6, ac: 10, attack_bonus: 2, damage: '1d4', cr: 0 }],
            templateId: 'goblin_cave',
            currentLocationId: 'millhaven',
        };
        const fightBefore: CombatSnapshot = {
            state: millhavenState,
            party: db.getCampaignCharacters(campaign.id),
            instigator: 'Poop Man',
        };
        const marenOpening: CombatEvent[] = [
            { type: 'combat_start', round: 1 },
            { type: 'initiative', entries: [
                { name: 'ClericPerson', characterType: 'pc', roll: 20, modifier: 0, total: 20 },
                { name: 'RogueKid', characterType: 'pc', roll: 16, modifier: 3, total: 19 },
                { name: 'Poop Man', characterType: 'pc', roll: 12, modifier: 1, total: 13 },
                { name: 'WizardGuy', characterType: 'pc', roll: 10, modifier: 1, total: 11 },
                { name: 'Elder Maren', characterType: 'npc', roll: 5, modifier: 0, total: 5 },
            ] },
        ];

        pictures.capture(fightSession, 'maren-start', marenOpening, fightBefore, millhavenState);
        await pictures.idle();

        expect(llm.calls).toHaveLength(0);
        expect(composeStrip).toHaveBeenCalledOnce();
        expect(composeStrip.mock.calls[0][0]).toHaveLength(3);
        expect(calls).toHaveLength(2);

        // Pass 1: [arena, instigator (Poop Man), alliesStrip]
        expect(calls[0].images).toEqual([Buffer.from('arena-png'), Buffer.from('poop-png'), stripBuf]);
        expect(calls[0].prompt).toContain('front-left foreground, cartoon poop warrior');
        expect(calls[0].prompt).toContain('strictly matching image 2');
        expect(calls[0].prompt).toContain('left panel of image 3');
        expect(calls[0].prompt).toContain('middle panel of image 3');
        expect(calls[0].prompt).toContain('right panel of image 3');
        expect(calls[0].prompt).toContain('RIGHT half of the scene completely empty');

        // Pass 2: [pass1Output, elder-maren.webp]
        expect(calls[1].images).toHaveLength(2);
        expect(calls[1].images?.[0]).toEqual(pass1Output);
        expect(calls[1].images?.[1].length).toBeGreaterThan(100);
        expect(calls[1].prompt).toContain('left half of image 1');
        expect(calls[1].prompt).toContain('matching the exact appearance from image 2');
        expect(calls[1].prompt).toContain('village elder in her sixties');
        expect(calls[1].prompt).not.toContain('quest_giver');
        expect(pictures.list(fightSession)[0].status).toBe('ready');
    });

    it('falls back to individual ally refs when strip composition is unavailable and groups duplicate monsters', async () => {
        const portraitDir = join(dir, 'portraits-fallback');
        mkdirSync(portraitDir, { recursive: true });
        writeFileSync(join(portraitDir, 'a.png'), Buffer.from('a'));
        writeFileSync(join(portraitDir, 'b.png'), Buffer.from('b'));
        writeFileSync(join(portraitDir, 'c.png'), Buffer.from('c'));

        const db = new GameDB(sqlite);
        const campaign = db.createCampaign({ name: 'Cave' });
        const a = db.createCharacter({ name: 'HeroA', class: 'Fighter', appearance: 'tall knight' });
        const b = db.createCharacter({ name: 'HeroB', class: 'Cleric', appearance: 'dwarf cleric' });
        const c = db.createCharacter({ name: 'HeroC', class: 'Rogue', appearance: 'elf scout' });
        db.updateCharacter(a.id, { portrait: 'portraits/a.png' });
        db.updateCharacter(b.id, { portrait: 'portraits/b.png' });
        db.updateCharacter(c.id, { portrait: 'portraits/c.png' });
        for (const pc of [a, b, c]) db.addCharacterToCampaign(campaign.id, pc.id);

        const caveState = {
            combat: null,
            enemies: [
                { id: 'g1', name: 'Goblin 1', srd_index: 'goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25 },
                { id: 'g2', name: 'Goblin 2', srd_index: 'goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25 },
                { id: 'g3', name: 'Goblin 3', srd_index: 'goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25 },
            ],
            templateId: 'goblin_cave',
            currentLocationId: 'main_chamber',
        };
        const caveOpening: CombatEvent[] = [
            { type: 'combat_start', round: 1 },
            { type: 'initiative', entries: [
                { name: 'HeroA', characterType: 'pc', roll: 18, modifier: 0, total: 18 },
                { name: 'HeroB', characterType: 'pc', roll: 14, modifier: 0, total: 14 },
                { name: 'HeroC', characterType: 'pc', roll: 12, modifier: 0, total: 12 },
                { name: 'Goblin 1', characterType: 'npc', roll: 9, modifier: 2, total: 11 },
                { name: 'Goblin 2', characterType: 'npc', roll: 8, modifier: 2, total: 10 },
                { name: 'Goblin 3', characterType: 'npc', roll: 7, modifier: 2, total: 9 },
            ] },
        ];
        const snap = buildCombatEditSnapshot(
            combatMoment(caveOpening)!,
            caveOpening,
            { state: caveState, party: db.getCampaignCharacters(campaign.id) },
            caveState,
            { portraitDir },
        );
        expect(snap.kind).toBe('opening');
        if (snap.kind !== 'opening') return;

        const pass1 = await buildOpeningPartyEdit(snap, Buffer.from('cave-arena'), async () => null);
        expect(pass1.images).toEqual([Buffer.from('cave-arena'), Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]);
        expect(pass1.prompt).toContain('strictly matching image 2');
        expect(pass1.prompt).toContain('(image 3)');
        expect(pass1.prompt).toContain('(image 4)');

        const pass2 = buildOpeningEnemyEdit(snap, Buffer.from('cave-pass1'));
        expect(pass2.images).toHaveLength(2); // pass1 + ONE shared goblin.webp reference for all three goblins
        expect(pass2.prompt).toContain('THREE small hostile goblins matching the exact appearance from image 2');
    });

    it('uses direct 3-ref multi-reference edit for 1v1 combat highlights and skips Pass 2 on shutdown', async () => {
        const portraitDir = join(dir, 'portraits-hl');
        const arenaFile = join(dir, 'arena-hl.png');
        mkdirSync(portraitDir, { recursive: true });
        writeFileSync(arenaFile, Buffer.from('arena-hl'));
        writeFileSync(join(portraitDir, 'aria.png'), Buffer.from('aria-png'));

        const db = new GameDB(sqlite);
        const pc = snapshot.party[0];
        db.updateCharacter(pc.id, { portrait: 'portraits/aria.png' });
        const updatedParty = [{ ...pc, portrait: 'portraits/aria.png' }];
        const caveState = { ...snapshot.state, currentLocationId: 'main_chamber' };
        const snap = buildCombatEditSnapshot(
            combatMoment([crit, kill])!,
            [crit, kill],
            { state: caveState, party: updatedParty },
            caveState,
            { portraitDir },
        );
        expect(snap.kind).toBe('finisher');
        if (snap.kind !== 'finisher') return;
        const edit = buildHighlightEdit(snap, Buffer.from('arena-hl'));
        expect(edit).not.toBeNull();
        expect(edit!.images).toHaveLength(3); // [arena, aria, goblin.webp]
        expect(edit!.images[0]).toEqual(Buffer.from('arena-hl'));
        expect(edit!.images[1]).toEqual(Buffer.from('aria-png'));
        expect(edit!.prompt).toContain('environment from image 1');
        expect(edit!.prompt).toContain('strictly matching image 2');
        expect(edit!.prompt).toContain('strictly matching image 3');
        expect(edit!.prompt).toContain('Fire Bolt');
        expect(edit!.prompt).toContain('collapses backward defeated');

        // Verify shutdown during Pass 1 skips Pass 2 cleanly.
        let finishPass1!: (png: Buffer) => void;
        const generate = vi.fn(() => new Promise<Buffer>(resolve => { finishPass1 = resolve; }));
        const queue = new ImageQueue({ name: 'fake-klein', supportsEdit: true, generate });
        const pictures = new CombatPictures({
            store, queue, dir, portraitDir, arenaFileFor: () => arenaFile, width: 96, height: 64,
            urlFor: f => `/pics/${f}`, onUpdate: () => {},
        });
        pictures.capture(sessionId, 'cancel-opening', opening, { state: caveState, party: updatedParty }, caveState);
        await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
        pictures.close();
        finishPass1(TINY_PNG);
        await pictures.idle();
        expect(generate).toHaveBeenCalledOnce();
    });

    it('stitches a valid PNG contact strip via sharp when available', async () => {
        const strip = await composeContactStrip([TINY_PNG, TINY_PNG, TINY_PNG], 32);
        expect(strip).not.toBeNull();
        expect(strip!.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    });

    it('streams stage-aware progress across two-pass combat openings and clears it once ready', async () => {
        const portraitDir = join(dir, 'portraits-prog');
        const arenaFile = join(dir, 'arena-prog.png');
        mkdirSync(portraitDir, { recursive: true });
        writeFileSync(arenaFile, Buffer.from('arena-prog'));
        writeFileSync(join(portraitDir, 'aria.png'), Buffer.from('aria-prog'));

        const db = new GameDB(sqlite);
        const pc = snapshot.party[0];
        db.updateCharacter(pc.id, { portrait: 'portraits/aria.png' });
        const partyWithPortrait = [{ ...pc, portrait: 'portraits/aria.png' }];
        const caveState = { ...snapshot.state, currentLocationId: 'main_chamber' };

        const seen: Array<{ status: string; progress?: { status: string; stage?: number; totalStages?: number; step?: number; totalSteps?: number; percent?: number } }> = [];
        let pass = 0;
        const images = {
            name: 'fake-klein',
            supportsEdit: true,
            generate: vi.fn(async (req: ImageRequest) => {
                pass += 1;
                req.onProgress?.({ status: 'Encoding prompt…' });
                req.onProgress?.({ status: 'Step 2/4', step: 2, totalSteps: 4 });
                req.onProgress?.({ status: 'Decoding image…', step: 4, totalSteps: 4 });
                return pass === 1 ? Buffer.from('pass1') : TINY_PNG;
            }),
        };
        const queue = new ImageQueue(images);
        const pictures = new CombatPictures({
            store,
            queue,
            dir,
            portraitDir,
            arenaFileFor: () => arenaFile,
            width: 96,
            height: 64,
            urlFor: f => `/pics/${f}`,
            onUpdate: (_sid, pic) => seen.push({ status: pic.status, progress: pic.progress }),
        });

        pictures.capture(sessionId, 'prog-start', opening, { state: caveState, party: partyWithPortrait }, caveState);
        await pictures.idle();

        const labels = seen.map(s => s.progress?.status).filter((s): s is string => Boolean(s));
        expect(labels[0]).toContain('Painting party (1/2)');
        expect(labels).toContain('Painting party (1/2) · Step 2/4');
        expect(labels).toContain('Adding enemies (2/2)…');
        expect(labels).toContain('Adding enemies (2/2) · Step 2/4');
        const percents = seen.map(s => s.progress?.percent).filter((n): n is number => typeof n === 'number');
        for (let i = 1; i < percents.length; i++) expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
        expect(seen.at(-1)).toEqual({ status: 'ready', progress: undefined });
        expect(pictures.list(sessionId).find(p => p.toolCallId === 'prog-start')?.progress).toBeUndefined();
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
