import type { ServerMessage } from './types';

/** Derived from the server protocol so the client cannot drift. */
export type TableChatMessage = Omit<Extract<ServerMessage, { type: 'table_chat' }>, 'type'>;
export type PlayerPresence = Omit<Extract<ServerMessage, { type: 'presence' }>, 'type'>;
export type PresenceState = PlayerPresence['state'];
