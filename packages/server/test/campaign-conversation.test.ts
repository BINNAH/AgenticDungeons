import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { SessionStore } from '../src/store';

it('adopts the latest legacy history once and keeps that choice after reloads and older transcript updates', () => {
    const db = new Database(':memory:');
    try {
        // The original schema has no campaign_conversation flag.
        db.exec(`CREATE TABLE conversations (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL, messages TEXT NOT NULL, campaign_id TEXT
        );
        INSERT INTO conversations VALUES ('older', 'First evening', 1, 2, '[]', 'campaign');
        INSERT INTO conversations VALUES ('latest', 'Second evening', 3, 4,
            '[{"role":"user","content":"We found the key.","timestamp":3}]', 'campaign');`);
        const store = new SessionStore(db);
        const opened = store.openCampaignConversation('campaign', 'New title', 'new-location');
        expect(opened.created).toBe(false);
        expect(opened.session).toMatchObject({ id: 'latest', title: 'Second evening', start_location: null });
        const messages = store.getSession('latest')!.messages;
        store.saveSummary('latest', { text: 'Found the key.', messagesCovered: 1, createdAt: 5 });
        store.saveMessages('older', [{ role: 'user', content: 'An older history update.', timestamp: 6 }]);

        const reloaded = new SessionStore(db);
        expect(reloaded.openCampaignConversation('campaign', 'Another title').session.id).toBe('latest');
        expect(reloaded.getSession('latest')!.messages).toEqual(messages);
        expect(reloaded.loadSummary('latest')?.text).toBe('Found the key.');
        expect(reloaded.listSessions('campaign')).toHaveLength(2);
        expect(reloaded.getSession('older')).not.toBeNull();
        expect(reloaded.openCampaignConversation('other-campaign', 'Separate adventure').created).toBe(true);
    } finally {
        db.close();
    }
});
