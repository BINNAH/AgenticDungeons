import { useEffect, useRef, type ReactNode } from 'react';
import { IconX } from '../components/icons';
import { IconButton } from '../components/ui';

/** A shared home for table details, character sheets, and future session tools. */
export function SessionPanel({ id, title, onClose, actions, children }: {
    id: string; title: string; onClose: () => void; actions?: ReactNode; children: ReactNode;
}) {
    const heading = useRef<HTMLHeadingElement>(null);
    // The heading starts outside the workspace while the panel opens.
    useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [title]);
    useEffect(() => {
        const keydown = (event: KeyboardEvent) => {
            // Let sheets' own dialogs (portraits, level-up, etc.) handle Escape first.
            if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
            event.preventDefault();
            onClose();
        };
        window.addEventListener('keydown', keydown);
        return () => window.removeEventListener('keydown', keydown);
    }, [onClose]);

    return <aside id={id} className="session-panel" aria-labelledby={`${id}-title`}>
        <header className="session-panel-header">
            <div className="flex-1 min-w-0">
                <div className="text-[10px] uppercase tracking-wider text-dim">At the table</div>
                <h2 ref={heading} id={`${id}-title`} tabIndex={-1} className="font-display text-lg text-ink truncate">{title}</h2>
            </div>
            {actions}
            <IconButton label="Close side panel" onClick={onClose}><IconX size={18} /></IconButton>
        </header>
        <div key={title} className="session-panel-body">{children}</div>
    </aside>;
}
