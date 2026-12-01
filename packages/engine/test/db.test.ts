import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { GameDB } from '../src';
import { addCharacter, FIGHTER, setup, WIZARD } from './helpers';

describe('GameDB characters', () => {
    it('derives HP, AC, equipment, and spells from class', () => {
        const { db, campaignId } = setup();
        const fighter = addCharacter(db, campaignId, FIGHTER);
        expect(fighter.hp_max).toBe(12);            // d10 + CON 2
        expect(fighter.hp_current).toBe(12);
        expect(fighter.ac).toBe(18);                // chain mail 16 + shield
        expect(fighter.inventory?.equipped.weapon).toBe('longsword');
        expect(fighter.spell_state).toBeNull();

        const wizard = addCharacter(db, campaignId, WIZARD);
        expect(wizard.hp_max).toBe(7);              // d6 + CON 1
        expect(wizard.ac).toBe(12);                 // unarmored 10 + DEX 2
        expect(wizard.spell_state?.slots[1]).toEqual({ max: 2, used: 0 });
        expect(wizard.spell_state?.cantrips).toContain('fire-bolt');
    });

    it('lists campaign members with membership flags', () => {
        const { db, campaignId } = setup();
        const c = addCharacter(db, campaignId, FIGHTER);
        db.setAutoCombat(campaignId, c.id, true);
        const [member] = db.getCampaignCharacters(campaignId);
        expect(member.name).toBe('Aria');
        expect(member.auto_combat).toBe(true);
        expect(member.is_active).toBe(true);
        expect(member.player).toBeNull();
        expect(member).not.toHaveProperty('deleted_at');
    });

    it('clears the former player when a character moves to another campaign', () => {
        const { db, campaignId } = setup();
        const c = addCharacter(db, campaignId, FIGHTER);
        const other = db.createCampaign({ name: 'Other' }).id;
        db.setCharacterPlayer(campaignId, c.id, 'Sam');
        expect(db.getCampaignCharacters(campaignId)[0].player).toBe('Sam');
        expect(db.listCampaignsWithCharacters().find(x => x.id === campaignId)?.characters[0].player).toBe('Sam');
        expect(db.getCharacter(c.id)).not.toHaveProperty('player');

        db.removeCharacterFromCampaign(campaignId, c.id);
        db.addCharacterToCampaign(other, c.id);
        expect(db.getCampaignCharacters(other)[0].player).toBeNull();
        expect(db.getCampaignCharacters(campaignId)).toEqual([]);
    });

    it('preserves player and auto_combat flags when re-adding an existing party member', () => {
        const { db, campaignId } = setup();
        const c = addCharacter(db, campaignId, FIGHTER);
        db.setCharacterPlayer(campaignId, c.id, 'Sam');
        db.setAutoCombat(campaignId, c.id, true);

        db.addCharacterToCampaign(campaignId, c.id);
        const [member] = db.getCampaignCharacters(campaignId);
        expect(member.player).toBe('Sam');
        expect(member.auto_combat).toBe(true);
    });

    it('persists, updates, and clears character gender', () => {
        const { db } = setup();
        const created = db.createCharacter({ name: 'Lyra', gender: 'Female', race: 'Elf', class: 'Wizard' });
        expect(created.gender).toBe('Female');
        expect(db.getCharacter(created.id)?.gender).toBe('Female');

        const updated = db.updateCharacter(created.id, { gender: 'Non-Binary' });
        expect(updated?.gender).toBe('Non-Binary');
        expect(db.getCharacter(created.id)?.gender).toBe('Non-Binary');

        const cleared = db.updateCharacter(created.id, { gender: null });
        expect(cleared?.gender).toBeNull();
        expect(db.getCharacter(created.id)?.gender).toBeNull();
    });

    it('persists and accumulates XP', () => {
        const { db, campaignId } = setup();
        const c = addCharacter(db, campaignId, FIGHTER);
        expect(c.xp).toBe(0);
        expect(db.addXp(c.id, 50)).toBe(50);
        expect(db.addXp(c.id, 75)).toBe(125);
        expect(db.getCharacter(c.id)?.xp).toBe(125);
    });

    it('clamps HP changes to [0, max]', () => {
        const { db, campaignId } = setup();
        const c = addCharacter(db, campaignId, FIGHTER);
        expect(db.modifyHp(c.id, -50)).toEqual({ hp: 0, hp_max: 12 });
        expect(db.modifyHp(c.id, 500)).toEqual({ hp: 12, hp_max: 12 });
    });

    it('tracks spell slot use and long-rest restore', () => {
        const { db, campaignId } = setup();
        const w = addCharacter(db, campaignId, WIZARD);
        expect(db.useSpellSlot(w.id, 1)).toBe(true);
        expect(db.useSpellSlot(w.id, 1)).toBe(true);
        expect(db.useSpellSlot(w.id, 1)).toBe(false);
        db.restoreSpellSlots(w.id);
        expect(db.getSpellState(w.id)?.slots[1].used).toBe(0);
    });

    it('defaults game state when none is saved', () => {
        const { db, campaignId } = setup();
        expect(db.getGameState(campaignId)).toBeNull();
        expect(db.loadGameState(campaignId)).toEqual({ combat: null, enemies: [] });
    });

    it('soft-deletes campaigns and characters', () => {
        const { db, campaignId } = setup();
        const c = addCharacter(db, campaignId, FIGHTER);
        expect(db.deleteCharacter(c.id)).toBe(true);
        expect(db.getCampaignCharacters(campaignId)).toHaveLength(0);
        expect(db.deleteCampaign(campaignId)).toBe(true);
        expect(db.getCampaign(campaignId)).toBeNull();
    });
});

