/**
 * Location pictures: painting order, caching, failure back-off, and that
 * players only get pictures of places they've been.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCampaignTemplate, resolveCampaignAsset, type GameState } from '@agentic-dungeons/engine';
import type { LlmBinding } from '../src/llm';
import type { ImageRequest } from '../src/images/comfyui';
import { LocationPictures, locationPrompt, writeLocationBrief } from '../src/images/locations';
import { describeScene, describeStartLocation } from '../src/scene';
import { scriptedLlm, TINY_PNG } from './helpers';

const T = 'goblin_cave';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-locations-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(generate: (req: ImageRequest) => Promise<Buffer> = async () => TINY_PNG, retryMs?: number, llm?: LlmBinding) {
    const images = { name: 'fake', generate: vi.fn(generate), release: vi.fn(async () => {}) };
    const hooks = { before: vi.fn(async () => {}), after: vi.fn(async () => {}) };
    const onReady = vi.fn();
    const pictures = new LocationPictures({
        images, llm, hooks, dir, width: 96, height: 64, retryMs,
        urlFor: file => `/api/locations/${file}`,
        onReady,
    });
    return { pictures, images, hooks, onReady };
}

/** Which location each generate call painted, by name (no model: the prompt holds the description). */
const painted = (calls: [ImageRequest][]) =>
    calls.map(([req]) => getCampaignTemplate(T)!.locations.find(l => req.prompt.includes(l.description))?.name);

describe('locationPrompt', () => {
    const village = { name: 'Millhaven', type: 'town' as const, description: 'A small farming village with a well.' };

    it('paints the place from its description', () => {
        const prompt = locationPrompt(village);
        expect(prompt.startsWith('An establishing shot of a town in a fantasy world. A small farming village with a well.')).toBe(true);
        expect(prompt).toContain('no text');
        expect(prompt).not.toContain('Millhaven'); // names can mislead the painter ("The Goblin Warren")
    });

    it('uses the painter brief instead of the description when there is one', () => {
        const prompt = locationPrompt(village, 'Timber houses around a stone well.');
        expect(prompt).toContain('Timber houses around a stone well.');
        expect(prompt).not.toContain('farming village');
    });
});

describe('writeLocationBrief', () => {
    it('asks the model for only what is visible, without names', async () => {
        const llm = scriptedLlm(() => ({ text: 'Timber houses around a stone well; villagers glance toward the trees.' }));
        const brief = await writeLocationBrief(llm.binding, { name: 'Millhaven', type: 'town', description: 'Goblin raids have everyone on edge.' });
        expect(brief).toBe('Timber houses around a stone well; villagers glance toward the trees.');
        expect(llm.calls[0].systemPrompt).toMatch(/only what is visible/);
        expect(JSON.stringify(llm.calls[0].messages)).toContain('Goblin raids have everyone on edge.');
    });
});

