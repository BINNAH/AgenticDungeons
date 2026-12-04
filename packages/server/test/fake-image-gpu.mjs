/**
 * Minimal fake image-gpu HTTP server for tests.
 * Usage: node fake-image-gpu.mjs <port> [--model <name>] [--exit-with-stdin]
 */
import { createServer } from 'node:http';

const args = process.argv.slice(2);
const port = Number(args[0]);
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'z-image-turbo';
const exitWithStdin = args.includes('--exit-with-stdin');
const supportsEdit = /klein|flux/i.test(model);

// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

if (exitWithStdin) {
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
    process.stdin.on('close', () => process.exit(0));
}

let freedCount = 0;
let lastRequest = null;

const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

    if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            status: 'ok',
            service: 'agentic-dungeons-image-gpu',
            device: 'cuda',
            gpu: 'Fake GPU',
            model,
            supports_edit: supportsEdit,
            offload: 'none',
            freed_count: freedCount,
            last_request: lastRequest,
        }));
        return;
    }

    if (req.method === 'POST' && url.pathname === '/generate') {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (!body.prompt?.trim()) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'prompt is empty.' }));
                return;
            }
            lastRequest = {
                prompt: body.prompt,
                width: body.width,
                height: body.height,
                refCount: Array.isArray(body.images) ? body.images.length : 0,
                strength: body.strength ?? null,
                stream: Boolean(body.stream),
            };
            if (body.stream) {
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
                res.write(`${JSON.stringify({ type: 'status', status: 'Encoding prompt…' })}\n`);
                for (let step = 1; step <= 4; step++) {
                    res.write(`${JSON.stringify({ type: 'step', step, total: 4, status: `Step ${step}/4` })}\n`);
                }
                res.write(`${JSON.stringify({ type: 'status', step: 4, total: 4, status: 'Decoding image…' })}\n`);
                res.write(`${JSON.stringify({ type: 'done', image: TINY_PNG.toString('base64') })}\n`);
                res.end();
                return;
            }
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(TINY_PNG);
        });
        return;
    }

    if (req.method === 'POST' && url.pathname === '/free') {
        freedCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    res.writeHead(404).end('not found');
});

server.listen(port, '127.0.0.1', () => {
    console.log(`[image-gpu] ready on Fake GPU (${model})`);
});
