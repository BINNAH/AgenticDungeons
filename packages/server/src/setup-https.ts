/** Run with npm run https:setup -- <LAN IP or hostname> [...more hosts]. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { envFilePath, generateLocalCertificates, withHttpsEnv } from './https-certificates';
import { loadSettings } from './settings';

try { process.loadEnvFile(); } catch { /* No .env yet. */ }

try {
    const requested = process.argv.slice(2);
    const hosts = requested.length ? requested : Object.values(networkInterfaces()).flatMap(entries =>
        (entries ?? []).filter(entry => !entry.internal && entry.family === 'IPv4').map(entry => entry.address));
    const directory = join(resolve(process.env.AGENTIC_DUNGEONS_DATA || 'data'), 'local-https');
    const generated = generateLocalCertificates(directory, hosts);
    const values = {
        HTTPS_PORT: process.env.HTTPS_PORT || '3443',
        HTTPS_CERT_FILE: envFilePath(generated.certFile),
        HTTPS_KEY_FILE: envFilePath(generated.keyFile),
        HTTPS_CA_FILE: envFilePath(generated.caFile),
    };
    const settings = loadSettings({ ...process.env, ...values });
    const source = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
    writeFileSync('.env', withHttpsEnv(source, values), { mode: 0o600 });
    console.log('Local HTTPS certificates are ready. HTTPS settings were saved in .env.');
    console.log('Restart the game server, then open the setup page on your phone:');
    for (const host of hosts.length ? hosts : ['localhost']) {
        const address = host.includes(':') ? `[${host}]` : host;
        console.log(`  Setup: http://${address}:${settings.port}/local-https`);
        console.log(`  Game:  https://${address}:${settings.https!.port}/`);
    }
    console.log('Install and trust the public certificate on each phone. Setup does not change any device’s trust settings.');
    console.log(`CA fingerprint (SHA-256): ${generated.fingerprint}`);
} catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
}