describe('LocationPictures', () => {
    it('paints each location once and serves it from then on', async () => {
        const { pictures, images, hooks, onReady } = setup();
        expect(pictures.url(T, 'millhaven')).toBeNull();

        pictures.prefetch(T, ['millhaven', 'forest_trail']);
        await pictures.idle();
        expect(painted(images.generate.mock.calls)).toEqual(['Millhaven', 'Forest Trail']);
        expect(images.generate.mock.calls[0][0]).toMatchObject({ width: 96, height: 64 });
        const url = pictures.url(T, 'millhaven');
        expect(url).toMatch(/^\/api\/locations\/location-[0-9a-f]+\.png$/);
        expect(existsSync(join(dir, url!.split('/').pop()!))).toBe(true);
        expect(onReady).toHaveBeenCalledWith(T, 'millhaven', url);
        expect(hooks.before).toHaveBeenCalledOnce();
        expect(hooks.after).toHaveBeenCalledOnce();
        expect(images.release).toHaveBeenCalledOnce();

        pictures.prefetch(T, ['millhaven', 'forest_trail']);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledTimes(2);
    });

    it('moves where the party is now to the front of the line', async () => {
        let finishFirst!: () => void;
        const first = new Promise<void>(r => { finishFirst = r; });
        const { pictures, images } = setup(async () => {
            if (images.generate.mock.calls.length === 1) await first;
            return TINY_PNG;
        });
        pictures.prefetch(T, ['millhaven', 'forest_trail', 'cave_entrance']);
        await vi.waitFor(() => expect(images.generate).toHaveBeenCalledOnce());
        // Millhaven is being painted; the party walks on before the rest are done.
        pictures.prefetch(T, ['cave_entrance', 'forest_trail']);
        finishFirst();
        await pictures.idle();
        expect(painted(images.generate.mock.calls)).toEqual(['Millhaven', 'Cave Entrance', 'Forest Trail']);
    });

    it('backs off after a failure instead of retrying every call', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let up = false;
        const { pictures, images } = setup(async () => {
            if (!up) throw new Error("Can't reach ComfyUI");
            return TINY_PNG;
        });
        pictures.prefetch(T, ['millhaven', 'forest_trail']);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce(); // the rest of the line was dropped
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("Can't reach ComfyUI"));

        up = true;
        pictures.prefetch(T, ['millhaven']);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledOnce(); // still backing off
        warn.mockRestore();
    });

    it('tries again once the back-off is over', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let up = false;
        const { pictures, images } = setup(async () => {
            if (!up) throw new Error('down');
            return TINY_PNG;
        }, 0);
        pictures.prefetch(T, ['millhaven']);
        await pictures.idle();
        up = true;
        pictures.prefetch(T, ['millhaven']);
        await pictures.idle();
        expect(images.generate).toHaveBeenCalledTimes(2);
        expect(pictures.url(T, 'millhaven')).not.toBeNull();
        warn.mockRestore();
    });

    it("paints from the model's brief, or from the description when the model fails", async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const llm = scriptedLlm(ctx => JSON.stringify(ctx.messages).includes('Millhaven')
            ? { text: 'Timber houses around a stone well.' }
            : { text: '' });
        const { pictures, images } = setup(undefined, undefined, llm.binding);
        pictures.prefetch(T, ['millhaven', 'forest_trail']);
        await pictures.idle();
        const [village, trail] = images.generate.mock.calls.map(([req]) => req.prompt);
        expect(village).toContain('Timber houses around a stone well.');
        expect(village).not.toMatch(/goblin/i);
        expect(trail).toContain(getCampaignTemplate(T)!.locations.find(l => l.id === 'forest_trail')!.description);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('as written'));
        expect(pictures.url(T, 'forest_trail')).not.toBeNull();
        warn.mockRestore();
    });

    it('ignores locations the adventure does not have', async () => {
        const { pictures, images } = setup();
        pictures.prefetch(T, ['nowhere']);
        pictures.prefetch('no_such_adventure', ['millhaven']);
        await pictures.idle();
        expect(images.generate).not.toHaveBeenCalled();
        expect(pictures.url(T, 'nowhere')).toBeNull();
    });
});

describe('describeScene pictures', () => {
    const everyPicture = (templateId: string, locationId: string) => `/pics/${templateId}/${locationId}.png`;

    it('only shows pictures of places the party has been', () => {
        const state: GameState = { combat: null, enemies: [], templateId: T, currentLocationId: 'forest_trail', visitedLocations: ['millhaven', 'forest_trail'] };
        expect(describeScene(state, everyPicture)?.pictures).toEqual({
            'Millhaven': '/pics/goblin_cave/millhaven.png',
            'Forest Trail': '/pics/goblin_cave/forest_trail.png',
        });
    });

    it('leaves out places that are not painted yet, and everything without a source', () => {
        const state: GameState = { combat: null, enemies: [], templateId: T, currentLocationId: 'millhaven', visitedLocations: ['millhaven'] };
        expect(describeScene(state, () => null)?.pictures).toEqual({});
        expect(describeScene(state)?.pictures).toEqual({});
    });
});

