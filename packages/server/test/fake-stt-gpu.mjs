// Same health/transcription contract as stt-gpu/server.py, without Python or a GPU.
import { createServer } from 'node:http';

let last = null;
const server = createServer(async (req, res) => {
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/health') return json(200, { service: 'agentic-dungeons-whisper', model: process.argv[3] || 'distil-large-v3' });
    if (req.url === '/last') return json(200, last);
    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const form = await new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': req.headers['content-type'] }, body }).formData();
        const file = form.get('file');
        const audio = await file.text();
        last = { prompt: form.get('prompt'), model: form.get('model'), name: file.name, mimeType: file.type, audio, authorization: req.headers.authorization };
        if (audio === 'fail') return json(500, { error: 'fake failure' });
        if (audio === 'invalid') return json(200, { unrelated: true });
        return json(200, { text: audio === 'silence' ? '' : 'I cast Shillelagh beside Eilistraee.' });
    }
    json(404, { error: 'not found' });
});
server.listen(Number(process.argv[2]), '127.0.0.1');
if (process.argv.includes('--exit-with-stdin')) {
    process.stdin.on('end', () => process.exit(0));
    process.stdin.resume();
}
