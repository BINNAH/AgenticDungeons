export interface ServerControl {
    instanceId: string;
    restartToken: string | null;
    unavailableReason: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`/api/server-control${path}`, {
        ...init, cache: 'no-store', signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error ?? `The server answered ${response.status}.`);
    }
    return response.json();
}

export const getServerControl = () => request<ServerControl>('');

/** Wait for a different process, not merely a successful response from the old one. */
export async function restartServer(token: string): Promise<void> {
    const previous = await request<{ instanceId: string }>('/restart', {
        method: 'POST', headers: { 'x-restart-token': token },
    });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 750));
        try {
            const current = await getServerControl();
            if (current.instanceId && current.instanceId !== previous.instanceId) return;
        } catch { /* Expected while the old process exits and the new one starts. */ }
    }
    throw new Error('The server has not come back yet. Check its terminal for startup errors, or run npm start. If you changed PORT or HOST, open the new address.');
}
