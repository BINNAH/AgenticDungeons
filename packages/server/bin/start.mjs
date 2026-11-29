/** Keep the terminal attached while the app requests a fresh server process. */
import { fork } from 'node:child_process';

const entry = new URL('../src/main.ts', import.meta.url);
let child;
let stopping = false;

function start() {
    let restart = false;
    child = fork(entry, [], {
        execArgv: ['--import', import.meta.resolve('tsx')],
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        windowsHide: true,
        // The launcher never loads .env: every child reads the current file.
        env: { ...process.env, AGENTIC_DUNGEONS_SUPERVISED: '1' },
    });
    child.on('message', message => {
        if (message?.type !== 'restart' || stopping || restart) return;
        restart = true;
        child.send({ type: 'shutdown', reason: 'restart requested from the app' });
    });
    child.on('error', err => {
        console.error(`[server] Could not launch the server: ${err.message}`);
        process.exitCode = 1;
    });
    child.on('exit', (code, signal) => {
        if (restart && !stopping && code === 0) start();
        else process.exitCode = code ?? (signal ? 1 : 0);
    });
}

function stop(signal) {
    if (stopping) return;
    stopping = true;
    // IPC gives Windows the same graceful cleanup as Unix signals.
    if (child?.connected) child.send({ type: 'shutdown', reason: signal });
    const timer = setTimeout(() => child?.kill('SIGKILL'), 4000);
    timer.unref();
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
start();
