const defaults = [
    "Let's begin our adventure!",
    'I look around and take in my surroundings.',
    'What do I know about this place?',
    'Is there anyone nearby I can talk to?',
];

/** Reserve up to two buttons for remembered prompts, then fill with distinct defaults. */
export function sessionOpeners(remembered: readonly string[] = []): string[] {
    const seen = new Set<string>();
    const openers: string[] = [];
    for (const text of [...remembered.slice(0, 2), ...defaults]) {
        const key = text.trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        openers.push(text);
        if (openers.length === 4) break;
    }
    return openers;
}
