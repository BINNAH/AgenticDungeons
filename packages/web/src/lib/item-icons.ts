export type ItemIconKind = 'coins' | 'dagger' | 'sword' | 'axe' | 'hammer' | 'bow' | 'arrow'
    | 'staff' | 'spear' | 'shield' | 'armor' | 'potion' | 'scroll' | 'book' | 'key'
    | 'gem' | 'ring' | 'torch' | 'rope' | 'loot';

// Match the confirmed item name, not its flavor text (a chest of coins may mention a potion).
const ITEM_ICONS: [RegExp, ItemIconKind][] = [
    [/\b(potions?|elixirs?|antitoxin|vials?|flasks?)\b/i, 'potion'],
    [/\bscrolls?\b/i, 'scroll'],
    [/\b(books?|spellbooks?|tomes?)\b/i, 'book'],
    [/\b(daggers?|knives|knife)\b/i, 'dagger'],
    [/\b(shortswords?|longswords?|greatswords?|swords?|scimitars?|rapiers?)\b/i, 'sword'],
    [/\b(handaxes?|battleaxes?|greataxes?|axes?|hatchets?)\b/i, 'axe'],
    [/\b(warhammers?|hammers?|maces?|mauls?|clubs?|greatclubs?|flails?)\b/i, 'hammer'],
    [/\b(shortbows?|longbows?|crossbows?|bows?)\b/i, 'bow'],
    [/\b(arrows?|bolts?|darts?)\b/i, 'arrow'],
    [/\b(quarterstaff|staff|staves|wands?)\b/i, 'staff'],
    [/\b(spears?|javelins?|pikes?|halberds?|glaives?|tridents?)\b/i, 'spear'],
    [/\bshields?\b/i, 'shield'],
    [/\b(armor|armour|mail|leather|breastplate|plate|padded|splint|hide)\b/i, 'armor'],
    [/\bkeys?\b/i, 'key'],
    [/\b(gems?|gemstones?|rub(?:y|ies)|emeralds?|sapphires?|diamonds?|crystals?)\b/i, 'gem'],
    [/\brings?\b/i, 'ring'],
    [/\b(torches|torch|lanterns?)\b/i, 'torch'],
    [/\bropes?\b/i, 'rope'],
    [/^(?:\+?\d+(?:\.\d+)?\s*(?:gp|sp|cp|ep|pp)|gold|coins?)$/i, 'coins'],
];

/** Unknown/custom gear gets a satchel, without needing an image service or item catalog. */
export function itemIconKind(name: string): ItemIconKind {
    const item = name.replace(/^\+\d+(?:\.\d+)?\s*gp,\s*/i, '').replace(/-/g, ' ').trim();
    return ITEM_ICONS.find(([pattern]) => pattern.test(item))?.[1] ?? 'loot';
}
