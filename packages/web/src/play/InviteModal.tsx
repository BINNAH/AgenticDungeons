/**
 * LAN Invite / QR Code modal: lets friends on phones scan a QR code or copy a
 * join link to jump directly into the current play session.
 */
import { useEffect, useMemo, useState } from 'react';
import { IconCheck, IconCopy, IconExternalLink, IconQrCode } from '../components/icons';
import { Button, cx, Modal } from '../components/ui';
import { encodeQr, qrSvgPath } from '../lib/qr';
import type { LanStatus } from '../lib/types';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';

export interface InviteAddressEntry {
    ip: string;
    httpUrl: string;
    httpsUrl: string | null;
    httpsSetupUrl: string | null;
}

export interface ResolvedInviteUrls {
    defaultProtocol: 'https' | 'http';
    httpUrl: string;
    httpsUrl: string | null;
    httpsSetupUrl: string | null;
    addresses: InviteAddressEntry[];
    isLocalOnly: boolean;
}

function originHostname(origin: string): string | null {
    try {
        return new URL(origin).hostname.replace(/^\[|\]$/g, '');
    } catch {
        return null;
    }
}

function normalizePath(path: string): string {
    if (!path) return '/';
    return path.startsWith('/') ? path : `/${path}`;
}

/** Resolve LAN join URLs (HTTPS preferred when configured, HTTP fallback) for a session path. */
export function resolveInviteUrls(lan: LanStatus | undefined, sessionPath: string, fallbackOrigin: string): ResolvedInviteUrls {
    const path = normalizePath(sessionPath);
    const cleanOrigin = fallbackOrigin.replace(/\/+$/, '');

    const httpByIp = new Map<string, string>();
    for (const origin of lan?.httpUrls ?? []) {
        const ip = originHostname(origin);
        if (ip) httpByIp.set(ip, origin.replace(/\/+$/, ''));
    }
    const httpsByIp = new Map<string, string>();
    for (const origin of lan?.httpsUrls ?? []) {
        const ip = originHostname(origin);
        if (ip) httpsByIp.set(ip, origin.replace(/\/+$/, ''));
    }

    const orderedIps: string[] = [];
    for (const ip of httpsByIp.keys()) {
        if (!orderedIps.includes(ip)) orderedIps.push(ip);
    }
    for (const ip of httpByIp.keys()) {
        if (!orderedIps.includes(ip)) orderedIps.push(ip);
    }

    if (orderedIps.length > 0) {
        const addresses: InviteAddressEntry[] = orderedIps.map(ip => {
            const httpOrigin = httpByIp.get(ip) ?? null;
            const httpsOrigin = httpsByIp.get(ip) ?? null;
            return {
                ip,
                httpUrl: httpOrigin ? `${httpOrigin}${path}` : `${cleanOrigin}${path}`,
                httpsUrl: httpsOrigin ? `${httpsOrigin}${path}` : null,
                httpsSetupUrl: httpsOrigin && httpOrigin ? `${httpOrigin}/local-https` : (lan?.httpsSetupUrl ?? null),
            };
        });
        const primary = addresses[0];
        return {
            defaultProtocol: primary.httpsUrl ? 'https' : 'http',
            httpUrl: primary.httpUrl,
            httpsUrl: primary.httpsUrl,
            httpsSetupUrl: primary.httpsSetupUrl,
            addresses,
            isLocalOnly: false,
        };
    }

    const isHttpsFallback = cleanOrigin.startsWith('https://');
    const fullFallback = cleanOrigin ? `${cleanOrigin}${path}` : path;
    const isLocalOnly = /^https?:\/\/(localhost|127\.|\[::1\])/i.test(cleanOrigin);
    return {
        defaultProtocol: isHttpsFallback ? 'https' : 'http',
        httpUrl: fullFallback,
        httpsUrl: isHttpsFallback ? fullFallback : null,
        httpsSetupUrl: lan?.httpsSetupUrl ?? null,
        addresses: [],
        isLocalOnly,
    };
}

