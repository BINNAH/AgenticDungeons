import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { InitiativePrompt } from '../src/lib/types';
import { CombatEvents } from '../src/components/combat/CombatEvents';
import { InitiativeBoard, partitionInitiative } from '../src/components/combat/InitiativeBoard';

const cast = {
    portrait: (name: string) => (name === 'Lyra' ? '/portraits/lyra.png' : null),
    side: (name: string) => (name.startsWith('Goblin') ? 'npc' as const : name === 'Seren' ? 'ally' as const : 'pc' as const),
    isMine: (name: string) => name === 'Lyra',
};

const basePrompt: InitiativePrompt = {
    id: 'init-1',
    toolCallId: 'start-1',
    opening: [{ type: 'combat_start', round: 1 }],
    entries: [
        { characterId: 'lyra', name: 'Lyra', modifier: 4, characterType: 'pc', playerId: 'alice', diceAppearance: { color: 'emerald', background: 'velvet' } },
        { characterId: 'bram', name: 'Bram', modifier: -1, characterType: 'pc', playerId: 'bob', diceAppearance: { color: 'copper', background: 'tavern' } },
        { characterId: 'seren', name: 'Seren', modifier: 1, characterType: 'ally', playerId: null, result: { name: 'Seren', characterType: 'ally', roll: 13, modifier: 1, total: 14 } },
        { characterId: 'goblin', name: 'Goblin Boss', modifier: 2, characterType: 'npc', playerId: null, result: { name: 'Goblin Boss', characterType: 'npc', roll: 12, modifier: 2, total: 14 } },
    ],
};

describe('InitiativeBoard', () => {
    it('sorts rolled entries highest-first with PC > ally > enemy tie-breaks and puts the local pending player first', () => {
        const prompt: InitiativePrompt = {
            ...basePrompt,
            entries: [
                basePrompt.entries[1], // Bram (other player, pending)
                basePrompt.entries[0], // Lyra (local player, pending)
                basePrompt.entries[3], // Goblin Boss (npc, 14)
                basePrompt.entries[2], // Seren (ally, 14)
                { characterId: 'vex', name: 'Vex', modifier: 3, characterType: 'pc', playerId: 'carol', result: { name: 'Vex', characterType: 'pc', roll: 11, modifier: 3, total: 14 } },
            ],
        };
        const { rolled, pending } = partitionInitiative(prompt.entries, new Set(), 'alice');
        expect(rolled.map(e => e.name)).toEqual(['Vex', 'Seren', 'Goblin Boss']);
        expect(pending.map(e => e.name)).toEqual(['Lyra', 'Bram']);
    });

    it('keeps a character in the pending rolling list while their 3D initiative die is still tumbling in the tray', () => {
        const entries: InitiativePrompt['entries'] = [
            { ...basePrompt.entries[0], result: { name: 'Lyra', characterType: 'pc', roll: 18, modifier: 4, total: 22 } },
            basePrompt.entries[2],
        ];
        const { rolled, pending } = partitionInitiative(entries, new Set(['lyra']), 'alice');
        expect(rolled.map(e => e.name)).toEqual(['Seren']);
        expect(pending.map(e => e.name)).toEqual(['Lyra']);

        const html = renderToStaticMarkup(createElement(InitiativeBoard, {
            initiative: { prompt: { ...basePrompt, entries }, playerId: 'alice', roll: vi.fn() },
            cast,
            rollingCharacterIds: new Set(['lyra']),
            trayOccupied: true,
        }));
        expect(html).toContain('Rolling…');
        expect(html).not.toContain('initiative 22');
    });

    it('renders both the desktop Turn Ribbon and mobile Speed Scale with portraits, ranks, and waiting bench', () => {
        const html = renderToStaticMarkup(createElement(InitiativeBoard, {
            initiative: { prompt: basePrompt, playerId: 'alice', roll: vi.fn() },
            cast,
            rollingCharacterIds: new Set<string>(),
            trayOccupied: true,
            trayHost: createElement('div', { className: 'battle-player-dice' }),
        }));
        // Desktop Turn Ribbon (#1)
        expect(html).toContain('initiative-ribbon-view');
        expect(html).toContain('Turn order forming');
        expect(html).toContain('initiative-waiting-bench');
        // Mobile Speed Scale (#3)
        expect(html).toContain('initiative-scale-view');
        expect(html).toContain('Initiative speed scale');
        expect(html).toContain('--scale-pct:');
        // Portraits and rolled / waiting names
        expect(html).toContain('/portraits/lyra.png');
        expect(html).toContain('Seren');
        expect(html).toContain('Goblin Boss');
        expect(html).toContain('Bram');
        expect(html).toContain('battle-player-dice');
        // Footer status stays hidden while the 3D dice tray occupies the lower slot
        expect(html).not.toContain('initiative-footer-slot');
    });

    it('shows the local player rank and remaining teammates once they have rolled, then celebrates the leader when all finish', () => {
        const lyraRolled: InitiativePrompt = {
            ...basePrompt,
            entries: [
                { ...basePrompt.entries[0], result: { name: 'Lyra', characterType: 'pc', roll: 16, modifier: 4, total: 20 } },
                basePrompt.entries[1],
                basePrompt.entries[2],
                basePrompt.entries[3],
            ],
        };
        const waitingHtml = renderToStaticMarkup(createElement(InitiativeBoard, {
            initiative: { prompt: lyraRolled, playerId: 'alice', roll: vi.fn() },
            cast,
            rollingCharacterIds: new Set<string>(),
            trayOccupied: false,
        }));
        expect(waitingHtml).toContain('You rolled 20');
        expect(waitingHtml).toContain('Currently #1');
        expect(waitingHtml).toContain('Waiting for <strong>Bram</strong> to roll…');

        const allRolled: InitiativePrompt = {
            ...lyraRolled,
            entries: lyraRolled.entries.map(e => e.characterId === 'bram'
                ? { ...e, result: { name: 'Bram', characterType: 'pc', roll: 8, modifier: -1, total: 7 } }
                : e),
        };
        const completeHtml = renderToStaticMarkup(createElement(InitiativeBoard, {
            initiative: { prompt: allRolled, playerId: 'alice', roll: vi.fn() },
            cast,
            rollingCharacterIds: new Set<string>(),
            trayOccupied: false,
        }));
        expect(completeHtml).toContain('Initiative set · Round 1');
        expect(completeHtml).toContain('Lyra acts first (20)!');
    });

    it('mounts inside CombatEvents during the initiative phase and provides an inline Roll button when no dice host is attached', () => {
        const html = renderToStaticMarkup(createElement(CombatEvents, {
            events: [],
            cast,
            animate: false,
            logOpen: false,
            onLogOpenChange: vi.fn(),
            initiative: { prompt: basePrompt, playerId: 'alice', roll: vi.fn() },
        }));
        expect(html).toContain('battle-stage is-initiative');
        expect(html).toContain('battle-initiative-stage');
        expect(html).toContain('initiative-ribbon-view');
        expect(html).toContain('initiative-scale-view');
        expect(html).toContain('Roll initiative · 2 still to roll');
        expect(html).toContain('aria-label="Roll initiative for Lyra"');
    });
});
