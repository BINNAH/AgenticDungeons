// Stands in for kokoro-gpu/server.py in tests: same endpoints, no Python or GPU.
// Usage: node fake-kokoro-gpu.mjs <port> [--exit-with-stdin]
import { createServer } from 'node:http';

const port = Number(process.argv[2]);
const WAV = Buffer.from('RIFF$\0\0\0WAVEfmt ', 'latin1');

const server = createServer((req, res) => {
    const json = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    };
    if (req.url === '/health') return json(200, { status: 'ok', service: 'agentic-dungeons-kokoro', device: 'cuda', gpu: 'Fake GPU' });
    if (req.url === '/v1/audio/voices') {
        return json(200, { voices: [{ id: 'af_heart', name: 'Heart', gender: 'Female', accent: 'American' }, { id: 'bm_fable', name: 'Fable', gender: 'Male', accent: 'British' }] });
    }
    if (req.url === '/v1/audio/speech' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
            const { input, voice } = JSON.parse(body);
            if (voice !== 'af_heart' && voice !== 'bm_fable') return json(400, { error: `Unknown voice '${voice}'.` });
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'X-Input': encodeURIComponent(input) });
            res.end(WAV);
        });
        return;
    }
    json(404, { error: 'not found' });
});

server.listen(port, '127.0.0.1', () => console.log(`[kokoro-gpu] ready on Fake GPU`));

if (process.argv.includes('--exit-with-stdin')) {
    process.stdin.on('end', () => process.exit(0));
    process.stdin.resume();
}
