import type { ReactNode } from 'react';
import type { ItemIconKind } from '../lib/item-icons';

// Original, lightweight item glyphs on the same 24px grid as the UI icons.
const ART: Record<ItemIconKind, ReactNode> = {
    coins: <><ellipse cx="9" cy="8" rx="6" ry="3" /><path d="M3 8v4c0 1.7 2.7 3 6 3M3 12v4c0 1.7 2.7 3 6 3" /><circle cx="16" cy="15" r="6" fill="var(--color-surface)" /><path d="m16 12 2 3-2 3-2-3z" fill="currentColor" fillOpacity=".25" /></>,
    dagger: <><path d="m19 3-2 9-5 3-3-3 3-5z" fill="currentColor" fillOpacity=".2" /><path d="m19 3-8 10M7 10l7 7M10 14l-5 5M3 18l3 3" /><path d="m7 16 2 2" stroke="#d9ad7c" /></>,
    sword: <><path d="m20 2-1 6-10 10-3-3L16 3z" fill="currentColor" fillOpacity=".2" /><path d="M18 4 8 16M4 13l7 7M6 18l-3 3M2 20l2 2" /></>,
    axe: <><path d="m6 21 10-18M12 5c-3-1-6 1-7 4l6 3M16 5c3 0 6 2 6 5l-7 2" fill="currentColor" fillOpacity=".2" /><path d="m5 20 3 2" /></>,
    hammer: <><path d="m5 21 10-14M10 4l3-3 9 6-3 4z" fill="currentColor" fillOpacity=".2" /><path d="m4 20 3 2M17 4l-3 4" /></>,
    bow: <><path d="M5 3c17 0 17 18 0 18l5-9z" /><path d="M2 12h20m-3-3 3 3-3 3M3 10l2 2-2 2" /></>,
    arrow: <><path d="M4 20 20 4m-6 0h6v6M3 15l6 6M3 19l2 2" /><path d="m14 4 6 6" /></>,
    staff: <><path d="m6 22 6-13M12 9c-7-3-3-10 2-7 4 3 0 7-2 4" /><path d="m8 16 3 1m-4 1 3 1" /></>,
    spear: <><path d="m3 21 13-13M15 10l-1-5 7-3-2 7z" fill="currentColor" fillOpacity=".2" /><path d="m11 11 3 3" /></>,
    shield: <><path d="m12 2 8 3v7c0 5-8 10-8 10S4 17 4 12V5z" fill="currentColor" fillOpacity=".12" /><path d="M12 6v12M8 10h8" /></>,
    armor: <><path d="M8 3 3 6l2 5 3-1-1 11h10l-1-11 3 1 2-5-5-3c0 4-8 4-8 0z" fill="currentColor" fillOpacity=".15" /><path d="M9 11h6M9 15h6M12 7v12" /></>,
    potion: <><path d="M9 3h6v4l4 7a5 5 0 0 1-4 7H9a5 5 0 0 1-4-7l4-7z" /><path d="M6 14h12l1 3-2 3H7l-2-3z" fill="currentColor" fillOpacity=".4" stroke="none" /><path d="M8 3h8M9 7h6M8 15v2" /><circle cx="14" cy="11" r=".7" fill="currentColor" stroke="none" /></>,
    scroll: <><path d="M7 4h11a3 3 0 0 1 3 3v2h-5M7 4a3 3 0 0 0-3 3v10a3 3 0 0 0 6 0v-1h10v2a3 3 0 0 1-3 3H7M17 4v12M8 9h5M8 12h4" /></>,
    book: <><path d="M5 3h14v18H6a3 3 0 0 1 0-6h13M5 3v12" /><path d="m12 6 2 3-2 3-2-3zM6 18h10" /></>,
    key: <><circle cx="8" cy="8" r="5" fill="currentColor" fillOpacity=".15" /><circle cx="7" cy="7" r="1" /><path d="m12 12 9 9m-6-6 3-3m0 6 3-3" /></>,
    gem: <><path d="m7 3-5 7 10 12 10-12-5-7z" fill="currentColor" fillOpacity=".2" /><path d="M2 10h20M7 3l5 19 5-19M7 3l5 7 5-7" /></>,
    ring: <><circle cx="12" cy="15" r="7" /><path d="m8 2-2 3 6 6 6-6-2-3z" fill="var(--color-surface)" /><path d="M6 5h12M10 2l2 9 2-9" /></>,
    torch: <><path d="M9 13 10 22h4l1-9M8 13h8M12 2c1 4 6 5 4 9H8C5 7 10 6 12 2z" fill="currentColor" fillOpacity=".2" /><path d="M10 17h4" /></>,
    rope: <><ellipse cx="11" cy="10" rx="7" ry="8" /><ellipse cx="11" cy="10" rx="4" ry="5" /><path d="M6 15c1 5 7 2 9 5s5 1 5-2M8 9l7 3M7 12l7 3" /></>,
    loot: <><path d="m8 3 2 5h4l2-5zM9 8C5 11 3 14 3 17c0 3 3 5 9 5s9-2 9-5c0-3-2-6-6-9z" fill="currentColor" fillOpacity=".12" /><path d="M8 8h8M9 15h6M12 12v6" /></>,
};

const COLORS: Partial<Record<ItemIconKind, string>> = {
    coins: '#e7be68', potion: '#e4a0b5', gem: '#91cdbb', scroll: '#dfc08e', book: '#c6afe6',
    key: '#e7be68', ring: '#e7be68', torch: '#edb379', rope: '#d3b28a', loot: '#d9ad7c',
};

export function ItemIcon({ kind, size = 36 }: { kind: ItemIconKind; size?: number }) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        style={{ color: COLORS[kind] ?? '#bdccd9' }}>
        {ART[kind]}
    </svg>;
}
