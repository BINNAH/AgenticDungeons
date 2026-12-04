import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGameServer, type GameServer } from '../src/app';
import { buildLanStatus, detectLanAddresses } from '../src/lan';

function ipv4(address: string, internal = false): NetworkInterfaceInfo {
    return { address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal, cidr: `${address}/24` };
}

function ipv6(address: string, internal = false): NetworkInterfaceInfo {
    return { address, netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal, scopeid: 0, cidr: `${address}/64` };
}

describe('LAN address detection and status formatting', () => {
    it('detects non-internal IPv4 addresses and prefers Wi-Fi/Ethernet LAN ranges over virtual adapters', () => {
        const fakeInterfaces = () => ({
            lo: [ipv4('127.0.0.1', true), ipv6('::1', true)],
            'vEthernet (WSL)': [ipv4('172.24.80.1')],
            docker0: [ipv4('172.17.0.1')],
            en0: [ipv6('fe80::1'), ipv4('192.168.1.42')],
            eth0: [ipv4('10.0.0.15'), ipv4('169.254.12.34')],
        });

        expect(detectLanAddresses({ host: '0.0.0.0', interfaces: fakeInterfaces })).toEqual([
            '192.168.1.42',
            '10.0.0.15',
            '172.24.80.1',
            '172.17.0.1',
        ]);
    });

    it('returns empty addresses when bound strictly to loopback, or the specific bound IPv4 host', () => {
        const fakeInterfaces = () => ({ en0: [ipv4('192.168.1.42')] });
        expect(detectLanAddresses({ host: '127.0.0.1', interfaces: fakeInterfaces })).toEqual([]);
        expect(detectLanAddresses({ host: 'localhost', interfaces: fakeInterfaces })).toEqual([]);
        expect(detectLanAddresses({ host: '::1', interfaces: fakeInterfaces })).toEqual([]);
        expect(detectLanAddresses({ host: '192.168.50.9', interfaces: fakeInterfaces })).toEqual(['192.168.50.9']);
    });

    it('builds HTTP-only LAN URLs when HTTPS is not enabled', () => {
        const lan = buildLanStatus({
            httpPort: 3500,
            interfaces: () => ({ en0: [ipv4('192.168.1.42')], eth0: [ipv4('10.0.0.8')] }),
        });

        expect(lan).toEqual({
            addresses: ['192.168.1.42', '10.0.0.8'],
            httpUrl: 'http://192.168.1.42:3500',
            httpUrls: ['http://192.168.1.42:3500', 'http://10.0.0.8:3500'],
            httpsUrl: null,
            httpsUrls: [],
            httpsSetupUrl: null,
        });
    });

    it('builds HTTPS LAN URLs and /local-https cert link, preferring certificate-covered IPs', () => {
        const lan = buildLanStatus({
            httpPort: 3500,
            httpsPort: 3443,
            isHttpsCovered: ip => ip === '10.0.0.8',
            interfaces: () => ({ en0: [ipv4('192.168.1.42')], eth0: [ipv4('10.0.0.8')] }),
        });

        expect(lan.httpUrl).toBe('http://192.168.1.42:3500');
        expect(lan.httpsUrl).toBe('https://10.0.0.8:3443');
        expect(lan.httpsUrls).toEqual(['https://10.0.0.8:3443', 'https://192.168.1.42:3443']);
        expect(lan.httpsSetupUrl).toBe('http://10.0.0.8:3500/local-https');
    });

    it('omits standard ports 80 and 443 from formatted origins', () => {
        const lan = buildLanStatus({
            httpPort: 80,
            httpsPort: 443,
            interfaces: () => ({ en0: [ipv4('192.168.1.99')] }),
        });
        expect(lan.httpUrl).toBe('http://192.168.1.99');
        expect(lan.httpsUrl).toBe('https://192.168.1.99');
        expect(lan.httpsSetupUrl).toBe('http://192.168.1.99/local-https');
    });
});

describe('GET /api/status LAN payload', () => {
    let dataDir: string;
    let game: GameServer;
    let server: ReturnType<typeof createServer>;
    let base: string;

    beforeAll(async () => {
        dataDir = mkdtempSync(join(tmpdir(), 'agentic-dungeons-lan-'));
        game = createGameServer({
            dataDir,
            llm: null,
            lan: {
                httpPort: 3500,
                httpsPort: 3443,
                interfaces: () => ({ 'Wi-Fi': [ipv4('192.168.4.25')] }),
            },
        });
        const app = express();
        app.use('/api', game.router);
        server = createServer(app);
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as AddressInfo;
        base = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
        game?.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
        rmSync(dataDir, { recursive: true, force: true });
    });

    it('exposes lan join URLs and /local-https link in /api/status', async () => {
        const res = await fetch(`${base}/api/status`);
        expect(res.status).toBe(200);
        const body = await res.json() as { lan: unknown };
        expect(body.lan).toEqual({
            addresses: ['192.168.4.25'],
            httpUrl: 'http://192.168.4.25:3500',
            httpUrls: ['http://192.168.4.25:3500'],
            httpsUrl: 'https://192.168.4.25:3443',
            httpsUrls: ['https://192.168.4.25:3443'],
            httpsSetupUrl: 'http://192.168.4.25:3500/local-https',
        });
    });
});