describe('campaign portraits and start location', () => {
    const assetUrl = (templateId: string, path: string) => `/api/campaign-assets/${templateId}/${path}`;

    it('resolves bundled campaign images and blocks traversal or non-image files', () => {
        expect(resolveCampaignAsset(T, 'goblin-cave/elder-maren.webp')).toBeTruthy();
        expect(resolveCampaignAsset(T, 'goblin-cave/brin-the-smith.webp')).toBeTruthy();
        expect(resolveCampaignAsset(T, 'goblin-cave/goblin-lookout.webp')).toBeTruthy();
        expect(resolveCampaignAsset(T, 'goblin-cave/goblin.webp')).toBeTruthy();
        expect(resolveCampaignAsset(T, 'goblin-cave/wolf.webp')).toBeTruthy();
        expect(resolveCampaignAsset(T, 'goblin-cave.json')).toBeNull();
        expect(resolveCampaignAsset(T, '../types.ts')).toBeNull();
        expect(resolveCampaignAsset(T, '../../package.json')).toBeNull();
        expect(resolveCampaignAsset('missing_template', 'goblin-cave/wolf.webp')).toBeNull();
    });

    it('exposes portraits for visited NPCs and encountered mobs without spoiling unvisited rooms', () => {
        const atVillage: GameState = { combat: null, enemies: [], templateId: T, currentLocationId: 'millhaven', visitedLocations: ['millhaven'] };
        const villageScene = describeScene(atVillage, undefined, assetUrl);
        expect(villageScene?.npcs.map(n => [n.name, n.portraitUrl])).toEqual([
            ['Elder Maren', '/api/campaign-assets/goblin_cave/goblin-cave/elder-maren.webp'],
            ['Brin the Smith', '/api/campaign-assets/goblin_cave/goblin-cave/brin-the-smith.webp'],
        ]);
        expect(villageScene?.portraits?.['elder maren']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/elder-maren.webp');
        expect(villageScene?.portraits?.['brin the smith']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/brin-the-smith.webp');
        expect(villageScene?.portraits?.['goblin lookout']).toBeUndefined();
        expect(villageScene?.portraits?.['wolf']).toBeUndefined();

        // Active enemies spawned early (e.g. wolves on the forest trail) still get their portrait.
        const trailAmbush: GameState = {
            combat: null,
            enemies: [{ id: 'e1', name: 'Wolf 1', hp: 11, hp_max: 11, ac: 13, attack_bonus: 4, damage: '2d4+2', cr: 0.25, srd_index: 'wolf' }],
            templateId: T,
            currentLocationId: 'forest_trail',
            visitedLocations: ['millhaven', 'forest_trail'],
        };
        const trailScene = describeScene(trailAmbush, undefined, assetUrl);
        expect(trailScene?.portraits?.['wolf 1']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/wolf.webp');
        expect(trailScene?.portraits?.['wolf']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/wolf.webp');
        expect(trailScene?.portraits?.['goblin lookout']).toBeUndefined();

        // Visiting cave rooms exposes distinct Goblin Lookout and Goblin portraits.
        const mainCave: GameState = {
            combat: null, enemies: [], templateId: T, currentLocationId: 'main_chamber',
            visitedLocations: ['millhaven', 'forest_trail', 'cave_entrance', 'main_chamber'],
        };
        const caveScene = describeScene(mainCave, undefined, assetUrl);
        expect(caveScene?.portraits?.['goblin lookout']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/goblin-lookout.webp');
        expect(caveScene?.portraits?.['goblin']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/goblin.webp');
    });

    it('resolves the session starting location with fallback to the first visited location', () => {
        const state: GameState = {
            combat: null, enemies: [], templateId: T, currentLocationId: 'forest_trail', visitedLocations: ['millhaven', 'forest_trail'],
        };
        expect(describeStartLocation(state, 'cave_entrance')).toMatchObject({ id: 'cave_entrance', name: 'Cave Entrance' });
        expect(describeStartLocation(state, null)).toMatchObject({ id: 'millhaven', name: 'Millhaven' });
        expect(describeStartLocation({ combat: null, enemies: [] }, null)).toBeNull();
    });

    it('hides dead NPCs from scene.npcs and marks hostile NPCs while keeping portraits available', () => {
        const state: GameState = {
            combat: null,
            enemies: [],
            templateId: T,
            currentLocationId: 'millhaven',
            visitedLocations: ['millhaven'],
            npcs: {
                elder_maren: { status: 'dead', hp: 0, hp_max: 6, hostile: true, gold: 0, items: [], lootDropped: true },
                brin_the_smith: { status: 'alive', hp: 18, hp_max: 26, hostile: true, gold: 40, items: [] },
            },
        };
        const scene = describeScene(state, undefined, assetUrl);
        expect(scene?.npcs).toEqual([
            {
                id: 'brin_the_smith',
                name: 'Brin the Smith',
                role: 'merchant',
                portraitUrl: '/api/campaign-assets/goblin_cave/goblin-cave/brin-the-smith.webp',
                hostile: true,
                disposition: 'hostile',
            },
        ]);
        expect(scene?.portraits?.['elder maren']).toBe('/api/campaign-assets/goblin_cave/goblin-cave/elder-maren.webp');
    });

    it('surfaces NPC disposition and attitudeNotes in scene.npcs and map locations', () => {
        const state: GameState = {
            combat: null,
            enemies: [],
            templateId: T,
            currentLocationId: 'millhaven',
            visitedLocations: ['millhaven'],
            npcs: {
                elder_maren: {
                    status: 'alive',
                    hp: 6,
                    hp_max: 6,
                    disposition: 'friendly',
                    attitudeNotes: ['Returned her stolen supplies'],
                    gold: 50,
                    items: [],
                },
                brin_the_smith: {
                    status: 'alive',
                    hp: 26,
                    hp_max: 26,
                    disposition: 'unfriendly',
                    attitudeNotes: ['Threatened him in the square', 'Tried to haggle rudely'],
                    gold: 40,
                    items: [],
                },
            },
        };
        const scene = describeScene(state, undefined, assetUrl);
        expect(scene?.npcs).toEqual([
            {
                id: 'elder_maren',
                name: 'Elder Maren',
                role: 'quest_giver',
                portraitUrl: '/api/campaign-assets/goblin_cave/goblin-cave/elder-maren.webp',
                disposition: 'friendly',
                attitudeNotes: ['Returned her stolen supplies'],
            },
            {
                id: 'brin_the_smith',
                name: 'Brin the Smith',
                role: 'merchant',
                portraitUrl: '/api/campaign-assets/goblin_cave/goblin-cave/brin-the-smith.webp',
                disposition: 'unfriendly',
                attitudeNotes: ['Threatened him in the square', 'Tried to haggle rudely'],
            },
        ]);
        const millhaven = scene?.map?.locations.find(l => l.id === 'millhaven');
        expect(millhaven?.npcs?.map(n => [n.id, n.disposition, n.attitudeNotes])).toEqual([
            ['elder_maren', 'friendly', ['Returned her stolen supplies']],
            ['brin_the_smith', 'unfriendly', ['Threatened him in the square', 'Tried to haggle rudely']],
        ]);
    });

    it('builds a fog-of-war map with explored places, direct frontier exits, lingering hostiles, and quest markers', () => {
        const atMillhaven: GameState = {
            combat: null,
            enemies: [],
            templateId: T,
            currentLocationId: 'millhaven',
            visitedLocations: ['millhaven'],
            quests: [{
                id: 'clear_the_cave',
                templateQuestId: 'clear_the_cave',
                name: 'Clear the Goblin Cave',
                description: 'Clear the cave.',
                status: 'active',
                giverNpcId: 'elder_maren',
                giver: 'Elder Maren',
                objectives: [
                    { id: 'reach_cave', description: 'Find the cave', done: false },
                    { id: 'return_to_maren', description: 'Return to Maren', done: false },
                ],
                acceptedAt: 1,
                updatedAt: 1,
            }],
        };
        const initialMap = describeScene(atMillhaven, undefined, assetUrl)?.map;
        expect(initialMap?.totalLocations).toBe(5);
        expect(initialMap?.locations.map(l => [l.id, l.visited])).toEqual([
            ['millhaven', true],
            ['forest_trail', false],
        ]);
        expect(initialMap?.edges).toEqual([['millhaven', 'forest_trail']]);
        // Unvisited frontier exits never reveal room details or spoilers beyond name.
        const frontier = initialMap?.locations.find(l => l.id === 'forest_trail');
        expect(frontier).toEqual({ id: 'forest_trail', name: 'Forest Trail', visited: false });
        // Rooms beyond the frontier stay completely hidden.
        expect(initialMap?.locations.find(l => l.id === 'cave_entrance')).toBeUndefined();

        // Exploring to the trail reveals Cave Entrance as a frontier exit with its active quest marker,
        // and lingering hostiles left behind in visited rooms are surfaced on the map.
        const onTrail: GameState = {
            ...atMillhaven,
            currentLocationId: 'forest_trail',
            visitedLocations: ['millhaven', 'forest_trail'],
            enemiesByLocation: {
                millhaven: [{ id: 'e1', name: 'Stray Goblin', hp: 7, hp_max: 7, ac: 15, attack_bonus: 4, damage: '1d6+2', cr: 0.25 }],
            },
        };
        const trailMap = describeScene(onTrail, undefined, assetUrl)?.map;
        expect(trailMap?.locations.map(l => [l.id, l.visited])).toEqual([
            ['millhaven', true],
            ['forest_trail', true],
            ['cave_entrance', false],
        ]);
        expect(trailMap?.locations.find(l => l.id === 'millhaven')?.enemyCount).toBe(1);
        expect(trailMap?.locations.find(l => l.id === 'cave_entrance')).toEqual({
            id: 'cave_entrance',
            name: 'Cave Entrance',
            visited: false,
            questMarkers: ['Clear the Goblin Cave'],
        });

        // Once all exploration/kill objectives are done and only the turn-in talk objective remains,
        // the quest giver's town lights up with the quest marker.
        const readyToTurnIn: GameState = {
            ...onTrail,
            quests: [{
                ...atMillhaven.quests![0],
                objectives: [
                    { id: 'reach_cave', description: 'Find the cave', done: true },
                    { id: 'return_to_maren', description: 'Return to Maren', done: false },
                ],
            }],
        };
        const turnInMap = describeScene(readyToTurnIn, undefined, assetUrl)?.map;
        expect(turnInMap?.locations.find(l => l.id === 'millhaven')?.questMarkers).toEqual(['Clear the Goblin Cave']);
    });
});
