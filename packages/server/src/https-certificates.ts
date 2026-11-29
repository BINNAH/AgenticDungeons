/** Local certificate provisioning. No downloads, system trust changes, or private-key serving. */
import { execFileSync } from 'node:child_process';
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { parseEnv } from 'node:util';
import { join, relative, resolve } from 'node:path';

export function findOpenSsl(): string {
    const candidates = [process.env.OPENSSL_PATH, 'openssl'];
    if (process.platform === 'win32') {
        for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
            if (base) candidates.push(join(base, 'Git', 'usr', 'bin', 'openssl.exe'));
        }
    }
    for (const candidate of candidates) {
        if (!candidate) continue;
        try {
            execFileSync(candidate, ['version'], { stdio: 'pipe', windowsHide: true });
            return candidate;
        } catch { /* Try the next installation. */ }
    }
    throw new Error('Install OpenSSL (included with Git for Windows), or set OPENSSL_PATH to its executable, then run npm run https:setup again.');
}

export function certificateHosts(hosts: string[]): string[] {
    const names = [...new Set(['localhost', '127.0.0.1', '::1', ...hosts])];
    for (const name of names) {
        if (isIP(name)) continue;
        if (name.length > 253 || !name.split('.').every(part => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(part))) {
            throw new Error(`Invalid certificate host "${name}". Pass an IP address or hostname without a scheme, port, or path.`);
        }
    }
    return names;
}

export function generateLocalCertificates(directory: string, hosts: string[], openssl = findOpenSsl()) {
    const names = certificateHosts(hosts);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const caFile = join(directory, 'root-ca.crt');
    const caKeyFile = join(directory, 'root-ca-key.pem');
    const certFile = join(directory, 'server.crt');
    const keyFile = join(directory, 'server-key.pem');
    const reuseRoot = existsSync(caFile) && existsSync(caKeyFile);
    if (existsSync(caFile) !== existsSync(caKeyFile)) {
        throw new Error('The local HTTPS CA is incomplete. Restore its matching root-ca.crt and root-ca-key.pem before rerunning setup.');
    }
    if (reuseRoot) {
        const root = new X509Certificate(readFileSync(caFile));
        if (!root.ca || !root.checkPrivateKey(createPrivateKey(readFileSync(caKeyFile))) || Date.parse(root.validTo) < Date.now() + 366 * 86400_000) {
            throw new Error('The existing local CA is invalid or near expiry. Create a new certificate folder and install its certificate on your devices.');
        }
    }
    const stage = mkdtempSync(join(directory, '.issue-'));
    const run = (args: string[]) => {
        try { execFileSync(openssl, args, { stdio: 'pipe', windowsHide: true }); }
        catch { throw new Error('OpenSSL could not generate the local certificates. Check its installation and that the certificate folder is writable.'); }
    };
    try {
        const root = reuseRoot ? caFile : join(stage, 'root.crt');
        const rootKey = reuseRoot ? caKeyFile : join(stage, 'root-key.pem');
        const config = join(stage, 'openssl.cnf');
        writeFileSync(config, `[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=AgenticDungeons local HTTPS\n[ca]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${names.map(name => `${isIP(name) ? 'IP' : 'DNS'}:${name}`).join(',')}\nauthorityKeyIdentifier=keyid,issuer\nsubjectKeyIdentifier=hash\n`);
        if (!reuseRoot) run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650', '-config', config, '-extensions', 'ca', '-keyout', rootKey, '-out', root]);
        const request = join(stage, 'server.csr');
        const leafKey = join(stage, 'server-key.pem');
        const leaf = join(stage, 'server.crt');
        run(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-config', config, '-keyout', leafKey, '-out', request]);
        run(['x509', '-req', '-in', request, '-CA', root, '-CAkey', rootKey, '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-days', '365', '-sha256', '-extfile', config, '-extensions', 'server', '-out', leaf]);
        const certificate = new X509Certificate(readFileSync(leaf));
        const ca = new X509Certificate(readFileSync(root));
        if (!certificate.verify(ca.publicKey) || !certificate.checkPrivateKey(createPrivateKey(readFileSync(leafKey)))) {
            throw new Error('OpenSSL generated a certificate that could not be verified.');
        }
        if (!reuseRoot) {
            writeFileSync(caKeyFile, readFileSync(rootKey), { mode: 0o600, flag: 'wx' });
            writeFileSync(caFile, readFileSync(root), { mode: 0o600, flag: 'wx' });
        }
        writeFileSync(keyFile, readFileSync(leafKey), { mode: 0o600 });
        writeFileSync(certFile, readFileSync(leaf), { mode: 0o600 });
        return { caFile, certFile, keyFile, names, fingerprint: ca.fingerprint256 };
    } finally {
        // Only this newly-created staging directory; the persistent CA is retained.
        rmSync(stage, { recursive: true, force: true });
    }
}

/** Append overrides so unrelated settings (including multiline values) stay byte-for-byte intact. */
export function withHttpsEnv(source: string, values: Record<string, string>): string {
    const existing = parseEnv(source);
    if (Object.entries(values).every(([key, value]) => existing[key] === value)) return source;
    for (const [key, value] of Object.entries(values)) {
        if (!/^HTTPS_(PORT|CERT_FILE|KEY_FILE|CA_FILE)$/.test(key) || /[\r\n"]/.test(value)) throw new Error('Invalid HTTPS environment setting.');
    }
    return `${source}${source.endsWith('\n') || !source ? '' : '\n'}\n# Local HTTPS (generated by npm run https:setup)\n${Object.entries(values).map(([key, value]) => `${key}="${value}"`).join('\n')}\n`;
}

export function envFilePath(file: string): string {
    const path = relative(process.cwd(), resolve(file)) || '.';
    return path.replaceAll('\\', '/');
}
