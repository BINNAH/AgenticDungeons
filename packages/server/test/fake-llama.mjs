import { createServer } from 'node:http';
const args = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: value('--alias') }] }));
    } else if (req.url === '/v1/chat/completions') {
        res.setHeader('Content-Type', 'text/event-stream');
        res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 'The door opens.' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } else { res.writeHead(404).end('{}'); }
});
server.listen(Number(value('--port')), value('--host'));
