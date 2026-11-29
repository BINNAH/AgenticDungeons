/** Optional LAN HTTPS. Certificate keys never enter the game API or static files. */
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { createSecureContext } from 'node:tls';
import { Router } from 'express';
import type { HttpsSettings } from './settings';

export function loadHttpsMaterial(settings: HttpsSettings) {
    try {
        const key = readFileSync(settings.keyFile);
        const cert = readFileSync(settings.certFile);
        // Check the pair before stopping a currently running server.
        createSecureContext({ key, cert });
        const certificate = new X509Certificate(cert);
        const root = settings.caFile ? new X509Certificate(readFileSync(settings.caFile)) : null;
        if (root && (!root.ca || !certificate.verify(root.publicKey))) {
            throw new Error('HTTPS_CA_FILE must be the CA that signed HTTPS_CERT_FILE.');
        }
        if (Date.parse(certificate.validTo) <= Date.now()) throw new Error('The HTTPS certificate has expired.');
        return { key, cert, certificate, root };
    } catch (error) {
        throw new Error(`Could not load HTTPS certificates. Check HTTPS_CERT_FILE, HTTPS_KEY_FILE and HTTPS_CA_FILE in .env, or run npm run https:setup again. ${(error as Error).message}`);
    }
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

/** A phone can reach this over the existing HTTP listener before it trusts the CA. */
export function createHttpsSetupRouter(material: ReturnType<typeof loadHttpsMaterial>, port: number): Router {
    const router = Router();
    router.use((_req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        next();
    });
    router.get('/certificate.cer', (_req, res) => {
        if (!material.root) return void res.status(404).send('No local certificate is configured.');
        res.setHeader('Content-Type', 'application/x-x509-ca-cert');
        res.setHeader('Content-Disposition', 'attachment; filename="AgenticDungeons-local-HTTPS.cer"');
        res.send(material.root.raw);
    });
    router.get('/', (req, res) => {
        const host = req.hostname.replace(/^\[|\]$/g, '');
        const covered = isIP(host) ? material.certificate.checkIP(host) : material.certificate.checkHost(host);
        const url = covered ? `https://${isIP(host) === 6 ? `[${host}]` : host}:${port}/` : null;
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
        res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Voice input on your phone · AgenticDungeons</title>
<style>body{color:#e8e6ef;background:#101014;font:16px/1.6 system-ui;margin:0;padding:24px}main{max-width:620px;margin:0 auto}h1{font-size:28px;line-height:1.2}h2{font-size:20px;margin-top:28px}a{color:#8dd4ff}.button{display:block;padding:14px 18px;background:#19354d;border:1px solid #36759e;border-radius:12px;text-align:center;text-decoration:none;margin:16px 0}li{margin:10px 0}code{overflow-wrap:anywhere}.hint{color:#b9b7c5}details{margin-top:24px}small{overflow-wrap:anywhere}</style>
</head><body><main><h1>Voice input on your phone</h1>
<p>The game now has an HTTPS address. ${material.root ? 'Install your game server’s certificate once so your phone can trust it and allow the mic.' : 'Open the secure address below to use voice input.'}</p>
${material.root ? `<a class="button" href="/local-https/certificate.cer">Download game certificate</a>
<p class="hint">Install this only for your own game server. It lets this server’s local certificate authority issue certificates your phone trusts.</p>
<h2>iPhone or iPad</h2><ol>
<li>Open this page in <strong>Safari</strong>, download the certificate, and allow the profile download.</li>
<li>Open <strong>Settings → General → VPN &amp; Device Management</strong> (or <strong>Profile Downloaded</strong>). Install <strong>AgenticDungeons local HTTPS</strong>.</li>
<li>Go to <strong>Settings → General → About → Certificate Trust Settings</strong>. Enable full trust for <strong>AgenticDungeons local HTTPS</strong>.</li>
<li>Return here and open the HTTPS game below.</li></ol>
<p><a href="https://support.apple.com/en-us/102390">Apple’s certificate trust instructions</a></p>
<h2>Android</h2><ol>
<li>Download the certificate.</li><li>In Settings, search for <strong>Install a certificate</strong>. Choose <strong>CA certificate</strong>, then select the downloaded file. Menu names vary by phone.</li>
<li>Open the HTTPS game below in your browser.</li></ol>
<details><summary>Certificate details</summary><p>SHA-256 fingerprint:</p><small>${escapeHtml(material.root.fingerprint256)}</small><p>To remove this trust later, delete the certificate or profile in your phone’s certificate settings.</p></details>` : ''}
${url ? `<a class="button" href="${escapeHtml(url)}">Open game over HTTPS</a><p><code>${escapeHtml(url)}</code></p>` : '<p>This address is not in the certificate. Run <code>npm run https:setup -- &lt;your LAN IP&gt;</code> on the server, then restart it.</p>'}
<p class="hint">You may need to choose your character again at the new address. Your campaign is still on the same server. If the secure page cannot connect, check that the HTTPS port is allowed on your computer’s private-network firewall.</p>
</main></body></html>`);
    });
    // Never let a mistyped certificate/key path fall through to the web app.
    router.use((_req, res) => res.sendStatus(404));
    return router;
}
