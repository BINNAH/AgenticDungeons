/**
 * Who this device is: a private clientId (kept in local storage, sent in
 * `hello`, so a reconnect keeps your seat) and the character you play, chosen
 * on the first screen. There's no player name: at the table you go by your
 * character's.
 */
const CLIENT_KEY = 'agentic-dungeons.clientId';
const CHARACTER_KEY = 'agentic-dungeons.characterId';

function safeGet(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
}

function safeSet(key: string, value: string | null): void {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch { /* private mode: identity lasts this tab only */ }
}

function randomId(): string {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    // crypto.randomUUID needs a secure context; phones on plain-HTTP LAN addresses don't have one.
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

let clientId = safeGet(CLIENT_KEY);
if (!clientId) {
    clientId = randomId();
    safeSet(CLIENT_KEY, clientId);
}

let characterId = safeGet(CHARACTER_KEY);

export function getClientId(): string {
    return clientId!;
}

/** The character this device plays, or null before one is chosen. */
export function getCharacterId(): string | null {
    return characterId;
}

export function setCharacterId(id: string | null): void {
    characterId = id;
    safeSet(CHARACTER_KEY, id);
}
