import { useEffect } from 'react';
import { create } from 'zustand';
import { getServerControl, restartServer, type ServerControl } from '../lib/server-control';
import { socket } from '../lib/socket';
import { IconRefresh } from './icons';
import { Button, Modal, Spinner } from './ui';

const useServerControl = create<{
    info: ServerControl | null;
    open: boolean;
    restarting: boolean;
    error: string | null;
}>(() => ({ info: null, open: false, restarting: false, error: null }));

export function useServerControlInfo(): ServerControl | null {
    return useServerControl(s => s.info);
}

export function openServerRestartModal(): void {
    useServerControl.setState({ open: true, error: null });
}

export function RestartServerButton({ className, labelClassName = 'hidden sm:inline', onOpen }: {
    className?: string; labelClassName?: string; onOpen?: () => void;
}) {
    const info = useServerControl(s => s.info);
    if (!info) return null;
    return (
        <Button size="sm" tone="ghost" title="Restart server" aria-label="Restart server" className={className}
            onClick={() => { onOpen?.(); openServerRestartModal(); }}>
            <IconRefresh size={16} /><span className={labelClassName}>Restart server</span>
        </Button>
    );
}

/** App-wide so the restart status survives navigation between screens. */
export function ServerControlHost() {
    const { info, open, restarting, error } = useServerControl();
    useEffect(() => {
        let active = true;
        const load = async () => {
            try {
                const info = await getServerControl();
                if (active) useServerControl.setState({ info });
            } catch { /* Embedded servers and remote players have no server controls. */ }
        };
        void load();
        const unsubscribe = socket.onStateChange(() => { if (socket.state === 'open') void load(); });
        return () => { active = false; unsubscribe(); };
    }, []);

    if (!open || !info) return null;
    const close = () => { if (!restarting) useServerControl.setState({ open: false }); };
    const restart = async () => {
        if (!info.restartToken || useServerControl.getState().restarting) return;
        useServerControl.setState({ restarting: true, error: null });
        try {
            await restartServer(info.restartToken);
            window.location.reload();
        } catch (err) {
            useServerControl.setState({ restarting: false, error: (err as Error).message });
        }
    };
    return (
        <Modal title="Restart server" onClose={close} footer={
            <>
                <Button tone="ghost" onClick={close} disabled={restarting}>Close</Button>
                {info.restartToken && <Button tone="red" busy={restarting} onClick={() => void restart()}>
                    {restarting ? 'Restarting…' : 'Restart server'}
                </Button>}
            </>
        }>
            <div className="space-y-3 text-sm text-dim pt-2">
                <p>Reload server code and settings. Everyone will briefly disconnect; saved campaigns and characters stay in place.</p>
                <p>This page will refresh when the server is ready. Save any unfinished edits first.</p>
                {info.unavailableReason && <p className="text-amber-200">{info.unavailableReason}</p>}
                {restarting && <p role="status" className="flex items-center gap-2 text-sky-300"><Spinner size={16} />Waiting for the server to reconnect…</p>}
                {error && <p role="alert" className="text-red-300">{error}</p>}
            </div>
        </Modal>
    );
}
