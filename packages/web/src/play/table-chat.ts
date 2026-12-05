import type { ClientMessage } from '../lib/types';
import type { TableChatMessage } from '../lib/table-chat-types';
import type { Item } from './transcript';

export type ChatMode = 'dm' | 'table';

/** The prefix affects this draft only; the selected mode is unchanged. */
export function chatDraft(text: string, mode: ChatMode): Extract<ClientMessage, { type: 'say' | 'table_chat' }> {
    const trimmed = text.trim();
    const prefixed = /^\/\/(?:\s|$)/.test(trimmed);
    return { type: mode === 'table' || prefixed ? 'table_chat' : 'say', text: prefixed ? trimmed.slice(2).trim() : trimmed };
}

/** Merge for display only. Preserve game order and streaming segment identities. */
export function withTableChat(items: Item[], messages: TableChatMessage[]): Item[] {
    const result: Item[] = [];
    let next = 0;
    const chats: Item[] = messages.map(message => ({ ...message, kind: 'table_chat', key: `ooc-${message.id}` }));
    for (const item of items) {
        while (next < chats.length && chats[next].timestamp < item.timestamp) result.push(chats[next++]);
        result.push(item);
    }
    result.push(...chats.slice(next));
    return result;
}
