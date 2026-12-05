/** Readiness of models the host is actually loading during startup. */
export interface StartupModel {
    id: string;
    label: string;
    model: string;
    state: 'loading' | 'ready' | 'error';
    detail: string;
}

export interface StartupStatus {
    ready: boolean;
    models: StartupModel[];
}

export class ModelStartup {
    private models: StartupModel[] = [];

    constructor(private log: (message: string) => void = console.warn) {}

    snapshot = (): StartupStatus => ({
        ready: this.models.every(model => model.state === 'ready'),
        models: this.models.map(model => ({ ...model })),
    });

    /** Register synchronously, then follow the real load/warm-up promise without delaying HTTP startup. */
    async track(
        info: Pick<StartupModel, 'id' | 'label' | 'model'>,
        load: (update: (detail: string) => void) => Promise<string | void>,
        failureHint: string,
    ): Promise<void> {
        const entry: StartupModel = { ...info, state: 'loading', detail: 'Loading model…' };
        this.models.push(entry);
        try {
            const detail = await load(detail => { entry.detail = detail; });
            entry.state = 'ready';
            entry.detail = detail ?? 'Ready';
        } catch (error) {
            entry.state = 'error';
            // Child process errors can contain paths, credentials, or long log tails.
            // Keep those in the terminal; send a useful, safe recovery hint to clients.
            entry.detail = failureHint;
            this.log(`[startup] ${entry.label} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
