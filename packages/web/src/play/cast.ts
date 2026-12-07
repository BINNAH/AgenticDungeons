/**
 * Who's who at the table, for combat cards and chat lines: portraits by
 * name, which side a name is on, and which characters are this player's.
 */
import { useMemo } from 'react';
import type { CombatCast } from '../components/combat/CombatEvents';
import type { CampaignPortrait } from '../lib/types';
import { myCharacterIds, usePlay } from '../store/play';
import { speakerPortrait } from './portrait-expressions';

const EMPTY_PROFILES: readonly CampaignPortrait[] = [];

const STOP_WORDS = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'at', 'by', 'to']);

function distinctiveWords(name: string): string[] {
    return name
        .toLowerCase()
        .split(/[^a-z0-9']+/)
        .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

/** Look up an NPC or monster portrait by exact name, unnumbered base name ("Goblin 2" -> "goblin"), srd_index, or unambiguous short name ("Brin" -> "brin the smith"). */
export function findEntityPortrait(name: string, portraits: Record<string, string>, srdIndex?: string): string | null {
    const key = name.trim().toLowerCase();
    if (!key) return null;
    if (portraits[key]) return portraits[key];
    const base = key.replace(/\s+\d+$/, '');
    if (base !== key && portraits[base]) return portraits[base];
    const srd = srdIndex?.trim().toLowerCase();
    if (srd && portraits[srd]) return portraits[srd];
    const qWords = distinctiveWords(base);
    if (qWords.length > 0) {
        const urls = new Set<string>();
        for (const [entryKey, url] of Object.entries(portraits)) {
            const words = new Set(distinctiveWords(entryKey));
            if (qWords.every(w => words.has(w))) urls.add(url);
        }
        if (urls.size === 1) return [...urls][0];
    }
    return null;
}

export function useCast(): CombatCast {
    const party = usePlay(s => s.party);
    const players = usePlay(s => s.players);
    const portraits = usePlay(s => s.portraits);
    const campaignPortraits = usePlay(s => s.campaignPortraits ?? EMPTY_PROFILES);
    const enemies = usePlay(s => s.gameState?.enemies);
    const combatEnemies = usePlay(s => s.gameState?.combat?.enemies);
    const mine = myCharacterIds(players).join(',');
    // Only identity matters here, not HP, so HP updates don't rebuild combat cards mid-animation.
    const signature = party.map(c => `${c.id}|${c.name}|${c.portraitUrl}|${c.auto_combat}`).join(';');
    const enemySrdSig = [...(enemies ?? []), ...(combatEnemies ?? [])].map(e => `${e.name}|${e.srd_index ?? ''}`).join(';');
    const campaignPortraitSig = campaignPortraits
        .map(p => `${p.subject}|${p.name}|${p.enabled}|${p.portraits.find(v => v.key === 'main')?.url ?? ''}`)
        .join(';');

    return useMemo(() => {
        const byName = new Map(party.map(c => [c.name.toLowerCase(), c]));
        const enemySrd = new Map<string, string>();
        for (const e of [...(enemies ?? []), ...(combatEnemies ?? [])]) {
            if (e.srd_index) enemySrd.set(e.name.toLowerCase(), e.srd_index);
        }
        const myIds = new Set(mine.split(',').filter(Boolean));
        return {
            portrait: name => {
                const key = name.toLowerCase();
                const pc = byName.get(key);
                if (pc) return pc.portraitUrl ?? null;
                const custom = speakerPortrait(name, campaignPortraits);
                const customMain = custom?.enabled ? custom.portraits.find(p => p.key === 'main')?.url : null;
                if (customMain) return customMain;
                return findEntityPortrait(name, portraits, enemySrd.get(key));
            },
            side: name => {
                const c = byName.get(name.toLowerCase());
                return c ? (c.auto_combat ? 'ally' : 'pc') : 'npc';
            },
            isMine: name => {
                const c = byName.get(name.toLowerCase());
                return !!c && myIds.has(c.id);
            },
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature, mine, portraits, enemySrdSig, campaignPortraitSig]);
}
