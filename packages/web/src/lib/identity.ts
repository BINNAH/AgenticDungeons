/**
 * Who this device is: a private clientId (kept in local storage, sent in
 * `hello`, so a reconnect keeps your seat and characters) and a display name.
 */
const CLIENT_KEY = 'agentic-dungeons.clientId';
const NAME_KEY = 'agentic-dungeons.playerName';

function safeGet(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
}

function safeSet(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* private mode: identity lasts this tab only */ }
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

export function getClientId(): string {
    return clientId!;
}

export function getPlayerName(): string | null {
    return safeGet(NAME_KEY);
}

export function setPlayerName(name: string): void {
    safeSet(NAME_KEY, name.trim().slice(0, 30));
}
