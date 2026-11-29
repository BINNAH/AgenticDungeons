import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, get as httpGet } from 'node:http';
import { createServer as createHttpsServer, get as httpsGet } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createGameServer, type GameServer } from '../src/app';
import { certificateHosts, findOpenSsl, generateLocalCertificates, withHttpsEnv } from '../src/https-certificates';
import { createHttpsSetupRouter, loadHttpsMaterial } from '../src/local-https';
import { loadSettings } from '../src/settings';

describe('HTTPS configuration', () => {
    it('stays off by default and validates both files and the additional port', () => {
        expect(loadSettings({}).https).toBeNull();
        expect(() => loadSettings({ HTTPS_PORT: '3443' })).toThrow('HTTPS_CERT_FILE');
        const env = { HTTPS_CERT_FILE: 'server.crt', HTTPS_KEY_FILE: 'server-key.pem' };
        expect(loadSettings(env).https).toMatchObject({ port: 3443 });
        for (const port of ['3500', '0', '-1', '65536', 'not-a-port', '3.5']) {
            expect(() => loadSettings({ ...env, HTTPS_PORT: port })).toThrow('HTTPS_PORT');
        }
        expect(() => loadHttpsMaterial(loadSettings(env).https!)).toThrow('npm run https:setup');
    });

    it('keeps existing settings intact and makes rerunning setup idempotent', () => {
        const source = '# Existing config\nSECRET="line one\nHTTPS_PORT=not a setting\nline three"\nHTTPS_PORT=4443\n';
        const values = { HTTPS_PORT: '3443', HTTPS_CERT_FILE: 'data/local-https/server.crt' };
        const result = withHttpsEnv(source, values);
        expect(result.startsWith(source)).toBe(true);
        expect(parseEnv(result)).toMatchObject({ ...values, SECRET: 'line one\nHTTPS_PORT=not a setting\nline three' });
        expect(withHttpsEnv(result, values)).toBe(result);
    });

    it('accepts IPs and DNS names but rejects certificate-config injection and URLs', () => {
        expect(certificateHosts(['192.168.1.10', 'game.local', '192.168.1.10'])).toEqual(['localhost', '127.0.0.1', '::1', '192.168.1.10', 'game.local']);
        for (const host of ['https://game.local', 'game.local:3500', 'game.local\n[ca]', 'game.local,DNS:elsewhere', '../private']) {
            expect(() => certificateHosts([host])).toThrow('Invalid certificate host');
        }
    });
});

let openssl: string | undefined;
try { openssl = findOpenSsl(); } catch { /* Local HTTPS setup requires OpenSSL; ordinary installations do not. */ }

