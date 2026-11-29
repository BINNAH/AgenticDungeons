import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerControl, isLocalControlRequest } from '../src/server-control';

let server: Server | undefined;
type Control = { instanceId: string; restartToken: string; unavailableReason: string };
afterEach(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
});

async function serve(restart?: () => void, busy = () => false) {
    const app = express();
    app.use('/api/server-control', createServerControl({ restart, busy }));
    server = createServer(app);
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    return `http://127.0.0.1:${address.port}/api/server-control`;
}

describe('local server controls', () => {
    it('only accepts loopback sockets, local hosts and local origins', () => {
        const req = { socket: { remoteAddress: '127.0.0.1' } as Socket, headers: { host: 'localhost:3500' } };
        expect(isLocalControlRequest(req)).toBe(true);
        expect(isLocalControlRequest({ ...req, socket: { remoteAddress: '192.168.1.5' } as Socket })).toBe(false);
        for (const host of ['attacker.example:3500', 'localhost.attacker.example', '192.168.1.10:3500']) {
            expect(isLocalControlRequest({ ...req, headers: { host } })).toBe(false);
        }
        for (const origin of ['https://attacker.example', 'null', 'file:///tmp/index.html']) {
            expect(isLocalControlRequest({ ...req, headers: { ...req.headers, origin } })).toBe(false);
        }
        expect(isLocalControlRequest({ ...req, headers: { host: '[::1]:3500', origin: 'http://[::1]:5173' } })).toBe(true);
        expect(isLocalControlRequest({ ...req, headers: { ...req.headers, 'sec-fetch-site': 'cross-site' } })).toBe(false);
    });

    it('requires a fresh token, rejects cross-origin calls and duplicate restarts', async () => {
        const restart = vi.fn();
        const url = await serve(restart);
        const response = await fetch(url);
        expect(response.headers.get('cache-control')).toBe('no-store');
        const control = await response.json() as Control;
        for (const token of ['', 'wrong-token']) {
            expect((await fetch(`${url}/restart`, { method: 'POST', headers: { 'x-restart-token': token } })).status).toBe(403);
        }
        expect((await fetch(url, { headers: { Origin: 'https://attacker.example' } })).status).toBe(403);
        const headers = { 'x-restart-token': control.restartToken };
        expect((await fetch(`${url}/restart`, { method: 'POST', headers: { ...headers, Origin: 'https://attacker.example' } })).status).toBe(403);
        expect(restart).not.toHaveBeenCalled();
        const accepted = await fetch(`${url}/restart`, { method: 'POST', headers });
        expect(accepted.status).toBe(202);
        expect(await accepted.json()).toEqual({ instanceId: control.instanceId });
        expect(restart).toHaveBeenCalledTimes(1);
        expect((await fetch(`${url}/restart`, { method: 'POST', headers })).status).toBe(409);
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('leaves active turns running and permits a restart when they finish', async () => {
        let busy = true;
        const restart = vi.fn();
        const url = await serve(restart, () => busy);
        const control = await (await fetch(url)).json() as Control;
        const init = { method: 'POST', headers: { 'x-restart-token': control.restartToken } };
        const refused = await fetch(`${url}/restart`, init);
        expect(refused.status).toBe(409);
        expect((await refused.json() as { error: string }).error).toContain('DM is still taking a turn');
        expect(restart).not.toHaveBeenCalled();
        busy = false;
        expect((await fetch(`${url}/restart`, init)).status).toBe(202);
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('explains how to enable restarts for an unsupervised server', async () => {
        const url = await serve();
        const control = await (await fetch(url)).json() as Control;
        expect(control.restartToken).toBeNull();
        expect(control.unavailableReason).toContain('npm start');
    });
});
