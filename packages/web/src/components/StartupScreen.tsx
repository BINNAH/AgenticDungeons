import { useEffect, useState, type ReactNode } from 'react';
import { watchStartup } from '../lib/startup';
import type { StartupStatus } from '../lib/types';
import { useApp } from '../store/app';
import { IconAlert, IconCheck, IconDice } from './icons';
import { openSettings } from './SettingsModal';
import { Button, Spinner } from './ui';
import './startup-screen.css';

export function StartupScreen({ status, error, onContinue, onSettings }: {
    status: StartupStatus | null;
    error: string | null;
    onContinue(): void;
    onSettings(): void;
}) {
    const models = status?.models ?? [];
    const ready = models.filter(model => model.state === 'ready').length;
    const failed = models.some(model => model.state === 'error');
    const loading = !status || models.some(model => model.state === 'loading');
    return (
        <main className="startup-screen">
            <section className="startup-card" aria-labelledby="startup-title">
                <div className="startup-emblem" aria-hidden="true"><IconDice size={32} /></div>
                <p className="startup-brand">AgenticDungeons</p>
                <h1 id="startup-title">{failed && !loading ? 'A little help before the adventure' : 'Preparing your adventure'}</h1>
                <p className="startup-intro">{failed
                    ? 'A model could not get ready. You can open settings or continue with the available features.'
                    : 'Getting your models ready. Your adventure will open automatically.'}</p>
                <div className="startup-status" role="status">
                    {loading || error ? <Spinner size={18} /> : <IconAlert size={18} />}
                    <span>{error ?? (models.length ? `${ready} of ${models.length} models ready` : 'Checking your models…')}</span>
                </div>
                {models.length > 0 && <>
                    <div className="startup-progress" role="progressbar" aria-label="Models ready"
                        aria-valuemin={0} aria-valuemax={models.length} aria-valuenow={ready}
                        aria-valuetext={`${ready} of ${models.length} models ready`}>
                        <div style={{ width: `${ready / models.length * 100}%` }} />
                    </div>
                    <ul className="startup-models" aria-label="Model startup status">
                        {models.map(model => <li key={model.id} data-state={model.state}>
                            <span className="startup-model-icon">{model.state === 'ready' ? <IconCheck size={19} />
                                : model.state === 'error' ? <IconAlert size={19} /> : <Spinner size={19} />}</span>
                            <div className="startup-model-copy">
                                <div className="startup-model-heading"><strong>{model.label}</strong>
                                    <span>{model.state === 'ready' ? 'Ready' : model.state === 'error' ? 'Needs attention' : 'Loading'}</span>
                                </div>
                                <p className="startup-model-name">{model.model}</p>
                                <p className="startup-model-detail">{model.detail}</p>
                            </div>
                        </li>)}
                    </ul>
                </>}
                {failed ? <div className="startup-actions">
                    <Button tone="amber" onClick={onSettings}>Open settings</Button>
                    <Button tone="ghost" onClick={onContinue}>Continue anyway</Button>
                </div> : <p className="startup-footnote">The first start can take a few minutes while models download and warm up.</p>}
            </section>
        </main>
    );
}

/** Mount the app only after startup, and never interrupt a session with a later loading screen. */
export function StartupGate({ children }: { children: ReactNode }) {
    const [status, setStatus] = useState<StartupStatus | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [entered, setEntered] = useState(false);
    useEffect(() => {
        if (entered) return;
        return watchStartup(next => {
            useApp.setState({ status: next, statusError: null });
            setStatus(next.startup ?? null);
            setError(null);
            if (!next.startup || next.startup.ready) setEntered(true);
        }, setError);
    }, [entered]);
    if (entered) return children;
    return <StartupScreen status={status} error={error} onContinue={() => setEntered(true)} onSettings={() => {
        openSettings('providers');
        setEntered(true);
    }} />;
}
