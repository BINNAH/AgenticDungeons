import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// When run standalone (`npm run dev:web`), Vite proxies API and WebSocket
// traffic to the game server. When embedded in `npm start` (dev mode), the
// server mounts Vite directly so no proxy is needed.
const embedded = /^(1|true|yes|on)$/i.test(process.env.AGENTIC_DUNGEONS_DEV ?? '');
const server = process.env.AGENTIC_DUNGEONS_SERVER ?? 'http://localhost:3500';

export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: {
        host: true, // reachable from phones on the LAN
        proxy: embedded ? undefined : {
            '/api': { target: server, changeOrigin: true },
            '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
        },
    },
    build: { outDir: 'dist', emptyOutDir: true },
});
