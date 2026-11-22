/**
 * App-wide state: server status, the connection, portrait progress, and
 * toasts. Portrait progress arrives over the WebSocket for every client, so
 * any screen showing a character can show it.
 */
import { create } from 'zustand';
import { api } from '../lib/api';
import { socket, type ConnectionState } from '../lib/socket';
import type { ServerStatus } from '../lib/types';

export interface Toast {
    id: number;
    text: string;
    tone: 'error' | 'info' | 'success';
}

interface AppState {
    status: ServerStatus | null;
    statusError: string | null;
    connection: ConnectionState;
    /** characterId → progress of a running portrait batch. */
    portraits: Record<string, { done: number; total: number; variant: string }>;
    /** Bumped when a character changes anywhere, so open screens can reload it. */
    characterVersion: Record<string, number>;
    toasts: Toast[];
    loadStatus(): Promise<void>;
    toast(text: string, tone?: Toast['tone']): void;
    dismissToast(id: number): void;
}

let toastId = 0;

export const useApp = create<AppState>((set, get) => {
    const bump = (id: string) => set(s => ({ characterVersion: { ...s.characterVersion, [id]: (s.characterVersion[id] ?? 0) + 1 } }));

    socket.onStateChange(() => set({ connection: socket.state }));
    socket.subscribe(msg => {
        switch (msg.type) {
            case 'portrait_progress':
                set(s => ({ portraits: { ...s.portraits, [msg.characterId]: { done: msg.done, total: msg.total, variant: msg.variant } } }));
                return;
            case 'portrait_done': {
                const { [msg.characterId]: _, ...rest } = get().portraits;
                set({ portraits: rest });
                bump(msg.characterId);
                if (msg.error) get().toast(`Portrait failed: ${msg.error}`, 'error');
                return;
            }
            case 'character_updated':
                bump(msg.character.id);
                return;
        }
    });

    return {
        status: null,
        statusError: null,
        connection: socket.state,
        portraits: {},
        characterVersion: {},
        toasts: [],

        async loadStatus() {
            try {
                set({ status: await api.status(), statusError: null });
            } catch (err) {
                set({ statusError: (err as Error).message });
            }
        },

        toast(text, tone = 'info') {
            const id = ++toastId;
            set(s => ({ toasts: [...s.toasts, { id, text, tone }] }));
            setTimeout(() => get().dismissToast(id), tone === 'error' ? 7000 : 3500);
        },

        dismissToast(id) {
            set(s => ({ toasts: s.toasts.filter(t => t.id !== id) }));
        },
    };
});

/** Run an async action and toast its error, if any. Returns undefined on failure. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
        return await fn();
    } catch (err) {
        useApp.getState().toast((err as Error).message, 'error');
        return undefined;
    }
}
