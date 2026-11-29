import { afterEach, describe, expect, it, vi } from 'vitest';
import { restartServer } from '../src/lib/server-control';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('restart reconnection', () => {
    it('waits through the old process and downtime until a new process responds', async () => {
        vi.useFakeTimers();
        const fetch = vi.fn()
            .mockResolvedValueOnce(json({ instanceId: 'old' }, 202))
            .mockResolvedValueOnce(json({ instanceId: 'old' }))
            .mockRejectedValueOnce(new TypeError('Connection refused'))
            .mockResolvedValueOnce(json({ instanceId: 'new' }));
        vi.stubGlobal('fetch', fetch);
        let done = false;
        const result = restartServer('token').then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(1500);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(750);
        await result;
        expect(done).toBe(true);
        expect(fetch.mock.calls[0][1].headers).toEqual({ 'x-restart-token': 'token' });
    });

    it('shows a refusal immediately without polling or retrying the POST', async () => {
        const fetch = vi.fn().mockResolvedValue(json({ error: 'Wait for the DM.' }, 409));
        vi.stubGlobal('fetch', fetch);
        await expect(restartServer('token')).rejects.toThrow('Wait for the DM.');
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('times out with recovery steps when the replacement fails to start', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce(json({ instanceId: 'old' }, 202))
            .mockRejectedValue(new TypeError('Connection refused')));
        const result = expect(restartServer('token')).rejects.toThrow('Check its terminal for startup errors');
        await vi.advanceTimersByTimeAsync(61_000);
        await result;
    });
});
