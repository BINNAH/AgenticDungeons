import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { GameDB, PartyMembershipError, readCharacter, startCampaignFromTemplate, unitAction } from '../src';
import { FIGHTER, WIZARD } from './helpers';

const databases: GameDB[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
function setup() {
    const db = new GameDB(':memory:');
    databases.push(db);
    return { db, campaignId: db.createCampaign({ name: 'New adventure' }).id };
}

describe('campaign membership and starting recovery', () => {
    it('fully recovers the starting party without changing progression, possessions, or the scene', () => {
        const { db } = setup();
        const campaignId = startCampaignFromTemplate(db, 'goblin_cave')!.id;
        const wizard = db.createCharacter({ ...WIZARD, level: 4 });
        db.setHpCurrent(wizard.id, 0);
        db.useSpellSlot(wizard.id, 1);
        db.useSpellSlot(wizard.id, 2);
        const inventory = wizard.inventory!;
        inventory.gold = 37;
        inventory.items.push({ index: 'potion-of-healing', name: 'Healing potion', type: 'item', quantity: 1 });
        db.updateCharacter(wizard.id, { inventory });
        const before = db.getCharacter(wizard.id)!;
        const scene = db.loadGameState(campaignId);
        db.saveGameState(campaignId, { ...scene,
            hitDiceUsed: { [wizard.id]: 4, someoneElse: 2 },
            featureUses: { [wizard.id]: { 'arcane-recovery': 1 }, someoneElse: { 'second-wind': 1 } },
            dyingPCs: { [wizard.id]: { successes: 0, failures: 2, stable: false } },
            raging: [wizard.id, 'someoneElse'],
        });

        db.addCharacterToCampaign(campaignId, wizard.id);
        const after = db.getCharacter(wizard.id)!;
        expect(after.hp_current).toBe(after.hp_max);
        expect(Object.values(after.spell_state!.slots).every(s => s.used === 0)).toBe(true);
        expect(after).toMatchObject({ level: before.level, xp: before.xp, inventory: before.inventory });
        expect(after.spell_state!.knownSpells).toEqual(before.spell_state!.knownSpells);
        expect(db.loadGameState(campaignId)).toMatchObject({ ...scene,
            hitDiceUsed: { someoneElse: 2 }, featureUses: { someoneElse: { 'second-wind': 1 } },
            dyingPCs: {}, raging: ['someoneElse'],
        });
        expect(db.loadGameState(campaignId).hitDiceUsed).not.toHaveProperty(wizard.id);
        expect(db.loadGameState(campaignId).featureUses).not.toHaveProperty(wizard.id);

        const fighter = db.createCharacter(FIGHTER);
        db.setHpCurrent(fighter.id, 1);
        db.addCharacterToCampaign(campaignId, fighter.id);
        expect(db.getHpCurrent(fighter.id)).toBe(fighter.hp_max);
    });

    it('does not recover again on repeated joins, leave/rejoin, or reopening the database', () => {
        const { db, campaignId } = setup();
        const wizard = db.createCharacter(WIZARD);
        db.addCharacterToCampaign(campaignId, wizard.id);
        db.setHpCurrent(wizard.id, 1);
        db.useSpellSlot(wizard.id, 1);
        db.addCharacterToCampaign(campaignId, wizard.id);
        db.removeCharacterFromCampaign(campaignId, wizard.id);
        const reopened = new GameDB(db.connection);
        reopened.addCharacterToCampaign(campaignId, wizard.id);
        expect(db.getHpCurrent(wizard.id)).toBe(1);
        expect(db.getSpellState(wizard.id)!.slots[1].used).toBe(1);
    });

    it('allows sheet inspection during setup and closes setup on the first gameplay action', async () => {
        const { db, campaignId } = setup();
        const fighter = db.createCharacter(FIGHTER);
        db.addCharacterToCampaign(campaignId, fighter.id);
        await readCharacter.execute({ db, campaignId }, { character_name: fighter.name });
        const wizard = db.createCharacter(WIZARD);
        db.setHpCurrent(wizard.id, 1);
        db.addCharacterToCampaign(campaignId, wizard.id);
        expect(db.getHpCurrent(wizard.id)).toBe(wizard.hp_max);
        await unitAction.execute({ db, campaignId }, { character_name: fighter.name, action_type: 'dodge' });
        const late = db.createCharacter({ ...WIZARD, name: 'Late arrival' });
        db.setHpCurrent(late.id, 1);
        db.useSpellSlot(late.id, 1);
        db.addCharacterToCampaign(campaignId, late.id);
        expect(db.getHpCurrent(late.id)).toBe(1);
        expect(db.getSpellState(late.id)!.slots[1].used).toBe(1);
        db.clearGameState(campaignId);
        const another = db.createCharacter({ ...FIGHTER, name: 'Another' });
        db.setHpCurrent(another.id, 1);
        db.addCharacterToCampaign(campaignId, another.id);
        expect(db.getHpCurrent(another.id)).toBe(1);
    });

    it('allows a character to belong to multiple campaigns and tracks recovery per campaign', () => {
        const { db, campaignId } = setup();
        const wizard = db.createCharacter(WIZARD);
        db.addCharacterToCampaign(campaignId, wizard.id);
        db.setHpCurrent(wizard.id, 1);
        db.useSpellSlot(wizard.id, 1);
        const other = db.createCampaign({ name: 'Next adventure' });
        db.addCharacterToCampaign(other.id, wizard.id);
        expect(db.getCampaignCharacters(campaignId).map(c => c.id)).toEqual([wizard.id]);
        expect(db.getCampaignCharacters(other.id).map(c => c.id)).toEqual([wizard.id]);
        expect(db.getCharacterCampaigns(wizard.id).map(c => c.id).sort()).toEqual([campaignId, other.id].sort());
        expect(db.getHpCurrent(wizard.id)).toBe(wizard.hp_max);
        expect(db.getSpellState(wizard.id)!.slots[1].used).toBe(0);

        db.removeCharacterFromCampaign(campaignId, wizard.id);
        expect(db.listCampaignsWithCharacters().find(c => c.id === campaignId)!.characters).toEqual([]);
        expect(db.getCharacterCampaigns(wizard.id).map(c => c.id)).toEqual([other.id]);
        db.deleteCampaign(other.id);
        expect(db.getCharacterCampaign(wizard.id)).toBeNull();
        db.setHpCurrent(wizard.id, 2);
        db.addCharacterToCampaign(campaignId, wizard.id);
        expect(db.getHpCurrent(wizard.id)).toBe(2); // original membership remembers recovery
    });

    it('refuses dead characters and invalid references without changing their resources', () => {
        const { db, campaignId } = setup();
        const wizard = db.createCharacter(WIZARD);
        db.useSpellSlot(wizard.id, 1);
        db.setHpCurrent(wizard.id, 0);
        db.markCharacterDead(wizard.id);
        expect(() => db.addCharacterToCampaign(campaignId, wizard.id)).toThrow(/has died/);
        expect(() => db.addCharacterToCampaign(campaignId, 'missing')).toThrow(PartyMembershipError);
        expect(() => db.addCharacterToCampaign('missing', wizard.id)).toThrow(PartyMembershipError);
        expect(db.getCharacter(wizard.id)?.died_at).not.toBeNull();
        expect(db.getHpCurrent(wizard.id)).toBe(0);
        expect(db.getSpellState(wizard.id)!.slots[1].used).toBe(1);
        expect(db.getCampaignCharacters(campaignId)).toEqual([]);
    });

    it('keeps a character in their party until combat finishes', () => {
        const { db, campaignId } = setup();
        const fighter = db.createCharacter(FIGHTER);
        db.addCharacterToCampaign(campaignId, fighter.id);
        db.saveGameState(campaignId, { enemies: [], combat: {
            active: true, round: 1, initiative: [{ id: fighter.id, name: fighter.name, type: 'pc', initiative: 10 }],
            currentTurn: 0, enemies: [], log: [],
        } });
        expect(() => db.removeCharacterFromCampaign(campaignId, fighter.id)).toThrow(/Finish the encounter/);
        expect(db.getCharacterCampaign(fighter.id)?.id).toBe(campaignId);
    });

    it('upgrades legacy v2/v3 databases by dropping single-campaign index and preserving history', () => {
        const raw = new Database(':memory:');
        try {
            raw.exec(`
                CREATE TABLE campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL, setting TEXT, dm_notes TEXT,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER, started_at INTEGER);
                CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL, race TEXT, class TEXT,
                    level INTEGER NOT NULL DEFAULT 1, backstory TEXT, stats TEXT, hp_max INTEGER, hp_current INTEGER,
                    ac INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
                CREATE TABLE campaign_characters (campaign_id TEXT NOT NULL, character_id TEXT NOT NULL,
                    is_active INTEGER NOT NULL DEFAULT 1, joined_at INTEGER NOT NULL, PRIMARY KEY (campaign_id, character_id));
                CREATE UNIQUE INDEX idx_character_active_campaign ON campaign_characters(character_id) WHERE is_active = 1;
                INSERT INTO campaigns VALUES ('old', 'Old adventure', NULL, NULL, 1, 1, NULL, 1),
                    ('new', 'Newer adventure', NULL, NULL, 2, 2, NULL, 2), ('deleted', 'Deleted', NULL, NULL, 3, 3, 4, 3);
                INSERT INTO characters VALUES ('hero', 'Hero', NULL, 'fighter', 1, NULL, NULL, 12, 1, 10, 1, 1, NULL);
                INSERT INTO campaign_characters VALUES ('old', 'hero', 0, 1), ('new', 'hero', 1, 2), ('deleted', 'hero', 0, 3);
                PRAGMA user_version = 3;
            `);
            const db = new GameDB(raw);
            expect(db.getCharacterCampaign('hero')?.id).toBe('new');
            expect(raw.prepare('SELECT * FROM campaign_characters').all()).toHaveLength(3);
            expect(db.getHpCurrent('hero')).toBe(1);
            // v4 migration dropped idx_character_active_campaign so hero can join 'old' too.
            db.addCharacterToCampaign('old', 'hero');
            expect(db.getCharacterCampaigns('hero').map(c => c.id).sort()).toEqual(['new', 'old']);
            expect(db.getHpCurrent('hero')).toBe(1); // existing membership and past setup: no healing
            const late = db.createCharacter(WIZARD);
            db.setHpCurrent(late.id, 1);
            db.addCharacterToCampaign('old', late.id);
            expect(db.getHpCurrent(late.id)).toBe(1); // old campaigns are past setup
            db.removeCharacterFromCampaign('new', 'hero');
            db.removeCharacterFromCampaign('old', 'hero');
            new GameDB(raw);
            expect(db.getCharacterCampaign('hero')).toBeNull();
        } finally { raw.close(); }
    });
});