/** Crisp inline SVG QR code with standard 4-module white quiet zone. */
export function QrCodeSvg({ value, label, className }: { value: string; label: string; className?: string }) {
    const { viewBoxSize, path } = useMemo(() => qrSvgPath(encodeQr(value)), [value]);
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label={label}
            className={className}
        >
            <rect width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
            <path d={path} fill="#111116" />
        </svg>
    );
}

async function copyText(text: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to legacy textarea copy on non-secure origins.
        }
    }
    if (typeof document === 'undefined') return false;
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(el);
    return ok;
}

export function InviteModalContent({ sessionPath, campaignName, lan, fallbackOrigin }: {
    sessionPath: string;
    campaignName?: string;
    lan?: LanStatus;
    fallbackOrigin: string;
}) {
    const resolved = useMemo(
        () => resolveInviteUrls(lan, sessionPath, fallbackOrigin),
        [lan, sessionPath, fallbackOrigin],
    );
    const [selectedIp, setSelectedIp] = useState<string>('');
    const [protocol, setProtocol] = useState<'https' | 'http'>(resolved.defaultProtocol);
    const [protocolTouched, setProtocolTouched] = useState(false);
    const [qrMode, setQrMode] = useState<'session' | 'cert'>('session');
    const [copied, setCopied] = useState(false);
    const toast = useApp(s => s.toast);

    // Keep default protocol in sync if status arrives after the modal opens.
    useEffect(() => {
        if (!protocolTouched) setProtocol(resolved.defaultProtocol);
    }, [resolved.defaultProtocol, protocolTouched]);

    const activeEntry = resolved.addresses.find(a => a.ip === selectedIp) ?? resolved.addresses[0] ?? null;
    const activeHttpsUrl = activeEntry ? activeEntry.httpsUrl : resolved.httpsUrl;
    const activeHttpUrl = activeEntry ? activeEntry.httpUrl : resolved.httpUrl;
    const activeSetupUrl = activeEntry ? activeEntry.httpsSetupUrl : resolved.httpsSetupUrl;

    const effectiveProtocol: 'https' | 'http' = protocol === 'https' && activeHttpsUrl ? 'https' : 'http';
    const joinUrl = effectiveProtocol === 'https' && activeHttpsUrl ? activeHttpsUrl : activeHttpUrl;
    const showingCertQr = qrMode === 'cert' && !!activeSetupUrl;
    const qrTarget = showingCertQr && activeSetupUrl ? activeSetupUrl : joinUrl;

    useEffect(() => {
        if (!copied) return;
        const t = setTimeout(() => setCopied(false), 2000);
        return () => clearTimeout(t);
    }, [copied]);

    const handleCopy = async () => {
        const ok = await copyText(qrTarget);
        if (ok) {
            setCopied(true);
            toast(showingCertQr ? 'Setup link copied.' : 'Session link copied.', 'success');
        } else {
            toast('Could not copy automatically — select the link below.', 'error');
        }
    };

    return (
        <div className="space-y-4 pt-1">
            <p className="text-xs text-dim leading-relaxed">
                Scan on a phone connected to the same Wi-Fi to join{campaignName ? <> <span className="text-ink font-medium">{campaignName}</span></> : ' this table'} right away.
            </p>

            {activeHttpsUrl && (
                <div className="flex rounded-xl bg-bg border border-line p-1 gap-1" role="group" aria-label="Connection protocol">
                    <button
                        type="button"
                        aria-pressed={effectiveProtocol === 'https' && !showingCertQr}
                        onClick={() => { setProtocol('https'); setProtocolTouched(true); setQrMode('session'); }}
                        className={cx(
                            'flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                            effectiveProtocol === 'https' && !showingCertQr
                                ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                                : 'text-dim hover:text-ink border border-transparent',
                        )}
                    >
                        HTTPS (mic enabled)
                    </button>
                    <button
                        type="button"
                        aria-pressed={effectiveProtocol === 'http' && !showingCertQr}
                        onClick={() => { setProtocol('http'); setProtocolTouched(true); setQrMode('session'); }}
                        className={cx(
                            'flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                            effectiveProtocol === 'http' && !showingCertQr
                                ? 'bg-surface2 text-ink border border-line'
                                : 'text-dim hover:text-ink border border-transparent',
                        )}
                    >
                        HTTP fallback
                    </button>
                </div>
            )}

            <div className="flex flex-col items-center gap-2.5">
                <div className="rounded-2xl bg-white p-3 shadow-md ring-1 ring-black/10">
                    <QrCodeSvg
                        value={qrTarget}
                        label={showingCertQr ? 'QR code for phone HTTPS certificate setup' : 'QR code to join this session'}
                        className="w-52 h-52 sm:w-56 sm:h-56 block"
                    />
                </div>
                {showingCertQr && (
                    <div className="flex items-center gap-2 text-xs text-sky-300">
                        <span>Showing phone HTTPS setup QR</span>
                        <button
                            type="button"
                            className="underline hover:text-sky-200"
                            onClick={() => setQrMode('session')}
                        >
                            Back to session QR
                        </button>
                    </div>
                )}
            </div>

            {resolved.addresses.length > 1 && (
                <label className="flex items-center justify-between gap-2 text-xs text-dim">
                    <span>Network interface</span>
                    <select
                        aria-label="Network interface"
                        value={activeEntry?.ip ?? ''}
                        onChange={e => setSelectedIp(e.target.value)}
                        className="bg-bg border border-line rounded-lg px-2.5 py-1.5 text-xs font-mono text-ink"
                    >
                        {resolved.addresses.map(entry => (
                            <option key={entry.ip} value={entry.ip}>{entry.ip}</option>
                        ))}
                    </select>
                </label>
            )}

            <div className="flex items-stretch gap-2">
                <div
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-bg border border-line font-mono text-xs text-ink break-all select-all flex items-center"
                    data-testid="invite-url"
                >
                    {qrTarget}
                </div>
                <Button tone={copied ? 'green' : 'blue'} className="shrink-0" onClick={handleCopy}>
                    {copied ? <><IconCheck size={14} /> Copied</> : <><IconCopy size={14} /> Copy link</>}
                </Button>
            </div>

            {activeSetupUrl && (
                <div className="rounded-xl border border-sky-400/25 bg-sky-500/[0.07] px-3.5 py-3 space-y-2">
                    <p className="text-xs text-ink/90 leading-relaxed">
                        <span className="font-semibold text-sky-200">Phone mic setup:</span>{' '}
                        First-time phones need the local certificate once to allow voice input over HTTPS.
                    </p>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                        <a
                            href={activeSetupUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200 underline underline-offset-2"
                        >
                            <span>Open /local-https setup</span>
                            <IconExternalLink size={12} />
                        </a>
                        <button
                            type="button"
                            onClick={() => setQrMode(mode => (mode === 'cert' ? 'session' : 'cert'))}
                            className="inline-flex items-center gap-1 text-dim hover:text-ink transition-colors"
                        >
                            <IconQrCode size={12} />
                            <span>{showingCertQr ? 'Show session QR' : 'Show setup QR'}</span>
                        </button>
                    </div>
                </div>
            )}

            {resolved.isLocalOnly && (
                <p className="rounded-xl border border-amber-500/25 bg-amber-500/[0.08] px-3 py-2 text-[11px] text-amber-200/90 leading-relaxed">
                    No LAN IP address was detected on the server. Make sure the server is listening on your local network (default <code className="font-mono">HOST=0.0.0.0</code>) so phones can connect.
                </p>
            )}
        </div>
    );
}

export function InviteModal({ onClose }: { onClose: () => void }) {
    const sessionId = usePlay(s => s.sessionId);
    const campaignName = usePlay(s => s.campaignName);
    const lan = useApp(s => s.status?.lan);

    useEffect(() => {
        void useApp.getState().loadStatus();
    }, []);

    const sessionPath = sessionId
        ? `/play/${sessionId}`
        : (typeof window !== 'undefined' ? window.location.pathname : '/');
    const fallbackOrigin = typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : (typeof window !== 'undefined' && window.location?.protocol && window.location?.host
            ? `${window.location.protocol}//${window.location.host}`
            : '');

    return (
        <Modal title="Invite to table" onClose={onClose}>
            <InviteModalContent
                sessionPath={sessionPath}
                campaignName={campaignName || undefined}
                lan={lan}
                fallbackOrigin={fallbackOrigin}
            />
        </Modal>
    );
}