describe('GameDB schema compatibility', () => {
    it('migrates the latest saved DM configuration once without changing campaign data', () => {
        const raw = new Database(':memory:');
        try {
            raw.exec(`
                CREATE TABLE campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL, setting TEXT, dm_notes TEXT,
                    dm_voice_id TEXT, game_state TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
            `);
            const insert = raw.prepare('INSERT INTO campaigns VALUES (?, ?, NULL, NULL, ?, ?, 1, ?, ?)');
            const legacyState = { combat: null, enemies: [], voiceProfiles: { __dm__: { speed: 1.2, style: '' }, brin: { speed: 0.9 } } };
            insert.run('older', 'Older', 'old-voice', JSON.stringify({ voiceProfiles: { __dm__: { speed: 1.5, style: 'Slow' } } }), 1, null);
            insert.run('saved', 'Saved', 'Ryan', JSON.stringify(legacyState), 2, null);
            insert.run('untuned', 'Untuned', null, null, 3, null);
            insert.run('deleted', 'Deleted', 'deleted-voice', null, 4, 5);

            const db = new GameDB(raw);
            expect(db.getDmVoiceSettings()).toEqual({ voice: 'Ryan', speed: 1.2, style: '' });
            expect(db.loadGameState('saved')).toEqual(legacyState);
            expect(db.getCampaignDmVoice('older')).toBe('old-voice');

            db.setDmVoiceSettings({});
            expect(new GameDB(raw).getDmVoiceSettings()).toEqual({ voice: null });
        } finally {
            raw.close();
        }
    });

    it('upgrades a database created with the original minimal schema', () => {
        const raw = new Database(':memory:');
        raw.exec(`
            CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT);
            CREATE TABLE campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL, setting TEXT, dm_notes TEXT,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
            CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL, race TEXT, class TEXT,
                level INTEGER NOT NULL DEFAULT 1, backstory TEXT, stats TEXT, hp_max INTEGER, ac INTEGER,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
            CREATE TABLE campaign_characters (campaign_id TEXT NOT NULL, character_id TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 1, joined_at INTEGER NOT NULL, PRIMARY KEY (campaign_id, character_id));
            INSERT INTO campaigns VALUES ('c1', 'Old Campaign', NULL, NULL, 1, 1, NULL);
            INSERT INTO characters VALUES ('p1', 'Old Hero', 'dwarf', 'cleric', 2, NULL, NULL, 15, 16, 1, 1, NULL);
            INSERT INTO campaign_characters VALUES ('c1', 'p1', 1, 1);
        `);

        const db = new GameDB(raw);
        expect(db.getCampaign('c1')?.name).toBe('Old Campaign');
        const [hero] = db.getCampaignCharacters('c1');
        expect(hero.name).toBe('Old Hero');
        expect(hero.auto_combat).toBe(false);
        expect(hero.player).toBeNull();
        expect(hero.xp).toBe(0);
        expect(db.isTtsEnabled('c1')).toBe(true);
        expect(db.getHpCurrent('p1')).toBe(15); // hp_current falls back to hp_max

        // The host's own tables in the shared file are untouched
        const convoCols = (raw.pragma('table_info(conversations)') as { name: string }[]).map(c => c.name);
        expect(convoCols).toEqual(['id', 'title']);

        // Wrapping a shared connection doesn't close it
        db.close();
        expect(raw.open).toBe(true);
        raw.close();
    });
});

