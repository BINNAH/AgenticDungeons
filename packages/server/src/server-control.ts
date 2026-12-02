/** Local administration for the standalone server, never the mountable game API. */
import { randomUUID } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { Router, type Request } from 'express';
import { createShutdownToken, isLoopback, verifyShutdownToken } from './instance';

const localAddresses = new BlockList();
localAddresses.addAddress('127.0.0.1');
localAddresses.addAddress('::1', 'ipv6');
localAddresses.addSubnet('10.0.0.0', 8);
localAddresses.addSubnet('172.16.0.0', 12);
localAddresses.addSubnet('192.168.0.0', 16);
localAddresses.addSubnet('169.254.0.0', 16);
localAddresses.addSubnet('fc00::', 7, 'ipv6');
localAddresses.addSubnet('fe80::', 10, 'ipv6');

function localAddress(value: string | undefined): boolean {
    if (!value) return false;
    const address = value.split('%')[0]!; // IPv6 socket addresses can include an interface scope.
    const family = isIP(address);
    return family !== 0 && localAddresses.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function localUrl(value: string): URL | null {
    try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:')
            && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
            && (url.hostname === 'localhost' || localAddress(url.hostname.replace(/^\[|\]$/g, '')))
            ? url : null;
    } catch { return null; }
}

function loopbackUrl(url: URL): boolean {
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** LAN phones may restart too; literal local hosts prevent DNS rebinding. */
export function isLocalControlRequest(req: Pick<Request, 'socket' | 'headers' | 'protocol'>): boolean {
    if (!localAddress(req.socket.remoteAddress) || req.headers['sec-fetch-site'] === 'cross-site') return false;
    const host = localUrl(`${req.protocol}://${req.headers.host}`);
    if (!host || (loopbackUrl(host) && !isLoopback(req.socket.remoteAddress))) return false;
    if (req.headers.origin === undefined) return true;
    const origin = localUrl(req.headers.origin);
    if (!origin) return false;
    // Preserve the localhost Vite proxy, which uses a different frontend port.
    if (isLoopback(req.socket.remoteAddress) && loopbackUrl(host) && loopbackUrl(origin)) return true;
    return origin.origin === host.origin;
}

export function createServerControl(opts: { restart?: () => void; busy: () => boolean }): Router {
    const router = Router();
    const instanceId = randomUUID();
    const token = createShutdownToken();
    let restarting = false;

    router.use((_req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        next();
    });
    router.use((req, res, next) => {
        if (!isLocalControlRequest(req)) {
            res.status(403).json({ error: 'Open the app using localhost on the server computer, or its local IP address from a device on the same network, to restart it.' });
            return;
        }
        next();
    });
    router.get('/', (_req, res) => {
        res.json({
            instanceId,
            restartToken: opts.restart ? token : null,
            unavailableReason: opts.restart ? null : 'Start the server with npm start to enable restarts here. npm run dev already reloads server code automatically.',
        });
    });
    router.post('/restart', (req, res) => {
        if (!verifyShutdownToken(token, req.header('x-restart-token'))) {
            res.status(403).json({ error: 'Refresh the page before restarting the server.' });
            return;
        }
        if (!opts.restart) {
            res.status(409).json({ error: 'Start the server with npm start to enable restarts from the app.' });
            return;
        }
        if (restarting) {
            res.status(409).json({ error: 'The server is already restarting. Wait for it to reconnect.' });
            return;
        }
        if (opts.busy()) {
            res.status(409).json({ error: 'The DM is still taking a turn. Wait for it to finish, or stop it at the table, then restart.' });
            return;
        }
        restarting = true;
        res.setHeader('Connection', 'close');
        res.once('finish', opts.restart);
        res.status(202).json({ instanceId });
    });
    return router;
}
