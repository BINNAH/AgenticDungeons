import { FIGHTING_STYLES } from './class-features';
import type { FightingStyle } from './types';

/**
 * The initial adventure's creation roster. Keep this module browser-safe so
 * the web picker and both hosts use the same choices without importing SQLite.
 * Existing characters and the underlying rules still support other classes.
 */
export const CHARACTER_CREATION_CLASSES = ['Fighter', 'Rogue', 'Wizard', 'Cleric', 'Barbarian'] as const;

export const CHARACTER_CREATION_NOTE = `For this first adventure, choose ${CHARACTER_CREATION_CLASSES.join(', ')}. Other classes aren't available yet.`;

/** Return the canonical class name, or undefined when it isn't offered yet. */
export function getCreationClass(value: unknown): typeof CHARACTER_CREATION_CLASSES[number] | undefined {
    if (typeof value !== 'string') return undefined;
    const name = value.trim().toLowerCase();
    return CHARACTER_CREATION_CLASSES.find(c => c.toLowerCase() === name);
}

export const FIGHTING_STYLE_IDS = FIGHTING_STYLES.map(s => s.id) as readonly FightingStyle[];

export const FIGHTING_STYLE_NOTE = `Choose a Fighting Style: ${FIGHTING_STYLE_IDS.join(', ')}.`;

/** Return the canonical FightingStyle id, or undefined when invalid. */
export function getFightingStyle(value: unknown): FightingStyle | undefined {
    if (typeof value !== 'string') return undefined;
    const norm = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
    return FIGHTING_STYLES.find(s => s.id === norm)?.id;
}
