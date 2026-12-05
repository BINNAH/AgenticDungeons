import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    if (typeof globalThis.window === 'undefined') {
        Object.assign(globalThis, {
            window: {
                addEventListener: () => {},
                removeEventListener: () => {},
                location: { pathname: '/', search: '', protocol: 'http:', host: 'localhost:3500' },
                history: { pushState: () => {}, replaceState: () => {} },
            },
        });
    }
});

import { CampaignAllySettings } from '../src/components/CampaignManagement';
import { applyBattleEvents, battleBeats, battleTiming, emptyBattle, eventText, prepareBattle } from '../src/components/combat/battle';
import { combatLogRows } from '../src/components/combat/combat-log';
import type { CampaignDetail, CombatEvent } from '../src/lib/types';

describe('ally_speech in battlefield and combat log', () => {
    const events: CombatEvent[] = [
        { type: 'ally_speech', characterId: 'c-mira', name: 'Mira', text: 'I cast Magic Missile at Wolf 1!', tone: 'eager' },
        { type: 'text', content: 'Mira says: "I cast Magic Missile at Wolf 1!"' },
        { type: 'damage', attacker: 'Mira', target: 'Wolf 1', spell: 'Magic Missile', amount: 11, formula: '3x(1d4+1)', hp: 0, hp_max: 11, killed: true },
        { type: 'text', content: 'Mira casts Magic Missile! 3 darts strike Wolf 1 for 11 force damage. Wolf 1 HP: 0/11. Wolf 1 is slain!' },
    ];

    it('plays ally_speech as its own beat before the ally damage beat', () => {
        const beats = battleBeats(events);
        expect(beats).toHaveLength(2);
        expect(beats[0].event.type).toBe('ally_speech');
        expect(beats[0].roll).toBeUndefined();
        expect(beats[0].motion).toBeUndefined();
        expect(battleTiming(beats[0], false).recovery).toBeGreaterThan(0);
        expect(beats[1].event.type).toBe('damage');
    });

    it('tracks the speaking ally turn and prepares the ally fighter', () => {
        const baseline = prepareBattle(emptyBattle(), events, () => 'npc');
        expect(baseline.fighters.find(f => f.name === 'Mira')?.side).toBe('ally');
        const afterSpeech = applyBattleEvents(baseline, [events[0]]);
        expect(afterSpeech.turn).toBe('Mira');
        expect(eventText(events[0])).toBe('Mira: "I cast Magic Missile at Wolf 1!"');
    });

    it('formats ally_speech in the combat log without duplicating the companion text line', () => {
        const rows = combatLogRows(events);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
            kind: 'note',
            actor: 'Mira',
            action: 'says "I cast Magic Missile at Wolf 1!"',
        });
        expect(rows[1]).toMatchObject({
            kind: 'action',
            actor: 'Mira',
            target: 'Wolf 1',
        });
    });
});

describe('CampaignAllySettings chattiness selector', () => {
    const baseDetail: CampaignDetail = {
        campaign: { id: 'camp-1', name: 'Test', setting: null, dm_notes: null, created_at: 1, updated_at: 1 },
        characters: [],
        sessions: [],
        conversation: null,
        gameState: { combat: null, enemies: [], allyChattiness: 'lively' },
        scene: null,
        tts: { enabled: true, dmVoice: null },
    };

    it.each([undefined, 'addressed', 'balanced', 'lively'] as const)('shows direct replies for %s without offering automatic DM reactions', chattiness => {
        const html = renderToStaticMarkup(createElement(CampaignAllySettings, {
            detail: { ...baseDetail, gameState: { ...baseDetail.gameState, allyChattiness: chattiness } },
            onChange: () => {},
        }));
        expect(html).toContain('AI ally chattiness');
        expect(html).toContain('Off');
        expect(html).toContain('Combat only');
        expect(html).toContain('When addressed');
        expect(html).toContain('<option value="addressed" selected="">When addressed</option>');
        expect(html).not.toContain('Balanced');
        expect(html).not.toContain('Lively');
        expect(html).toContain('reply when you talk to them directly');
    });
});
