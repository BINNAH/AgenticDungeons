/**
 * The initial adventure's creation roster. Keep this module browser-safe so
 * the web picker and both hosts use the same choices without importing SQLite.
 * Existing characters and the underlying rules still support other classes.
 */
export const CHARACTER_CREATION_CLASSES = ['Fighter', 'Rogue', 'Wizard', 'Cleric'] as const;

export const CHARACTER_CREATION_NOTE = `For this first adventure, choose ${CHARACTER_CREATION_CLASSES.join(', ')}. Other classes aren't available yet.`;

/** Return the canonical class name, or undefined when it isn't offered yet. */
export function getCreationClass(value: unknown): typeof CHARACTER_CREATION_CLASSES[number] | undefined {
    if (typeof value !== 'string') return undefined;
    const name = value.trim().toLowerCase();
    return CHARACTER_CREATION_CLASSES.find(c => c.toLowerCase() === name);
}