describe('GameDB party order', () => {
    it('keeps join order when characters join in the same millisecond', () => {
        const { db, campaignId } = setup();
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
        try {
            for (const name of ['Cora', 'Aria', 'Bram', 'Dax']) addCharacter(db, campaignId, { ...FIGHTER, name });
        } finally {
            now.mockRestore();
        }
        const order = ['Cora', 'Aria', 'Bram', 'Dax'];
        expect(db.getCampaignCharacters(campaignId).map(c => c.name)).toEqual(order);
        expect(db.listCampaignsWithCharacters()[0].characters.map(c => c.name)).toEqual(order);
    });
});

describe('GameDB Unarmored Defense and spell recovery', () => {
    it('derives Unarmored Defense AC for Barbarians and upgrades legacy unarmored Barbarians on open', () => {
        const { db, campaignId } = setup();
        const barb = addCharacter(db, campaignId, {
            name: 'Poopman', race: 'Human', class: 'Barbarian', level: 1,
            stats: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
        });
        expect(barb.hp_max).toBe(14); // d12 + CON 2
        expect(barb.ac).toBe(13);     // 10 + DEX 1 + CON 2

        // Simulate a pre-migration database (user_version = 1) with old AC = 11 (10 + DEX)
        const raw = new Database(':memory:');
        raw.exec(`
            CREATE TABLE campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL, setting TEXT, dm_notes TEXT,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
            CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL, race TEXT, class TEXT,
                level INTEGER NOT NULL DEFAULT 1, backstory TEXT, stats TEXT, hp_max INTEGER, ac INTEGER,
                inventory TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
            CREATE TABLE campaign_characters (campaign_id TEXT NOT NULL, character_id TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 1, joined_at INTEGER NOT NULL, PRIMARY KEY (campaign_id, character_id));
            PRAGMA user_version = 1;
            INSERT INTO characters VALUES (
                'b1', 'Poopman', 'Human', 'Barbarian', 1, NULL,
                '{"str":15,"dex":13,"con":14,"int":8,"wis":12,"cha":10}',
                14, 11, '{"equipped":{"weapon":"greataxe"},"items":[],"gold":10}', 1, 1, NULL
            );
            INSERT INTO characters VALUES (
                'b2', 'CustomAc', 'Human', 'Barbarian', 1, NULL,
                '{"str":15,"dex":13,"con":14,"int":8,"wis":12,"cha":10}',
                14, 17, '{"equipped":{"weapon":"greataxe"},"items":[],"gold":10}', 1, 1, NULL
            );
        `);
        const upgraded = new GameDB(raw);
        expect(upgraded.getCharacter('b1')?.ac).toBe(13); // upgraded from 11
        expect(upgraded.getCharacter('b2')?.ac).toBe(17); // manual override preserved
        upgraded.close();
        raw.close();
    });

    it('recovers expended spell slots up to budget for Arcane Recovery', () => {
        const { db, campaignId } = setup();
        const w = addCharacter(db, campaignId, { ...WIZARD, level: 3 });
        db.useSpellSlot(w.id, 1);
        db.useSpellSlot(w.id, 2);
        expect(db.recoverSpellSlots(w.id, 2)).toEqual([2]);
        expect(db.getSpellState(w.id)?.slots[2].used).toBe(0);
        expect(db.getSpellState(w.id)?.slots[1].used).toBe(1);
    });
});

describe('GameDB NPC voices', () => {
    it('atomically saves NPC voice assignments without overwriting other game state', () => {
        const { db, campaignId } = setup();
        db.saveGameState(campaignId, { combat: null, enemies: [], templateId: 'goblin_cave', currentLocationId: 'millhaven' });
        db.setNpcVoice(campaignId, 'elder_maren', 'bf_alice');
        db.setNpcVoice(campaignId, 'brin_the_smith', 'bm_george');
        expect(db.loadGameState(campaignId)).toMatchObject({
            templateId: 'goblin_cave',
            currentLocationId: 'millhaven',
            npcVoices: { elder_maren: 'bf_alice', brin_the_smith: 'bm_george' },
        });
    });
});
