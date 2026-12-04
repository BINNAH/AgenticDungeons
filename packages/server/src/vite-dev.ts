import type { Express } from 'express';
import type { Server as HttpServer } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import { fileURLToPath } from 'node:url';

export interface ViteDevHandle {
    close(): Promise<void>;
}

/**
 * Mount Vite's dev server (React Fast Refresh, Tailwind HMR, source maps, dev fixtures)
 * directly on the standalone Express app and its HTTP/HTTPS listeners.
 */
export async function attachViteDev(opts: {
    app: Express;
    server: HttpServer;
    secureServer?: HttpsServer | null;
}): Promise<ViteDevHandle> {
    let createViteServer: typeof import('vite').createServer;
    try {
        ({ createServer: createViteServer } = await import('vite'));
    } catch (err) {
        throw new Error(`Dev mode requires Vite (run \`npm install\`, or use \`npm run start:prod\` for production): ${(err as Error).message}`);
    }

    const webRoot = fileURLToPath(new URL('../../web', import.meta.url));
    const configFile = fileURLToPath(new URL('../../web/vite.config.ts', import.meta.url));

    const vite = await createViteServer({
        root: webRoot,
        configFile,
        appType: 'spa',
        server: {
            middlewareMode: true,
            hmr: { server: opts.server },
        },
    });

    // Forward Vite HMR/ping WebSocket upgrades from the optional HTTPS listener
    // so phones connected over HTTPS get live HMR too.
    if (opts.secureServer) {
        opts.secureServer.on('upgrade', (req, socket, head) => {
            const protocol = req.headers['sec-websocket-protocol'];
            if (protocol === 'vite-hmr' || protocol === 'vite-ping') {
                opts.server.emit('upgrade', req, socket, head);
            }
        });
    }

    opts.app.use((req, res, next) => {
        if (req.path === '/api' || req.path.startsWith('/api/')) return next();
        vite.middlewares(req, res, next);
    });

    return {
        close: () => vite.close(),
    };
}
