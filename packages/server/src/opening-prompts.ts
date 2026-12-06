import type { GameDB } from '@agentic-dungeons/engine';
import { toTranscript } from './prompt';
import type { SessionStore } from './store';

const promptKey = (text: string) => text.trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').toLowerCase();

/** The first two distinct human prompts per playthrough, ranked by usage then recency. */
export function campaignOpeningPrompts(db: GameDB, store: SessionStore, campaignId: string): string[] {
    const templateId = db.loadGameState(campaignId).templateId;
    const campaignIds = templateId
        ? db.listCampaigns().filter(c => c.id === campaignId || db.loadGameState(c.id).templateId === templateId).map(c => c.id)
        : [campaignId];
    const ranked = new Map<string, { text: string; count: number; lastUsed: number }>();
    for (const id of campaignIds) {
        for (const session of store.listSessions(id)) {
            // Checkpoints belong to human turns; ally replies also use role=user in model history.
            const checkpoints = store.listCheckpoints(session.id);
            const prompts = checkpoints.length
                ? checkpoints.map(c => ({ text: c.playerText, timestamp: c.createdAt }))
                : toTranscript(store.getSession(session.id)?.messages ?? [])
                    .filter(entry => entry.kind === 'player'); // Legacy history predating checkpoints.
            const seen = new Set<string>();
            for (const prompt of prompts) {
                const text = prompt.text.trim();
                const key = promptKey(text);
                if (!key || seen.has(key)) continue;
                seen.add(key);
                const lastUsed = prompt.timestamp || session.created_at;
                const previous = ranked.get(key);
                ranked.set(key, {
                    text: previous && previous.lastUsed > lastUsed ? previous.text : text,
                    count: (previous?.count ?? 0) + 1,
                    lastUsed: Math.max(previous?.lastUsed ?? 0, lastUsed),
                });
                if (seen.size === 2) break;
            }
        }
    }
    return [...ranked.values()]
        .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed || a.text.localeCompare(b.text))
        .slice(0, 2).map(prompt => prompt.text);
}
