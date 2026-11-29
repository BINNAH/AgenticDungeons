/** Local administration for the standalone server, never the mountable game API. */
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { createShutdownToken, isLoopback, verifyShutdownToken } from './instance';

function localUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:')
            && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    } catch { return false; }
}

/** Check Host too, so a remote domain resolving to loopback cannot read the token. */
export function isLocalControlRequest(req: Pick<Request, 'socket' | 'headers'>): boolean {
    const origin = req.headers.origin;
    return isLoopback(req.socket.remoteAddress)
        && localUrl(`http://${req.headers.host}`)
        && (origin === undefined || localUrl(origin))
        && req.headers['sec-fetch-site'] !== 'cross-site';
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
            res.status(403).json({ error: 'Open the app using localhost on the server computer to restart it.' });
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