describe.skipIf(!openssl)('local HTTPS and WSS with verified certificates', () => {
    let directory: string;
    let game: GameServer;
    let http: ReturnType<typeof createServer>;
    let https: ReturnType<typeof createHttpsServer>;
    let httpUrl: string;
    let httpsUrl: string;
    let material: ReturnType<typeof loadHttpsMaterial>;
    let files: ReturnType<typeof generateLocalCertificates>;

    beforeAll(async () => {
        directory = mkdtempSync(join(tmpdir(), 'agentic-dungeons-https-'));
        files = generateLocalCertificates(join(directory, 'certs'), ['192.168.1.10'], openssl);
        material = loadHttpsMaterial({ ...files, port: 3443 });
        game = createGameServer({ dataDir: join(directory, 'game'), llm: null });
        const app = express();
        app.use('/api', game.router);
        app.use('/local-https', createHttpsSetupRouter(material, 3443));
        http = createServer(app);
        https = createHttpsServer({ key: material.key, cert: material.cert }, app);
        game.attachWebSocket(http);
        game.attachWebSocket(https);
        await Promise.all([http, https].map(server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))));
        const address = (server: typeof http | typeof https) => {
            const addr = server.address();
            if (!addr || typeof addr === 'string') throw new Error('Missing server address');
            return addr.port;
        };
        httpUrl = `http://127.0.0.1:${address(http)}`;
        httpsUrl = `https://127.0.0.1:${address(https)}`;
    });

    afterAll(async () => {
        game?.close();
        await Promise.all([http, https].filter(Boolean).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
        if (directory) rmSync(directory, { recursive: true, force: true });
    });

    function getSecure(path: string, trusted: boolean): Promise<{ status: number; body: Buffer }> {
        return new Promise((resolve, reject) => {
            const request = httpsGet(`${httpsUrl}${path}`, { ca: trusted ? material.root!.toString() : undefined }, response => {
                const chunks: Buffer[] = [];
                response.on('data', chunk => chunks.push(chunk));
                response.on('end', () => resolve({ status: response.statusCode!, body: Buffer.concat(chunks) }));
            });
            request.on('error', reject);
        });
    }

    it('serves the same API over HTTP and HTTPS, requiring the correct trusted CA', async () => {
        const httpStatus = await (await fetch(`${httpUrl}/api/status`)).json();
        const response = await getSecure('/api/status', true);
        expect(response.status).toBe(200);
        expect(JSON.parse(response.body.toString())).toEqual(httpStatus);
        await expect(getSecure('/api/status', false)).rejects.toThrow();
        expect(material.certificate.checkIP('192.168.1.10')).toBe('192.168.1.10');
        expect(material.certificate.checkIP('192.168.1.11')).toBeUndefined();
        expect(material.certificate.ca).toBe(false);
    });

    it('accepts a real secure WebSocket hello with certificate verification enabled', async () => {
        const ws = new WebSocket(httpsUrl.replace('https:', 'wss:') + '/ws', { ca: material.root!.toString() });
        try {
            const message = await new Promise<string>((resolve, reject) => {
                ws.once('error', reject);
                ws.once('message', data => resolve(data.toString()));
                ws.once('open', () => ws.send(JSON.stringify({ type: 'hello', clientId: 'https-test' })));
            });
            expect(JSON.parse(message).type).toBe('welcome');
        } finally { ws.terminate(); }
    });

    it('offers only the public certificate and links covered by its subject names', async () => {
        const page = await (await fetch(`${httpUrl}/local-https`)).text();
        expect(page).toContain('https://127.0.0.1:3443/');
        expect(page).toContain('Certificate Trust Settings');
        const download = await fetch(`${httpUrl}/local-https/certificate.cer`);
        expect(download.headers.get('content-type')).toBe('application/x-x509-ca-cert');
        const downloaded = new X509Certificate(Buffer.from(await download.arrayBuffer()));
        expect(downloaded.fingerprint256).toBe(material.root!.fingerprint256);
        for (const path of ['root-ca-key.pem', 'server-key.pem', 'anything']) {
            expect((await fetch(`${httpUrl}/local-https/${path}`)).status).toBe(404);
        }
        const unknownHost = await new Promise<string>((resolve, reject) => {
            const request = httpGet(`${httpUrl}/local-https`, { headers: { Host: 'unrelated.example' } }, response => {
                let text = '';
                response.setEncoding('utf8');
                response.on('data', chunk => { text += chunk; });
                response.on('end', () => resolve(text));
            });
            request.on('error', reject);
        });
        expect(unknownHost).not.toContain('https://unrelated.example');
        expect(unknownHost).toContain('not in the certificate');
    });

    it('renews the leaf for a new LAN address without replacing the CA trusted by phones', () => {
        const key = readFileSync(join(directory, 'certs', 'root-ca-key.pem'));
        const renewal = generateLocalCertificates(join(directory, 'certs'), ['192.168.1.11'], openssl);
        const renewed = loadHttpsMaterial({ ...renewal, port: 3443 });
        expect(renewed.root!.fingerprint256).toBe(material.root!.fingerprint256);
        expect(readFileSync(join(directory, 'certs', 'root-ca-key.pem'))).toEqual(key);
        expect(renewed.certificate.checkIP('192.168.1.11')).toBe('192.168.1.11');
        expect(renewed.certificate.checkIP('192.168.1.10')).toBeUndefined();
        expect(() => loadHttpsMaterial({ ...renewal, keyFile: join(directory, 'certs', 'root-ca-key.pem'), port: 3443 })).toThrow('Could not load HTTPS');
    });
});
