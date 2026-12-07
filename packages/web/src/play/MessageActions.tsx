import { useEffect, useRef, useState } from 'react';
import { IconChevronDown, IconPlay, IconRefresh, IconSettings } from '../components/icons';
import { cx, Modal } from '../components/ui';
import { useApp } from '../store/app';
import { usePlay } from '../store/play';
import { VoiceEditorModal } from './VoiceEditor';

export interface TurnActions {
    onRetry: () => void;
    onUndo: () => void;
}

function HistoryIcon({ rewind = false }: { rewind?: boolean }) {
    return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {rewind
            ? <><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /><path d="M12 7v5l3 2" /></>
            : <><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>}
    </svg>;
}

/** Names open speaker actions; the quiet overflow button opens whole-response actions. */
export function MessageActions({ speaker, nameClassName, onRead, turnActions, onRewind }: {
    speaker?: string;
    nameClassName?: string;
    onRead?: () => void;
    turnActions?: TurnActions;
    onRewind?: () => void;
}) {
    const serverVoice = useApp(s => !!s.status?.tts.enabled);
    const campaignId = usePlay(s => s.campaignId);
    const canEditVoice = !!speaker && serverVoice && !!campaignId;
    const [panel, setPanel] = useState<'actions' | 'voice' | null>(null);
    const trigger = useRef<HTMLButtonElement>(null);

    // Keep keyboard navigation in the sheet, including when it becomes the voice editor.
    useEffect(() => {
        if (!panel) return;
        const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
        const dialog = dialogs[dialogs.length - 1];
        if (!dialog) return;
        const focusable = () => [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')];
        focusable()[0]?.focus();
        const trap = (event: KeyboardEvent) => {
            if (event.key !== 'Tab' || [...document.querySelectorAll('[role="dialog"]')].at(-1) !== dialog) return;
            const targets = focusable();
            const first = targets[0];
            const last = targets.at(-1);
            if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
                event.preventDefault(); last?.focus();
            } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
                event.preventDefault(); first?.focus();
            }
        };
        document.addEventListener('keydown', trap);
        const button = trigger.current;
        return () => { document.removeEventListener('keydown', trap); button?.focus(); };
    }, [panel]);

    if (!onRead && !canEditVoice && !turnActions && !onRewind) {
        return speaker ? <span className={nameClassName}>{speaker}</span> : null;
    }

    const act = (action: () => void) => { setPanel(null); action(); };
    const rowClass = 'flex items-center gap-3 w-full min-h-11 px-3 py-3 rounded-xl text-sm text-left text-ink hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-accent touch-manipulation';
    return <>
        <button ref={trigger} type="button" aria-label={speaker ? `Actions for ${speaker}` : 'DM response actions'}
            aria-haspopup="dialog" aria-expanded={panel !== null} onClick={() => setPanel('actions')}
            className={speaker
                ? cx(nameClassName, 'inline-flex items-center gap-1.5 min-w-0 max-w-full min-h-9 -my-1.5 rounded-md text-left hover:brightness-125 focus-visible:outline-2 focus-visible:outline-accent touch-manipulation')
                : 'flex items-center justify-center size-11 rounded-xl text-dim hover:text-ink hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-accent touch-manipulation'}>
            {speaker ? <><span className="truncate">{speaker}</span><IconChevronDown size={11} className="shrink-0 opacity-50" /></>
                : <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" /></svg>}
        </button>
        {panel === 'actions' && <Modal title={speaker ?? 'DM response'} onClose={() => setPanel(null)}>
            <div className="space-y-1 safe-bottom">
                {onRead && <button type="button" className={rowClass} onClick={() => act(onRead)}><IconPlay size={17} /><span>{speaker ? 'Read this passage' : 'Read full response'}</span></button>}
                {canEditVoice && <button type="button" className={rowClass} onClick={() => setPanel('voice')}><IconSettings size={17} /><span>Voice settings</span></button>}
                {turnActions && <>
                    <button type="button" className={rowClass} aria-label="Retry turn" onClick={() => act(turnActions.onRetry)}><IconRefresh size={17} /><span>Retry response</span></button>
                    <button type="button" className={rowClass} aria-label="Undo turn" onClick={() => act(turnActions.onUndo)}><HistoryIcon /><span>Undo turn</span></button>
                </>}
                {onRewind && <button type="button" className={rowClass} onClick={() => act(onRewind)}><HistoryIcon rewind /><span>Rewind to before this turn</span></button>}
            </div>
        </Modal>}
        {panel === 'voice' && campaignId && speaker && <VoiceEditorModal campaignId={campaignId} speaker={speaker} onClose={() => setPanel(null)} />}
    </>;
}
