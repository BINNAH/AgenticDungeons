import { createServer, request, type Server } from 'node:http';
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
    it('preserves localhost controls and the local development proxy', () => {
        const req = { protocol: 'http', socket: { remoteAddress: '127.0.0.1' } as Socket, headers: { host: 'localhost:3500' } };
        expect(isLocalControlRequest(req)).toBe(true);
        expect(isLocalControlRequest({ ...req, socket: { remoteAddress: '192.168.1.5' } as Socket })).toBe(false);
        for (const host of ['attacker.example:3500', 'localhost.attacker.example', '203.0.113.10:3500']) {
            expect(isLocalControlRequest({ ...req, headers: { host } })).toBe(false);
        }
        for (const origin of ['https://attacker.example', 'null', 'file:///tmp/index.html']) {
            expect(isLocalControlRequest({ ...req, headers: { ...req.headers, origin } })).toBe(false);
        }
        expect(isLocalControlRequest({ ...req, headers: { host: '[::1]:3500', origin: 'http://[::1]:5173' } })).toBe(true);
        expect(isLocalControlRequest({ ...req, headers: { ...req.headers, 'sec-fetch-site': 'cross-site' } })).toBe(false);
    });

    it.each([
        ['192.168.1.5', '192.168.1.10:3500', 'http'],
        ['::ffff:192.168.1.5', '192.168.1.10:3443', 'https'],
        ['10.0.0.5', '10.0.0.10:3500', 'http'],
        ['172.16.0.5', '172.31.0.10:3500', 'http'],
        ['169.254.1.5', '169.254.1.10:3500', 'http'],
        ['fd00::5', '[fd00::10]:3443', 'https'],
        ['fe80::5%12', '[fe80::10]:3500', 'http'],
    ])('allows a phone at %s through its local server address', (remoteAddress, host, protocol) => {
        const req = { protocol, socket: { remoteAddress } as Socket, headers: { host } };
        expect(isLocalControlRequest(req)).toBe(true);
        expect(isLocalControlRequest({ ...req, headers: { host, origin: `${protocol}://${host}`, 'sec-fetch-site': 'same-origin' } })).toBe(true);
    });

    it('rejects public clients, forwarded address claims, remote hosts and other origins', () => {
        const req = { protocol: 'https', socket: { remoteAddress: '192.168.1.5' } as Socket, headers: { host: '192.168.1.10:3443' } };
        for (const remoteAddress of [undefined, '203.0.113.5', '::ffff:203.0.113.5', '2001:db8::5', '172.15.1.5', '172.32.1.5']) {
            expect(isLocalControlRequest({ ...req, socket: { remoteAddress } as Socket,
                headers: { ...req.headers, 'x-forwarded-for': '192.168.1.5' } })).toBe(false);
        }
        for (const host of ['attacker.example:3443', '192.168.1.10.attacker.example', '203.0.113.10:3443', 'localhost:3443', 'user@192.168.1.10:3443']) {
            expect(isLocalControlRequest({ ...req, headers: { host } })).toBe(false);
        }
        for (const origin of ['https://attacker.example', 'null', 'https://192.168.1.11:3443', 'https://192.168.1.10:9999', 'http://192.168.1.10:3443', 'https://localhost:3443']) {
            expect(isLocalControlRequest({ ...req, headers: { ...req.headers, origin } })).toBe(false);
        }
        expect(isLocalControlRequest({ ...req, headers: { ...req.headers, origin: 'https://192.168.1.10:3443', 'sec-fetch-site': 'cross-site' } })).toBe(false);
    });

    it('serves controls and accepts a token-authenticated restart through a LAN host', async () => {
        const restart = vi.fn();
        const url = await serve(restart);
        const headers = { Host: '192.168.1.10:3500', Origin: 'http://192.168.1.10:3500' };
        // Node fetch replaces Host with the connection address; send the LAN Host explicitly.
        const send = (path = '', token?: string) => new Promise<{ status: number; data: Control }>((resolve, reject) => {
            const req = request(`${url}${path}`, {
                method: path ? 'POST' : 'GET', headers: { ...headers, ...(token ? { 'x-restart-token': token } : {}) },
            }, res => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', chunk => { body += chunk; });
                res.on('error', reject);
                res.on('end', () => {
                    try { resolve({ status: res.statusCode!, data: JSON.parse(body) as Control }); }
                    catch (err) { reject(err); }
                });
            });
            req.on('error', reject);
            req.end();
        });
        const response = await send();
        expect(response.status).toBe(200);
        const control = response.data;
        expect(control.restartToken).toBeTruthy();
        expect((await send('/restart')).status).toBe(403);
        expect(restart).not.toHaveBeenCalled();
        const accepted = await send('/restart', control.restartToken);
        expect(accepted.status).toBe(202);
        expect(restart).toHaveBeenCalledTimes(1);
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
