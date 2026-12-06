import { GameDB, emptyGameState } from '@agentic-dungeons/engine';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { campaignOpeningPrompts } from '../src/opening-prompts';
import { playerMessageForModel } from '../src/prompt';
import { SessionStore } from '../src/store';

let db: GameDB;
let store: SessionStore;
beforeEach(() => { db = new GameDB(':memory:'); store = new SessionStore(db.connection); });
afterEach(() => db.close());

function campaign(templateId?: string): string {
    const id = db.createCampaign({ name: 'Adventure' }).id;
    if (templateId) db.saveGameState(id, { ...emptyGameState(), templateId });
    return id;
}

function history(campaignId: string, prompts: string[], timestamp: number): string {
    const id = store.createSession(campaignId, 'Playthrough');
    store.saveMessages(id, prompts.map((text, i) => ({
        role: 'user', content: [{ type: 'text', text: playerMessageForModel('Aria', text, '<game-state>Private state</game-state>') }], timestamp: timestamp + i,
    })));
    return id;
}

it('ranks distinct opening prompts by playthrough count, then latest use, ignoring later dialogue', () => {
    const id = campaign();
    history(id, ['I look around.', 'Where is the inn?', 'A later request.'], 10);
    history(id, [' I LOOK   around! ', 'I look around?', 'Who needs help?', 'A later request.'], 20);
    history(id, ['I look around.', 'Where is the inn?', 'A later request.'], 30);
    history(id, ['Who needs help?', 'A new opening.', 'A later request.'], 40);
    expect(campaignOpeningPrompts(db, store, id)).toEqual(['I look around.', 'Who needs help?']);
    // Reading/reloading history must never increase usage counts.
    expect(campaignOpeningPrompts(db, new SessionStore(db.connection), id)).toEqual(['I look around.', 'Who needs help?']);
});

it('uses real player turns instead of AI companion messages when checkpoints exist', () => {
    const id = campaign();
    const sessionId = history(id, ['Hello, companion.', 'An AI companion reply.', 'Let us find the inn.'], 10);
    for (const [messageIndex, playerText] of [[0, 'Hello, companion.'], [2, 'Let us find the inn.']] as const) {
        store.saveCheckpoint({ sessionId, messageIndex, speaker: 'Aria', playerText,
            gameState: emptyGameState(), partySnapshot: [], summary: null, createdAt: 10 + messageIndex });
    }
    store.saveTableChat(sessionId, { id: 'ooc', playerId: 'player', speaker: 'Aria', text: 'Private table chat.', timestamp: 50, portraitUrl: null });
    expect(campaignOpeningPrompts(db, store, id)).toEqual(['Let us find the inn.', 'Hello, companion.']);
});

it('reuses saved playthroughs of the same template, excluding other templates and deleted campaigns', () => {
    const previous = campaign('cave');
    history(previous, ['I seek the village elder.', 'Where is the cave?'], 10);
    history(campaign('forest'), ['Unrelated adventure.'], 30);
    const deleted = campaign('cave');
    history(deleted, ['Deleted adventure.'], 40);
    db.deleteCampaign(deleted);
    const next = campaign('cave');
    store.openCampaignConversation(next, 'New run');
    expect(campaignOpeningPrompts(db, store, next)).toEqual(['Where is the cave?', 'I seek the village elder.']);
});

it('keeps custom campaigns separate even with matching names, and handles empty or single-prompt history', () => {
    const id = campaign();
    history(campaign(), ['Another custom adventure.'], 50);
    expect(campaignOpeningPrompts(db, store, id)).toEqual([]);
    const sessionId = history(id, ['', '   ', 'One opening.', 'ONE OPENING!'], 10);
    expect(campaignOpeningPrompts(db, store, id)).toEqual(['One opening.']);
    store.deleteSession(sessionId);
    expect(campaignOpeningPrompts(db, store, id)).toEqual([]);
});
