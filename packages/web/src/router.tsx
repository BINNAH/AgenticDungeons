/**
 * A tiny history router: real URLs (so a refresh lands on the same screen),
 * no dependency. The server serves index.html for every non-API path.
 */
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };
window.addEventListener('popstate', notify);

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
    if (to === location.pathname + location.search) return;
    history[opts.replace ? 'replaceState' : 'pushState'](null, '', to);
    window.scrollTo(0, 0);
    notify();
}

export function useLocation(): { path: string; query: URLSearchParams } {
    const getHref = () => location.pathname + location.search;
    const href = useSyncExternalStore(
        cb => { listeners.add(cb); return () => listeners.delete(cb); },
        getHref,
        getHref,
    );
    const url = new URL(href, location.origin);
    return { path: url.pathname, query: url.searchParams };
}

/** Match "/campaigns/:id" against a path; returns params or null. */
export function match(pattern: string, path: string): Record<string, string> | null {
    const p = pattern.split('/').filter(Boolean);
    const s = path.split('/').filter(Boolean);
    if (p.length !== s.length) return null;
    const params: Record<string, string> = {};
    for (let i = 0; i < p.length; i++) {
        if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(s[i]);
        else if (p[i] !== s[i]) return null;
    }
    return params;
}

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
    const handle = (e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
    };
    return <a href={to} onClick={handle} {...rest} />;
}
