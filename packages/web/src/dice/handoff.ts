/** Move the existing tray directly into the full-sized transcript card. Track scrolling
 * during flight; never scroll the reader or fly toward an unmounted/hidden row. */
export function handoffDice(tray: HTMLElement, toolCallId: string | undefined, done: () => void): () => void {
    const start = tray.getBoundingClientRect();
    const target = toolCallId ? document.querySelector<HTMLElement>(`[data-dice-roll="${CSS.escape(toolCallId)}"]`) : null;
    const scroller = target?.closest('[data-virtuoso-scroller]');
    const began = performance.now();
    const contents = Array.from(tray.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    let frame = 0;
    tray.style.transformOrigin = 'top left';
    tray.style.pointerEvents = 'none';
    const tick = (now: number) => {
        const t = Math.max(0, Math.min(1, (now - began) / 440));
        const ease = 1 - (1 - t) ** 3;
        // Crossfade the detailed tray into the final card at the same bounds.
        for (const child of contents) child.style.opacity = String(1 - Math.min(1, t / .65));
        const end = target?.isConnected ? target.getBoundingClientRect() : null;
        const bounds = scroller?.getBoundingClientRect();
        const visible = end && end.width > 0 && end.height > 0
            && end.top >= Math.max(0, bounds?.top ?? 0) && end.bottom <= Math.min(innerHeight, bounds?.bottom ?? innerHeight)
            && end.left >= 0 && end.right <= innerWidth;
        if (visible && start.width && start.height) {
            tray.style.transform = `translate(${(end.left - start.left) * ease}px, ${(end.top - start.top) * ease}px) scale(${1 + (end.width / start.width - 1) * ease}, ${1 + (end.height / start.height - 1) * ease})`;
            tray.style.opacity = String(1 - Math.max(0, (t - .55) / .45));
        } else {
            tray.style.opacity = String(1 - ease);
        }
        if (target) target.style.opacity = String(Math.max(0, (t - .55) / .45));
        if (t < 1) frame = requestAnimationFrame(tick);
        else done();
    };
    frame = requestAnimationFrame(tick);
    return () => {
        cancelAnimationFrame(frame);
        tray.style.removeProperty('transform');
        tray.style.removeProperty('transform-origin');
        tray.style.removeProperty('opacity');
        tray.style.removeProperty('pointer-events');
        target?.style.removeProperty('opacity');
        for (const child of contents) child.style.removeProperty('opacity');
    };
}
