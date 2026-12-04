/**
 * LAN network interface detection and join URL formatting for `/api/status`.
 * Detects non-internal IPv4 addresses so phones on the same Wi-Fi can join via QR code.
 */
import { isIP } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

export interface LanNetworkOptions {
    /** HTTP port to advertise in LAN URLs (number or getter for dynamically bound ports). */
    httpPort?: number | (() => number | undefined);
    /** HTTPS port to advertise when local HTTPS is active. */
    httpsPort?: number | (() => number | undefined);
    /** Path for the HTTP phone HTTPS setup page. Defaults to "/local-https". */
    httpsSetupPath?: string;
    /** Bind host from server settings (e.g. "0.0.0.0", "127.0.0.1", or a specific LAN IP). */
    host?: string;
    /** Optional predicate to prefer LAN IPs covered by the server's HTTPS certificate. */
    isHttpsCovered?: (ip: string) => boolean;
    /** Override os.networkInterfaces() for testing. */
    interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
}

export interface LanStatus {
    /** Detected non-internal IPv4 LAN addresses, best candidate first. */
    addresses: string[];
    /** Primary HTTP LAN origin (e.g. "http://192.168.1.42:3500"), or null when unavailable. */
    httpUrl: string | null;
    /** All HTTP LAN origins for detected interfaces. */
    httpUrls: string[];
    /** Primary HTTPS LAN origin (e.g. "https://192.168.1.42:3443"), or null when HTTPS is off. */
    httpsUrl: string | null;
    /** All HTTPS LAN origins when HTTPS is enabled. */
    httpsUrls: string[];
    /** HTTP URL to the `/local-https` phone certificate setup page, or null when HTTPS is off. */
    httpsSetupUrl: string | null;
}

const VIRTUAL_IFACE_RE = /(vethernet|wsl|docker|vbox|virtualbox|vmnet|vmware|hyper-v|virtual|tailscale|wireguard|\bwg\d|\butun|\bbr-|\bvirbr|\btun\d|\btap\d)/i;

function isLoopbackHost(host: string): boolean {
    const clean = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
    return clean === 'localhost' || clean === '::1' || clean === '127.0.0.1' || clean.startsWith('127.');
}

function isWildcardHost(host: string): boolean {
    const clean = host.trim().replace(/^\[|\]$/g, '');
    return clean === '' || clean === '0.0.0.0' || clean === '::';
}

function isLinkLocalIpv4(ip: string): boolean {
    return ip.startsWith('169.254.');
}

function rangeRank(ip: string): number {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 10;
    const parts = ip.split('.').map(Number);
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return 20;
    return 30;
}

function interfaceRank(name: string, ip: string): number {
    const virtualPenalty = VIRTUAL_IFACE_RE.test(name) ? 100 : 0;
    return virtualPenalty + rangeRank(ip);
}

/**
 * Detect non-internal IPv4 LAN addresses on this machine, sorted so primary
 * Wi-Fi/Ethernet RFC1918 addresses come before virtual adapters.
 */
export function detectLanAddresses(opts?: Pick<LanNetworkOptions, 'host' | 'interfaces'>): string[] {
    const host = opts?.host?.trim();
    if (host && !isWildcardHost(host)) {
        if (isLoopbackHost(host)) return [];
        const clean = host.replace(/^\[|\]$/g, '');
        return isIP(clean) === 4 && !isLinkLocalIpv4(clean) ? [clean] : [];
    }

    const ifaces = (opts?.interfaces ?? networkInterfaces)();
    const bestRankByIp = new Map<string, number>();

    for (const [name, entries] of Object.entries(ifaces)) {
        for (const entry of entries ?? []) {
            const family = entry.family as string | number;
            if (entry.internal || (family !== 'IPv4' && family !== 4)) continue;
            if (!entry.address || entry.address === '0.0.0.0' || isLinkLocalIpv4(entry.address)) continue;
            const rank = interfaceRank(name, entry.address);
            const prev = bestRankByIp.get(entry.address);
            if (prev === undefined || rank < prev) bestRankByIp.set(entry.address, rank);
        }
    }

    return [...bestRankByIp.entries()]
        .sort((a, b) => a[1] - b[1])
        .map(([ip]) => ip);
}

function resolvePort(port?: number | (() => number | undefined)): number | undefined {
    const value = typeof port === 'function' ? port() : port;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535 ? value : undefined;
}

function formatOrigin(protocol: 'http' | 'https', ip: string, port: number): string {
    const defaultPort = protocol === 'https' ? 443 : 80;
    return port === defaultPort ? `${protocol}://${ip}` : `${protocol}://${ip}:${port}`;
}

/** Build the `/api/status` LAN join payload for the running server. */
export function buildLanStatus(opts?: LanNetworkOptions): LanStatus {
    const addresses = detectLanAddresses(opts);
    const httpPort = resolvePort(opts?.httpPort);
    const httpsPort = resolvePort(opts?.httpsPort);
    const setupPath = opts?.httpsSetupPath ?? '/local-https';

    // When HTTPS is active and a cert coverage predicate is given, prefer an IP in the certificate.
    const httpsOrdered = opts?.isHttpsCovered
        ? [...addresses].sort((a, b) => Number(opts.isHttpsCovered!(b)) - Number(opts.isHttpsCovered!(a)))
        : addresses;

    const httpUrls = httpPort ? addresses.map(ip => formatOrigin('http', ip, httpPort)) : [];
    const httpsUrls = httpsPort ? httpsOrdered.map(ip => formatOrigin('https', ip, httpsPort)) : [];

    const primaryHttpsIp = httpsPort ? (httpsOrdered[0] ?? null) : null;
    const httpUrl = httpUrls[0] ?? null;
    const httpsUrl = httpsUrls[0] ?? null;
    const httpsSetupUrl = httpsPort && httpPort && primaryHttpsIp
        ? `${formatOrigin('http', primaryHttpsIp, httpPort)}${setupPath}`
        : null;

    return {
        addresses,
        httpUrl,
        httpUrls,
        httpsUrl,
        httpsUrls,
        httpsSetupUrl,
    };
}
