import { describe, expect, it } from 'vitest';
import { findEntityPortrait } from '../src/play/cast';

describe('findEntityPortrait', () => {
    const portraits = {
        'elder maren': '/api/campaign-assets/goblin_cave/goblin-cave/elder-maren.webp',
        'goblin lookout': '/api/campaign-assets/goblin_cave/goblin-cave/goblin-lookout.webp',
        goblin: '/api/campaign-assets/goblin_cave/goblin-cave/goblin.webp',
        wolf: '/api/campaign-assets/goblin_cave/goblin-cave/wolf.webp',
    };

    it('matches exact names, numbered mobs, and srd_index fallbacks', () => {
        expect(findEntityPortrait('Elder Maren', portraits)).toBe(portraits['elder maren']);
        expect(findEntityPortrait('Goblin Lookout', portraits)).toBe(portraits['goblin lookout']);
        expect(findEntityPortrait('Goblin 2', portraits)).toBe(portraits.goblin);
        expect(findEntityPortrait('Wolf 1', portraits)).toBe(portraits.wolf);
        expect(findEntityPortrait('Dire Scout', portraits, 'goblin')).toBe(portraits.goblin);
        expect(findEntityPortrait('Unknown Ghost', portraits)).toBeNull();
    });
});
