/**
 * Minimal fake ComfyUI HTTP server for auto-start tests.
 * Usage: node fake-comfyui.mjs <port>
 */
import { createServer } from 'node:http';

const port = Number(process.argv[2]);
// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

const history = new Map();
let seq = 0;

const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

    if (req.method === 'GET' && url.pathname === '/system_stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            system: { os: process.platform, comfyui_version: '0.0.0-test' },
            devices: [{ name: 'Fake GPU', type: 'cuda' }],
        }));
        return;
    }

    if (req.method === 'POST' && url.pathname === '/prompt') {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
            const id = `prompt-${++seq}`;
            history.set(id, {
                status: { status_str: 'success', completed: true, messages: [] },
                outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }] } },
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ prompt_id: id }));
        });
        return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
        const id = url.pathname.slice('/history/'.length);
        const entry = history.get(id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(entry ? { [id]: entry } : {}));
        return;
    }

    if (req.method === 'GET' && url.pathname === '/view') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(TINY_PNG);
        return;
    }

    if (req.method === 'POST' && url.pathname === '/free') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
    }

    res.writeHead(404).end('not found');
});

server.listen(port, '127.0.0.1', () => {
    console.log(`Fake ComfyUI listening on 127.0.0.1:${port}`);
});
