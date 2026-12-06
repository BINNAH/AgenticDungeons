// Keep llama-server tied to its owner's stdin, even if the game is terminated.
import { spawn } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
let stopping = false;
function stop() {
    if (stopping) return;
    stopping = true;
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
    timer.unref();
}
child.once('error', error => { console.error(error.message); process.exit(1); });
child.once('exit', code => process.exit(stopping ? 0 : (code ?? 1)));
process.stdin.resume();
process.stdin.on('end', stop);
process.stdin.on('error', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('exit', () => child.kill());
