import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In dev, the game server runs separately (`npm run dev` at the repo root, port 3500)
// and Vite proxies the API and the WebSocket to it.
const server = process.env.AGENTIC_DUNGEONS_SERVER ?? 'http://localhost:3500';

export default defineConfig({
    plugins: [react(), tailwindcss()],
    server: {
        host: true, // reachable from phones on the LAN
        proxy: {
            '/api': { target: server, changeOrigin: true },
            '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
        },
    },
    build: { outDir: 'dist', emptyOutDir: true },
});
