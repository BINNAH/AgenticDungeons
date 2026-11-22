/**
 * SRD reference data (weapons, armor, spells) for sheet tooltips. Loaded
 * once, on first use.
 */
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { SrdArmor, SrdSpell, SrdWeapon } from '../lib/types';

export interface SrdMaps {
    weapons: Map<string, SrdWeapon>;
    armor: Map<string, SrdArmor>;
    spells: Map<string, SrdSpell>;
}

let cache: SrdMaps | null = null;
let loading: Promise<SrdMaps> | null = null;

function load(): Promise<SrdMaps> {
    loading ??= api.srd().then(d => {
        cache = {
            weapons: new Map(d.weapons.map(w => [w.index, w])),
            armor: new Map(d.armor.map(a => [a.index, a])),
            spells: new Map(d.spells.map(s => [s.index, s])),
        };
        return cache;
    }).catch(err => {
        loading = null;
        throw err;
    });
    return loading;
}

export function useSrd(): SrdMaps | null {
    const [srd, setSrd] = useState(cache);
    useEffect(() => {
        if (!srd) load().then(setSrd).catch(() => {});
    }, [srd]);
    return srd;
}

/** "fire-bolt" → "Fire Bolt" (or the SRD name when known). */
export function spellName(index: string, srd: SrdMaps | null): string {
    return srd?.spells.get(index)?.name ?? index.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}
