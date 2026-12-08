import type { InitiativeParticipant } from '../components/combat/InitiativeLineup';

// Original, local SVG portrait fixtures: no network, campaign data, or generated assets required.
function portrait(kind: 'rogue' | 'dwarf' | 'mage' | 'cleric' | 'goblin' | 'wolf'): string {
    const palettes = {
        rogue: ['#283f3b', '#d59e79', '#4a2831', '#7c9d81'], dwarf: ['#443734', '#d9a27c', '#8f4d30', '#7e8b9d'],
        mage: ['#34354f', '#bca0a1', '#ddd6c8', '#7775aa'], cleric: ['#494330', '#8c5d46', '#2c2225', '#bd9e5c'],
        goblin: ['#3d4932', '#94a75c', '#364a2c', '#746047'], wolf: ['#3c414c', '#b4bcc2', '#566779', '#687687'],
    };
    const [bg, skin, hair, cloak] = palettes[kind];
    const face = kind === 'wolf'
        ? `<path fill="${skin}" d="m25 47-3-28 25 18h26l25-18-3 28 3 29-23 26H45L22 76Z"/><path fill="${hair}" d="m31 47 18 13-7 15-16-9m63-19L71 60l7 15 16-9"/><path fill="#e1e1d6" d="m44 79 16-12 16 12-16 18Z"/><path fill="#242b33" d="m52 77 8-3 8 3-8 8Z"/>`
        : `<path fill="${hair}" d="M27 69V44C27 5 93 5 93 44v41H27Z"/>${kind === 'goblin' || kind === 'mage' ? `<path fill="${skin}" d="m35 50-22-8 14 27 10 1m48-20 22-8-14 27-10 1"/>` : ''}<path fill="${skin}" d="M36 40q24-17 48 0v30q-2 23-24 26Q38 93 36 70Z"/><path fill="${hair}" d="M32 47q-2-30 28-27 30-3 28 32L74 35 53 44 44 36Z"/>${kind === 'dwarf' ? `<path fill="${hair}" d="m32 65 15 12 13-6 13 6 15-12-2 27-26 23-26-23Z"/><path stroke="#d79c59" stroke-width="4" d="m45 83 4 20m26-20-4 20"/>` : `<path stroke="#75493d" stroke-width="2" fill="none" d="M53 79q7 4 14 0"/>`}`;
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150"><rect width="120" height="150" fill="${bg}"/><circle cx="60" cy="55" r="48" fill="none" stroke="${cloak}" stroke-opacity=".3"/><path fill="${cloak}" d="M8 150v-26q6-27 40-30h24q34 3 40 30v26Z"/><path fill="#151b23" opacity=".4" d="m48 96 12 28 12-28 20 54H28Z"/>${face}<path stroke="#22272d" stroke-width="3" stroke-linecap="round" d="M43 60h8m18 0h8"/><path stroke="#f0d4a0" stroke-width="1.5" d="M46 60h2m24 0h2"/><path fill="none" stroke="${cloak}" stroke-width="2" d="M8 140h104"/>${kind === 'mage' ? '<path fill="#c7b7e7" d="m60 111 4 7-4 7-4-7Z"/><path fill="#ddd2f2" d="m60 24 3 5-3 5-3-5Z"/>' : kind === 'cleric' ? '<circle cx="60" cy="119" r="8" fill="#dfc786"/><path stroke="#766234" d="M60 113v12m-5-6h10"/>' : '<path fill="#c1ad82" d="m60 112 5 7-5 7-5-7Z"/>'}<path fill="none" stroke="#e9d9af" stroke-opacity=".12" d="M4 4h112v142H4Z"/></svg>`)}`;
}

type Sample = InitiativeParticipant & { natural: number };
export const DEMO_PARTICIPANTS: readonly Sample[] = [
    { characterId: 'vespera', name: 'Vespera', subtitle: 'Half-elf rogue', characterType: 'pc', playerId: 'preview-you', modifier: 3, natural: 16, portraitUrl: portrait('rogue') },
    { characterId: 'aldric', name: 'Aldric', subtitle: 'Dwarf fighter', characterType: 'pc', playerId: 'preview-aldric', modifier: 1, natural: 13, portraitUrl: portrait('dwarf') },
    { characterId: 'lyra', name: 'Lyra', subtitle: 'Elf wizard', characterType: 'pc', playerId: 'preview-lyra', modifier: 2, natural: 20, portraitUrl: portrait('mage') },
    { characterId: 'bramwell', name: 'Bramwell', subtitle: 'Human cleric · AI ally', characterType: 'ally', playerId: null, modifier: 0, natural: 9, portraitUrl: portrait('cleric') },
    { characterId: 'goblin', name: 'Goblin scout', subtitle: 'Enemy', characterType: 'npc', playerId: null, modifier: 2, natural: 12, portraitUrl: portrait('goblin') },
    { characterId: 'wolf', name: 'Dire wolf', subtitle: 'Enemy', characterType: 'npc', playerId: null, modifier: 2, natural: 5, portraitUrl: portrait('wolf') },
];

export const EXTRA_PARTICIPANTS: readonly Sample[] = [
    { ...DEMO_PARTICIPANTS[1], characterId: 'orin', playerId: 'preview-orin', name: 'Orin of the Northern Watch', portraitUrl: null, natural: 13 },
    { ...DEMO_PARTICIPANTS[2], characterId: 'sol', playerId: 'preview-sol', name: 'Sol', natural: 8 },
    { ...DEMO_PARTICIPANTS[3], characterId: 'mira', name: 'Mira', natural: 14 },
    { ...DEMO_PARTICIPANTS[4], characterId: 'goblin-2', name: 'Goblin archer', natural: 18 },
    { ...DEMO_PARTICIPANTS[5], characterId: 'wolf-2', name: 'Grey wolf', natural: 7 },
    { ...DEMO_PARTICIPANTS[4], characterId: 'goblin-3', name: 'Goblin captain', natural: 15 },
];

export function demoResult(entry: Sample) {
    return { name: entry.name, characterType: entry.characterType, roll: entry.natural, modifier: entry.modifier ?? 0, total: entry.natural + (entry.modifier ?? 0) };
}
