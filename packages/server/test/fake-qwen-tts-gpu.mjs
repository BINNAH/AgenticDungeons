// Stands in for qwen-tts-gpu/server.py in tests: same endpoints + instructions echo, no Python or GPU.
// Usage: node fake-qwen-tts-gpu.mjs <port> [--exit-with-stdin]
import { createServer } from 'node:http';

const port = Number(process.argv[2]);
const WAV_HEADER = Buffer.from('RIFF$\0\0\0WAVEfmt ', 'latin1');

const server = createServer((req, res) => {
    const json = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    };
    if (req.url === '/health') {
        return json(200, {
            status: 'ok',
            service: 'agentic-dungeons-qwen3-tts',
            device: 'cuda',
            gpu: 'Fake GPU',
            model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
            mode: 'custom-voice',
        });
    }
    if (req.url === '/v1/audio/voices') {
        return json(200, {
            voices: [
                { id: 'Ryan', name: 'Ryan', gender: 'Male', accent: 'American' },
                { id: 'Vivian', name: 'Vivian', gender: 'Female', accent: 'Chinese' },
            ],
        });
    }
    if (req.url === '/v1/audio/speech' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
            const { input, voice, instructions, stream } = JSON.parse(body);
            if (voice !== 'Ryan' && voice !== 'Vivian') {
                return json(400, { error: `Unknown voice '${voice}'.` });
            }
            if (stream) {
                const raw = Buffer.from(instructions ?? '', 'utf8');
                // Pad to even length so PCM_16 sample boundaries stay aligned.
                const padded = raw.length % 2 === 0 ? raw : Buffer.concat([raw, Buffer.from([0])]);
                const first = padded.length > 0 ? padded : Buffer.alloc(4);
                const second = Buffer.from([0x01, 0x00, 0x02, 0x00]);
                res.writeHead(200, {
                    'Content-Type': 'audio/pcm',
                    'X-Sample-Rate': '24000',
                    'X-Channels': '1',
                    'X-Sample-Format': 's16le',
                    'X-Input': encodeURIComponent(input),
                });
                res.write(first);
                setTimeout(() => res.end(second), 15);
                return;
            }
            // Append instructions marker after header so tests can assert it was forwarded.
            const payload = Buffer.concat([WAV_HEADER, Buffer.from(instructions ?? '', 'utf8')]);
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'X-Input': encodeURIComponent(input) });
            res.end(payload);
        });
        return;
    }
    json(404, { error: 'not found' });
});

server.listen(port, '127.0.0.1', () => console.log(`[qwen3-tts] ready on Fake GPU`));

if (process.argv.includes('--exit-with-stdin')) {
    process.stdin.on('end', () => process.exit(0));
    process.stdin.resume();
}
